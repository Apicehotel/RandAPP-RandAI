// Ricezione WhatsApp per RandApp: Twilio (webhook) → segnalazione in randapp.issues.
// Segreto (Supabase → Edge Functions → Secrets), MAI nel repo: TWILIO_AUTH_TOKEN (e TWILIO_ACCOUNT_SID per scaricare le foto).
// Il canale di ogni hotel sta in randapp.whatsapp_channels ed è SPENTO finché enabled=false: in quel caso non si crea nulla.
// Indirizzo da dare a Twilio (solo il giorno del passaggio): https://<progetto>.supabase.co/functions/v1/randapp-whatsapp-inbound
import postgres from "npm:postgres@3.4.7";
import {
  categoryFrom, findRoom, MAX_PHOTO_BYTES, normalizePhone, roomOnly, sniffImage, titleFrom, twilioSignedString, urgencyFrom, xmlEscape,
} from "../_shared/whatsapp-parse.js";
import { arrivalIsoFor, classifyTechnicianReply } from "../_shared/tecnico-reply.js";
import { parsePhotoDataUrl, photoFileName } from "../_shared/tecnico-call.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });
const token = Deno.env.get("TWILIO_AUTH_TOKEN") || "";
const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID") || "";
const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const publicUrl = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/randapp-whatsapp-inbound`;
const LIMIT = 12; // messaggi per numero ogni 60 secondi

const twiml = (message = "") =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${message ? `<Message>${xmlEscape(message)}</Message>` : ""}</Response>`, {
    status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" },
  });

async function validSignature(params: URLSearchParams, provided: string | null) {
  if (!token || !provided) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(twilioSignedString(publicUrl, params))));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  const expected = btoa(bin);
  if (expected.length !== provided.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
}

async function downloadPhoto(url: string | null, type: string | null) {
  try {
    if (!url || !accountSid || !token || !/^image\/(jpeg|png|webp)/i.test(String(type || ""))) return null;
    if (!/^https:\/\/api\.twilio\.com\//.test(url)) return null;
    const res = await fetch(url, { headers: { authorization: "Basic " + btoa(`${accountSid}:${token}`) }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) return null;
    const mime = sniffImage(bytes);
    if (!mime) return null;
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(bin)}`;
  } catch (e) {
    console.error("whatsapp foto", e instanceof Error ? e.message : "errore");
    return null;
  }
}

// ---- Ramo tecnico (Fase 4-bis, 4b.3): le risposte dei tecnici alla chiamata WhatsApp.
// Se chi scrive è un tecnico esterno della struttura con una chiamata «in attesa»
// (evento 'called' senza risposte dopo, migration 0053), il messaggio NON crea una
// segnalazione: è la risposta alla chiamata. Classificazione deterministica (decisione
// D1, _shared/tecnico-reply.js); esito negli eventi del tecnico; il rifiuto avvisa il
// personale. La foto della segnalazione parte verso il tecnico che risponde, se la
// chiamata era senza foto (flusso F4). Tutto dormiente finché il canale è spento:
// il controllo `enabled` sta prima, nel flusso principale.
async function uploadTechnicianPhoto(hotel: string, issueId: string, dataUrl: string): Promise<string | null> {
  const parsed = parsePhotoDataUrl(dataUrl);
  const name = parsed ? photoFileName(parsed.mime, `${issueId}-${Date.now()}`) : null;
  if (!parsed || !name) return null;
  try {
    const res = await fetch(`${supabaseUrl}/storage/v1/object/foto-tecnici/${hotel}/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, "Content-Type": parsed.mime, "x-upsert": "true" },
      body: parsed.bytes,
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? `${supabaseUrl}/storage/v1/object/public/foto-tecnici/${hotel}/${name}` : null;
  } catch {
    return null;
  }
}

