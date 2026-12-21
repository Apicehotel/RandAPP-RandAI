// Edge Function: send-urgenza-whatsapp
// Manda un WhatsApp (via Twilio, modello Utility) ai soli manutentori che risultano «in struttura»
// in quel momento per la struttura indicata e che hanno un numero WhatsApp noto.
//
// Travaso della funzione omonima di HotelGio (v7, PR HotelGio #49), adattata al multi-hotel:
// - HotelGio era mono-struttura e senza autenticazione; qui la struttura è obbligatoria (`hotel_id`)
//   e la chiamata richiede l'intestazione `x-sync-secret` (come gli altri worker: notify-dispatch,
//   ewelink-sync), perché a chiamarla sono il DB/pg_cron (solleciti) o sistemi server, mai il browser.
// - Destinatari: presenza RandApp (`randapp.presence`, presente e non scaduta — stessa regola delle
//   7h20 del dispatcher) con ruolo manutentore; numero dal dispositivo WhatsApp registrato
//   (`notification_devices`) o, in mancanza, dal telefono del profilo.
// - Mittente: numero WhatsApp della struttura (`notification_channels.config.from`), con riserva
//   il segreto TWILIO_WHATSAPP_FROM. Nessun numero scritto nel codice (su HotelGio era una costante).
// - Modello: «richiesta_urgente_manutenzione_v2» (Utility). NON usare la v3: Meta l'ha riclassificata
//   Marketing e Twilio blocca la consegna (errore 63049). Il ContentSid si può sovrascrivere per
//   struttura (config del canale, templates.urgent) o con il segreto URGENZA_WA_TEMPLATE_SID.
// - «promemoria» (1..3) marca il sollecito per un'urgenza non ancora presa in carico; l'ora mostrata
//   resta quella di creazione dell'urgenza (letta da `randapp.urgent_alerts` tramite `alert_id`).
//
// Segreti (Supabase → Edge Functions → Secrets, MAI nel repo): TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
// TWILIO_WHATSAPP_FROM (riserva), URGENZA_WA_TEMPLATE_SID (facoltativo), NOTIFY_SYNC_SECRET
// (o URGENZA_SYNC_SECRET) per l'intestazione x-sync-secret; in alternativa gli stessi nomi stanno
// nella tabella `edge_function_secrets` del progetto, come per notify-dispatch.
// GET ?checkSid=<MessageSid> (con x-sync-secret) restituisce lo stato di consegna da Twilio.
import postgres from "npm:postgres@3.4.7";
import { pickSender, pickTemplate, romeTime, sendWhatsApp } from "../_shared/notify.js";
import { normalizePhone } from "../_shared/whatsapp-parse.js";
import { URGENZA_TEMPLATE_SID_DEFAULT, isContentSid, maskPhone, urgenzaVariables } from "../_shared/urgenza.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });
const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID") || "";
const authToken = Deno.env.get("TWILIO_AUTH_TOKEN") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sync-secret",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

// Segreto: prima la variabile della funzione, poi la tabella `edge_function_secrets` (come notify-dispatch).
async function secret(name: string): Promise<string | null> {
  const v = Deno.env.get(name);
  if (v) return v;
  try {
    const rows = await sql`select value from public.edge_function_secrets where key = ${name.toLowerCase()} limit 1`;
    return rows[0]?.value ? String(rows[0].value) : null;
  } catch {
    return null;
  }
}

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

async function authorized(req: Request): Promise<boolean> {
  const provided = req.headers.get("x-sync-secret");
  if (!provided) return false;
  for (const name of ["URGENZA_SYNC_SECRET", "NOTIFY_SYNC_SECRET"]) {
    const expected = await secret(name);
    if (expected && sameSecret(provided, expected)) return true;
  }
  return false;
}

