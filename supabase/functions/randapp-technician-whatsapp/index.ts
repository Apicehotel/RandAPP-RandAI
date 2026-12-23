// Chiamata WhatsApp al tecnico esterno (Fase 4-bis, flusso F1 ricostruito sul modello nuovo).
// Il personale, dal dettaglio della segnalazione, chiama il tecnico scelto dall'anagrafica:
// parte il modello approvato (testo, o foto se la segnalazione ha una foto: la foto viene
// caricata nel bucket pubblico `foto-tecnici`, decisione D3) e la segnalazione entra in
// «attesa di risposta» — stato derivato dall'evento 'called' registrato qui (migration 0053).
// Le risposte del tecnico arrivano dal ramo tecnico del singolo inbound (4b.3, dormiente
// finché i canali restano spenti e il webhook Twilio non viene ripuntato: passo 4b.5).
//
// Autorizzazione: sessione utente valida E permessi issues.update + technicians.view nella
// struttura (la stessa coppia di create_technician_link), controllati qui sul database.
// I SID dei modelli NON sono segreti: stanno in randapp.whatsapp_channels (decisione D2).
// Segreti (Supabase → Edge Functions → Secrets, MAI nel repo): TWILIO_ACCOUNT_SID,
// TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM (mittente di riserva: di norma si usa il numero
// della struttura, quello del canale). Corpo: { hotel_id, issue_id, technician_id, dry_run? }.
// Con dry_run=true: valida tutto e restituisce il piano (numero mascherato), senza inviare,
// senza caricare la foto e senza registrare l'evento — serve alle prove a secco.
import { createClient } from "npm:@supabase/supabase-js@2";
import postgres from "npm:postgres@3.4.7";
import { sendWhatsApp } from "../_shared/notify.js";
import { maskPhone } from "../_shared/urgenza.js";
import { parsePhotoDataUrl, photoFileName, technicianCallPlan } from "../_shared/tecnico-call.js";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });
const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID") || "";
const authToken = Deno.env.get("TWILIO_AUTH_TOKEN") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function caller(req: Request, hotelId: string) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  const id = data?.user?.id;
  if (error || !id) return null;
  const [row] = await sql`
    select count(distinct rp.permission)::int as n
      from randapp.hotel_memberships m
      join randapp.role_permissions rp on rp.role = m.role
     where m.auth_user_id = ${id} and m.hotel_id = ${hotelId} and m.active
       and rp.permission in ('issues.update', 'technicians.view')`;
  return Number(row?.n || 0) >= 2 ? id : null;
}

async function uploadPhoto(bytes: Uint8Array, mime: string, path: string): Promise<string | null> {
  try {
    const res = await fetch(`${supabaseUrl}/storage/v1/object/foto-tecnici/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, "Content-Type": mime, "x-upsert": "true" },
      body: bytes,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return `${supabaseUrl}/storage/v1/object/public/foto-tecnici/${path}`;
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "Metodo non consentito" }, 405);
  try {
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const hotelId = String(body?.hotel_id || "").trim();
    const issueId = String(body?.issue_id || "");
    const technicianId = String(body?.technician_id || "");
    const dryRun = body?.dry_run === true;
    if (!hotelId || !UUID.test(issueId) || !UUID.test(technicianId)) {
      return json({ ok: false, error: "Richiesta non valida" }, 400);
    }
    if (!(await caller(req, hotelId))) return json({ ok: false, error: "Non autorizzato" }, 403);
    if (!accountSid || !authToken) return json({ ok: false, error: "Twilio non configurato" }, 500);

    const [issue] = await sql`
      select id, room, title, description, status from randapp.issues where id = ${issueId} and hotel_id = ${hotelId}`;
    if (!issue) return json({ ok: false, error: "Segnalazione non trovata" }, 404);
    if (issue.status === "completata") return json({ ok: false, error: "Segnalazione già completata" }, 409);

    const [tech] = await sql`
      select id, name, phone from randapp.external_technicians
       where id = ${technicianId} and hotel_id = ${hotelId} and active`;
    if (!tech) return json({ ok: false, error: "Tecnico non trovato o non attivo" }, 404);

    const [channel] = await sql`
      select inbound_number, technician_text_sid, technician_photo_sid
        from randapp.whatsapp_channels where hotel_id = ${hotelId}`;
    const from = String(channel?.inbound_number || Deno.env.get("TWILIO_WHATSAPP_FROM") || "");
    if (!from) return json({ ok: false, error: "Mittente WhatsApp non configurato per la struttura" }, 500);

    const [photo] = await sql`
      select data_url from randapp.issue_photos where issue_id = ${issueId}
       order by (kind = 'prima') desc, created_at desc limit 1`;
    const problem = [issue.title, issue.description].filter(Boolean).join(" — ");

    if (dryRun) {
      const plan = technicianCallPlan({
        textSid: channel?.technician_text_sid, photoSid: channel?.technician_photo_sid,
        room: issue.room, problem, mediaUrl: photo ? "(indirizzo pubblico della foto, creato all'invio)" : null,
      });
      if (!plan) return json({ ok: false, error: "Modelli WhatsApp tecnico non configurati per la struttura" }, 500);
      return json({ ok: true, dry_run: true, to: maskPhone(String(tech.phone)), from, template: plan.kind, content_sid: plan.contentSid, variables: plan.variables, has_photo: !!photo });
    }

    // Foto: si carica nel bucket dedicato; se il caricamento fallisce la chiamata parte
    // comunque col modello testo (meglio una chiamata senza foto che nessuna chiamata).
    let mediaUrl: string | null = null;
    let photoFailed = false;
    if (photo) {
      const parsed = parsePhotoDataUrl(String(photo.data_url || ""));
      const name = parsed ? photoFileName(parsed.mime, `${issueId}-${Date.now()}`) : null;
      if (parsed && name) mediaUrl = await uploadPhoto(parsed.bytes, parsed.mime, `${hotelId}/${name}`);
      if (!mediaUrl) photoFailed = true;
    }

    const plan = technicianCallPlan({
      textSid: channel?.technician_text_sid, photoSid: channel?.technician_photo_sid,
      room: issue.room, problem, mediaUrl,
    });
    if (!plan) return json({ ok: false, error: "Modelli WhatsApp tecnico non configurati per la struttura" }, 500);

    let sent: { sid: string | null; status: string | null };
    try {
      sent = await sendWhatsApp({ accountSid, authToken, from, to: String(tech.phone), contentSid: plan.contentSid, variables: plan.variables });
    } catch {
      return json({ ok: false, error: "Invio WhatsApp non riuscito" }, 502);
    }

    // Da questo evento la segnalazione è «in attesa di risposta» (stato derivato, 0053).
    await sql`
      insert into randapp.technician_events (hotel_id, issue_id, technician_id, kind, message_sid, media_url)
      values (${hotelId}, ${issueId}, ${technicianId}, 'called', ${sent.sid}, ${mediaUrl})`;

    return json({ ok: true, template: plan.kind, sid: sent.sid, status: sent.status, photo_failed: photoFailed });
  } catch (e) {
    console.error("technician-whatsapp", e instanceof Error ? e.message : "errore");
    return json({ ok: false, error: "Errore temporaneo. Riprova." }, 500);
  }
});
