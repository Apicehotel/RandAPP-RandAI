// Lancio MANUALE della sincronizzazione eWeLink, dal tasto «Sincronizza ora»
// della schermata «Sensori e impianti» (visibile solo ad admin e direzione).
// verify_jwt = true (config.toml): il gateway esige un JWT utente valido.
// Qui si verifica che il chiamante abbia una membership attiva con ruolo
// admin o direzione (nella struttura passata nel corpo, o in una qualsiasi),
// poi si chiama `ewelink-sync` lato server col segreto di sincronizzazione
// letto da `public.edge_function_secrets`: il segreto non arriva mai al
// browser e la risposta contiene solo i campi dichiarati dell'esito
// (vedi `_shared/manual-sync.js`). Nessun freno di 60 secondi: è il lancio
// esplicito di un responsabile, la stessa sync del job pg_cron ogni 20 minuti.
import postgres from "npm:postgres@3.4.7";
import { canLaunchManualSync, pickSyncOutcome } from "../_shared/manual-sync.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

// CORS: il tasto chiama la funzione dal browser (POST con intestazioni proprie),
// quindi il browser prima fa una richiesta OPTIONS.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

// Segreto di sincronizzazione: prima l'env della funzione, poi la tabella
// (stesso ordine di `ewelink-sync`). Il valore non viene mai registrato
// nei log né restituito nelle risposte.
async function syncSecret(): Promise<string | null> {
  const fromEnv = Deno.env.get("SYNC_SECRET");
  if (fromEnv) return fromEnv;
  try {
    const rows = await sql`select value from public.edge_function_secrets where key = 'sensor_sync_secret' limit 1`;
    if (rows[0]?.value) return String(rows[0].value);
  } catch { /* tabella assente */ }
  return null;
}

Deno.serve(async (req) => {
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ ok: false, error: "Metodo non consentito" }, 405);

    // Utente dal JWT (il gateway lo ha già validato: verify_jwt = true).
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ ok: false, error: "Non autorizzato" }, 401);
    const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "" },
    });
    const uid = who.ok ? (await who.json())?.id : null;
    if (!uid) return json({ ok: false, error: "Non autorizzato" }, 401);

    const body = await req.json().catch(() => ({}));
    const hotelId = typeof body.hotel_id === "string" && body.hotel_id ? body.hotel_id : null;

    // Ruolo: membership attiva admin/direzione (struttura del corpo, o una qualsiasi).
    const memberships = await sql`
      select role from randapp.hotel_memberships
      where auth_user_id = ${uid} and active
        and (${hotelId}::text is null or hotel_id = ${hotelId})
      limit 50`;
    if (!memberships.some((m) => canLaunchManualSync(m.role))) {
      return json({ ok: false, error: "Solo admin o direzione possono lanciare la sincronizzazione" }, 403);
    }

    const secretValue = await syncSecret();
    if (!secretValue) return json({ ok: false, error: "temporary_error" }, 500);

    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/ewelink-sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sync-secret": secretValue },
      body: "{}",
      signal: AbortSignal.timeout(120_000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) {
      return json({ ok: false, error: "Sincronizzazione non riuscita: riprova tra un minuto" }, 502);
    }
    return json(pickSyncOutcome(out));
  } catch (e) {
    console.error("ewelink-sync-manual", (e as Error).message);
    return json({ ok: false, error: "temporary_error" }, 500);
  }
});