async function checkMessageStatus(sid: string) {
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${encodeURIComponent(sid)}.json`, {
    headers: { Authorization: "Basic " + btoa(`${accountSid}:${authToken}`) },
  });
  const data = await res.json().catch(() => null);
  return { status: data?.status ?? null, errorCode: data?.error_code ?? null, errorMessage: data?.error_message ?? null };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!(await authorized(req))) return json({ ok: false, error: "Non autorizzato" }, 401);
  if (!accountSid || !authToken) return json({ ok: false, error: "Twilio non configurato" }, 500);

  const url = new URL(req.url);
  const checkSid = url.searchParams.get("checkSid");
  if (req.method === "GET" && checkSid) return json(await checkMessageStatus(checkSid));
  if (req.method !== "POST") return json({ ok: false, error: "Metodo non consentito" }, 405);

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const hotel = String(body?.hotel_id || "").trim();
  if (!hotel) return json({ ok: false, error: "hotel_id mancante" }, 400);
  const promemoria = Math.max(0, Math.floor(Number(body?.promemoria) || 0));

  // Urgenza di riferimento: ora di creazione, nota e mittente di riserva si leggono dalla riga vera.
  let createdAt = new Date().toISOString();
  let nota = String(body?.nota || "");
  let mittente = String(body?.mittente || "");
  const alertId = String(body?.alert_id || "").trim();
  if (alertId) {
    const [alert] = await sql`
      select a.created_at, a.note, coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.display_name) as creator
        from randapp.urgent_alerts a
        left join randapp.profiles p on p.auth_user_id = a.created_by
       where a.id = ${alertId} and a.hotel_id = ${hotel}`;
    if (!alert) return json({ ok: false, error: "urgenza non trovata" }, 404);
    createdAt = new Date(alert.created_at as string).toISOString();
    if (!nota) nota = String(alert.note || "");
    if (!mittente) mittente = String(alert.creator || "");
  }
  if (!nota) return json({ ok: false, error: "nota mancante" }, 400);

  // Canale WhatsApp della struttura: deve essere attivo; mittente e modello possono stare nella sua config.
  const [channel] = await sql`
    select enabled, config from randapp.notification_channels where hotel_id = ${hotel} and channel = 'whatsapp'`;
  if (!channel?.enabled) return json({ ok: true, skipped: true, motivo: "canale WhatsApp non attivo per la struttura", destinatari: 0, risultati: [] });
  const config = (channel.config || {}) as Record<string, unknown>;
  const from = pickSender(config, Deno.env.get("TWILIO_WHATSAPP_FROM") || "");
  if (!from) return json({ ok: false, error: "mittente WhatsApp non configurato per la struttura" }, 500);
  const fromConfig = pickTemplate(config, "urgent", "urgent").contentSid;
  const fromEnv = Deno.env.get("URGENZA_WA_TEMPLATE_SID") || "";
  const contentSid = fromConfig || (isContentSid(fromEnv) ? fromEnv : URGENZA_TEMPLATE_SID_DEFAULT);

  // Destinatari: manutentori presenti in struttura (presenza non scaduta, regola 7h20) con un numero noto.
  const rows = await sql`
    select pr.display_name as nome, coalesce(d.token, p.phone) as telefono
      from randapp.presence pr
      join randapp.profiles p on p.auth_user_id = pr.user_id
      left join lateral (
        select token from randapp.notification_devices
         where user_id = pr.user_id and hotel_id = pr.hotel_id and platform = 'whatsapp' and active
         order by created_at desc limit 1
      ) d on true
     where pr.hotel_id = ${hotel} and pr.present and pr.role = 'manutentore'
       and pr.since > now() - interval '7 hours 20 minutes'`;
  const seen = new Set<string>();
  const destinatari: { nome: string; telefono: string }[] = [];
  for (const r of rows as unknown as { nome: string; telefono: string | null }[]) {
    const tel = normalizePhone(r.telefono);
    if (tel && !seen.has(tel)) { seen.add(tel); destinatari.push({ nome: String(r.nome || ""), telefono: tel }); }
  }

  const variables = urgenzaVariables({ mittente, nota, promemoria, createdAt });
  const risultati = await Promise.all(destinatari.map(async (d) => {
    try {
      const sent = await sendWhatsApp({ accountSid, authToken, from, to: d.telefono, contentSid, variables });
      return { nome: d.nome, telefono: maskPhone(d.telefono), sid: sent.sid, status: sent.status };
    } catch (e) {
      return { nome: d.nome, telefono: maskPhone(d.telefono), error: e instanceof Error ? e.message : "errore" };
    }
  }));

  return json({ ok: true, hotel_id: hotel, promemoria, ora: romeTime(createdAt), destinatari: destinatari.length, risultati });
});