async function sendMediaToTechnician(toPhone: string, fromPhone: string, mediaUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(`${accountSid}:${token}`) },
      body: new URLSearchParams({
        From: `whatsapp:${fromPhone}`, To: `whatsapp:${toPhone}`,
        Body: "Foto della segnalazione", MediaUrl: mediaUrl,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function technicianBranch(
  hotel: string, from: string, ourNumber: string, body: string, numMedia: number, params: URLSearchParams,
): Promise<{ reply: string; issueId: string } | null> {
  const [tech] = await sql`select id, name from randapp.external_technicians where hotel_id = ${hotel} and phone = ${from} and active`;
  if (!tech) return null;
  const [call] = await sql`
    select c.id, c.issue_id, c.media_url
      from randapp.technician_events c
     where c.hotel_id = ${hotel} and c.technician_id = ${tech.id} and c.kind = 'called'
       and not exists (
         select 1 from randapp.technician_events e
          where e.issue_id = c.issue_id and e.created_at > c.created_at
            and e.kind in ('confirmed','refused','reply','arrival_set','started','note','completion_requested','opened','photo_sent'))
     order by c.created_at desc limit 1`;
  if (!call) return null;
  const [issue] = await sql`select id, room, title, status from randapp.issues where id = ${call.issue_id} and hotel_id = ${hotel}`;
  if (!issue || issue.status === "completata") return null;

  // Foto DAL tecnico: si allega alla segnalazione come foto «dopo» (se non c'è già).
  let photoNote = "";
  if (numMedia > 0) {
    const dataUrl = await downloadPhoto(params.get("MediaUrl0"), params.get("MediaContentType0"));
    if (dataUrl) {
      await sql`insert into randapp.issue_photos (hotel_id, issue_id, kind, data_url) values (${hotel}, ${issue.id}, 'dopo', ${dataUrl}) on conflict do nothing`;
      photoNote = "Foto ricevuta dal tecnico.";
    }
  }

  const cls = classifyTechnicianReply(body);
  const arrival = cls.outcome === "confirmed" && cls.time ? arrivalIsoFor(cls.time) : null;
  const note = [body.slice(0, 1000), photoNote].filter(Boolean).join(" ") || null;
  await sql`
    insert into randapp.technician_events (hotel_id, issue_id, technician_id, kind, note, arrival_at)
    values (${hotel}, ${issue.id}, ${tech.id}, ${cls.outcome}, ${note}, ${arrival}::timestamptz)`;
  if (arrival) await sql`update randapp.issues set appointment_at = ${arrival}::timestamptz where id = ${issue.id}`;

  if (cls.outcome === "refused") {
    await sql`select randapp.notify(${hotel}, array['admin','direzione','reception','direttore_congressi'], null,
      'technician_refused', 'Il tecnico ha rifiutato',
      ${`${tech.name} · ${issue.title}${issue.room ? " · " + issue.room : ""}: ${body}`.slice(0, 500)},
      ${"/issues/" + issue.id}, 'normal', ${issue.id}, null)`;
  }

  // F4: foto della segnalazione al tecnico che risponde, se la chiamata era senza foto.
  if (!call.media_url) {
    const [ph] = await sql`select data_url from randapp.issue_photos where issue_id = ${issue.id} and kind = 'prima' order by created_at desc limit 1`;
    if (ph) {
      const url = await uploadTechnicianPhoto(hotel, String(issue.id), String(ph.data_url));
      if (url && (await sendMediaToTechnician(from, ourNumber, url))) {
        await sql`insert into randapp.technician_events (hotel_id, issue_id, technician_id, kind, media_url) values (${hotel}, ${issue.id}, ${tech.id}, 'photo_sent', ${url})`;
      }
    }
  }

  const reply = cls.outcome === "confirmed"
    ? `Grazie! Abbiamo registrato la conferma${cls.time ? ` (arrivo alle ${cls.time})` : ""}.`
    : cls.outcome === "refused"
    ? "Grazie per la risposta: avvisiamo subito la reception."
    : "Grazie! Il personale leggerà la tua risposta.";
  return { reply, issueId: String(issue.id) };
}

Deno.serve(async (req: Request) => {
  if (req.method === "GET") return Response.json({ ok: true, service: "randapp-whatsapp-inbound" });
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  if (!token) return new Response("Twilio non configurato", { status: 503 });

  const params = new URLSearchParams(await req.text());
  if (!(await validSignature(params, req.headers.get("x-twilio-signature")))) return new Response("Forbidden", { status: 403 });

  const from = normalizePhone(params.get("From"));
  const to = normalizePhone(params.get("To"));
  const sid = params.get("MessageSid") || params.get("SmsMessageSid") || "";
  const body = (params.get("Body") || "").trim().slice(0, 2000);
  const numMedia = Math.max(0, Number(params.get("NumMedia") || 0)) || 0;
  if (!from || !to || !sid) return new Response("Bad Request", { status: 400 });

  let hotelId: string | null = null;
  try {
    const [channel] = await sql`select hotel_id, enabled from randapp.whatsapp_channels where inbound_number = ${to}`;
    if (!channel || !channel.enabled) return twiml(""); // spento: Twilio riceve una risposta vuota, nessun dato salvato
    const hotel = channel.hotel_id as string;
    hotelId = hotel;

    const [dup] = await sql`select 1 from randapp.whatsapp_inbound where message_sid = ${sid}`;
    if (dup) return twiml("");

    const [{ n }] = await sql`select count(*)::int n from randapp.whatsapp_inbound where from_phone = ${from} and created_at > now() - interval '60 seconds'`;
    if (n >= LIMIT) {
      await sql`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status) values (${sid}, ${hotel}, ${from}, '', ${numMedia}, 'rate_limited') on conflict do nothing`;
      return twiml("Troppi messaggi ravvicinati. Attendi un minuto e riprova.");
    }

    // Ramo tecnico (4b.3): un tecnico con una chiamata in attesa sta RISPONDENDO, non
    // sta aprendo una segnalazione. Vale anche per le risposte di sola foto (testo vuoto).
    const techReply = await technicianBranch(hotel, from, to, body, numMedia, params);
    if (techReply) {
      await sql`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status, issue_id)
                values (${sid}, ${hotel}, ${from}, ${body}, ${numMedia}, 'technician_reply', ${techReply.issueId}) on conflict do nothing`;
      return twiml(techReply.reply);
    }

    if (!body) {
      await sql`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status) values (${sid}, ${hotel}, ${from}, '', ${numMedia}, 'needs_info') on conflict do nothing`;
      return twiml("Ho ricevuto il messaggio. Scrivi anche camera o zona e il problema, così creo la segnalazione.");
    }

    const locations = await sql`select name, aliases from randapp.hotel_locations where hotel_id = ${hotel} and active limit 500`;
    const locs = locations as unknown as { name: string; aliases: string[] }[];
    const found = findRoom(hotel, body, locs);

    // Flusso a due passaggi (come whatsapp-webhook di HotelGio): se il messaggio è SOLO la camera o la
    // zona, non si crea una segnalazione vuota — si chiede il problema e la camera resta in attesa:
    // la riga 'needs_info' con il testo fa da memoria, come whatsapp_inbox nella vecchia app.
    const solo = found ? roomOnly(body, hotel, locs) : null;
    if (solo) {
      await sql`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status) values (${sid}, ${hotel}, ${from}, ${body}, ${numMedia}, 'needs_info') on conflict do nothing`;
      return twiml(`${/^\d/.test(solo) ? `Camera ${solo}` : solo}. Qual è il problema?`);
    }

    // Problema senza camera: se poco fa lo stesso numero aveva mandato solo la camera, è quella.
    // La coppia si chiude alla prima segnalazione creata dopo l'attesa (controllo su 'created').
    let room = found;
    if (!room) {
      const [pending] = await sql`
        select body from randapp.whatsapp_inbound
         where hotel_id = ${hotel} and from_phone = ${from} and status = 'needs_info'
           and created_at > now() - interval '30 minutes'
           and created_at > (select coalesce(max(created_at), '-infinity'::timestamptz)
                               from randapp.whatsapp_inbound
                              where hotel_id = ${hotel} and from_phone = ${from} and status = 'created')
         order by created_at desc limit 1`;
      if (pending) room = roomOnly(String(pending.body || ""), hotel, locs);
    }

    const category = categoryFrom(body);
    const urgency = urgencyFrom(body);
    const title = titleFrom(body, room);
    const description = body.length > title.length ? body : null;
    const photo = numMedia > 0 ? await downloadPhoto(params.get("MediaUrl0"), params.get("MediaContentType0")) : null;

    // Nome: chi ha questo numero nel profilo (stessa regola di link_issue_senders), altrimenti "WhatsApp +39…".
    const [person] = await sql`
      select auth_user_id, coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), display_name) as shown
        from randapp.profiles where phone = ${from} and active order by created_at nulls last limit 1`;

    const issue = await sql.begin(async (tx) => {
      const [row] = await tx`
        insert into randapp.issues (hotel_id, title, description, category, urgency, status, room, source, created_by, created_by_name, created_by_phone)
        values (${hotel}, ${title}, ${description}, ${category}, ${urgency}, 'da_fare', ${room}, 'whatsapp',
                ${person?.auth_user_id ?? null}, ${person?.shown ?? `WhatsApp ${from}`}, ${from})
        returning id`;
      if (photo) await tx`insert into randapp.issue_photos (hotel_id, issue_id, kind, data_url) values (${hotel}, ${row.id}, 'prima', ${photo})`;
      await tx`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status, issue_id)
               values (${sid}, ${hotel}, ${from}, ${body}, ${numMedia}, 'created', ${row.id})`;
      return row;
    });

    const where = room ? ` per ${/^\d/.test(room) ? "camera " : ""}${room}` : "";
    const note = numMedia > 0 && !photo ? " (la foto non è stata allegata: troppo pesante o non valida)" : "";
    console.log("whatsapp segnalazione creata", issue.id);
    return twiml(`Segnalazione ricevuta${where} · ${category}.${note} Grazie!`);
  } catch (e) {
    // Messaggio già registrato come duplicato (race) → risposta vuota; altrimenti errore vero, Twilio riprova.
    if ((e as { code?: string })?.code === "23505") return twiml("");
    console.error("whatsapp inbound errore", e instanceof Error ? e.message : "errore");
    // Come la coda di riserva di HotelGio (whatsapp_segnalazioni_pending): il messaggio non si perde in
    // silenzio — resta registrato con stato 'error' (già previsto dallo schema 0040) e Twilio ritenta;
    // il ritentativo è protetto dal controllo duplicati su MessageSid.
    if (hotelId) {
      try {
        await sql`insert into randapp.whatsapp_inbound (message_sid, hotel_id, from_phone, body, num_media, status) values (${sid}, ${hotelId}, ${from}, ${body}, ${numMedia}, 'error') on conflict do nothing`;
      } catch { /* se anche il registro fallisce, resta il log */ }
    }
    return new Response("Errore", { status: 500 });
  }
});
