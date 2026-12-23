// Legge i dispositivi eWeLink e aggiorna la tabella `sensors` (tutte le strutture).
// Autenticazione: prima i token OAuth 2.0 salvati dalla callback `ewelink-oauth-callback`
// (access token 30 giorni + refresh automatico), come riserva il login diretto email/password.
// Abbinamento sensori: primario per NOME (i dispositivi sono condivisi e ricondivisi sempre
// con lo stesso nome; l'id può cambiare e viene aggiornato sulla riga), ripiego per id.
// Stesso schema della vecchia app (sync-sensori-temperatura): sola lettura, Postgres diretto.
// Elenco paginato (30/pagina) + recupero per id dei sensori già in app ma assenti dall'elenco
// (come HotelGio: POST /v2/device/thing). Logica in `_shared/ewelink.js`.
// Si chiama ogni ora (pg_cron) e all'apertura scheda Sensori; intestazione x-sync-secret,
// oppure dal tasto "Aggiorna" dell'app con la sessione dell'utente (permesso sensors.view).
//   ?dry=1  -> mostra cosa leggerebbe, senza scrivere nulla (per provare)
//
// Credenziali: prima i segreti della funzione, poi (come la vecchia app) la tabella
// `edge_function_secrets` dello stesso progetto, chiavi ewelink_app_id, ewelink_app_secret,
// ewelink_email, ewelink_password, sensor_sync_secret. Mai nel repo né in chat.
//   Segreti opzionali: EWELINK_REGION (eu), EWELINK_COUNTRY_CODE (+39), EWELINK_HOTEL_ID (es. hotelgio)
// SUPABASE_DB_URL lo fornisce Supabase. NON si usa la chiave service_role via PostgREST:
// dal 1 ottobre 2026 risponde 401 alle Edge Function (lo stesso problema della vecchia app).
import postgres from "npm:postgres@3.4.7";
import { listThings, listThingsByIds, login, matchReadingsByName, refreshAccessToken, toReadings } from "../_shared/ewelink.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

async function secret(envName: string, tableKey: string): Promise<string> {
  const fromEnv = Deno.env.get(envName);
  if (fromEnv) return fromEnv;
  try {
    const rows = await sql`select value from public.edge_function_secrets where key = ${tableKey} limit 1`;
    if (rows[0]?.value) return String(rows[0].value);
  } catch {
    /* tabella assente: si passa all'errore sotto */
  }
  throw new Error(`Segreto mancante: ${envName}`);
}

// CORS: il tasto "Aggiorna" e l'apertura della scheda Sensori chiamano la funzione dal browser (POST con
// intestazioni proprie), quindi il browser prima fa una richiesta OPTIONS. Senza queste intestazioni la
// chiamata veniva bloccata («No 'Access-Control-Allow-Origin' header»). L'accesso resta protetto dal token dell'utente.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-sync-secret",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

// Confronto a tempo costante del segreto di chiamata.
function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// Come `secret`, ma restituisce null invece di lanciare: serve per i token OAuth,
// che esistono solo dopo l'autorizzazione di Domenico dalla callback.
async function trySecret(envName: string, tableKey: string): Promise<string | null> {
  const fromEnv = Deno.env.get(envName);
  if (fromEnv) return fromEnv;
  try {
    const rows = await sql`select value from public.edge_function_secrets where key = ${tableKey} limit 1`;
    if (rows[0]?.value) return String(rows[0].value);
  } catch { /* tabella assente */ }
  return null;
}

// Salva/aggiorna una chiave nella tabella dei segreti (token OAuth e loro scadenza).
// I valori non vengono mai registrati nei log né restituiti nelle risposte.
async function saveSecret(tableKey: string, value: string): Promise<void> {
  await sql`
    insert into public.edge_function_secrets (key, value) values (${tableKey}, ${value})
    on conflict (key) do update set value = excluded.value`;
}

// La sessione eWeLink dura a lungo: la teniamo finché l'istanza resta calda.
let session: { token: string; region: string } | null = null;
let authMode: "oauth" | "login" | null = null;

// L'access token OAuth dura 30 giorni: lo si rinnova col refresh token quando manca
// meno di un giorno alla scadenza registrata, o subito se l'API lo rifiuta come scaduto.
const TOKEN_REFRESH_MARGIN_MS = 24 * 3600 * 1000;
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

async function saveTokens(tokens: { accessToken: string; refreshToken: string | null; region: string }): Promise<void> {
  await saveSecret("ewelink_access_token", tokens.accessToken);
  if (tokens.refreshToken) await saveSecret("ewelink_refresh_token", tokens.refreshToken);
  await saveSecret("ewelink_token_expires_at", new Date(Date.now() + TOKEN_TTL_MS).toISOString());
  await saveSecret("ewelink_region", tokens.region);
}

async function refreshStored(cfg: Record<string, string>, refreshToken: string, region: string) {
  const tokens = await refreshAccessToken(cfg, { refreshToken, region });
  await saveTokens({ ...tokens, refreshToken: tokens.refreshToken ?? refreshToken });
  return { token: tokens.accessToken, region: tokens.region };
}

// Acquisizione sessione, in ordine: token OAuth salvato (rinnovato se serve) ->
// refresh token -> login diretto email/password (riserva: con l'APPID da portale
// il login diretto è rifiutato, codice 407; resta per compatibilità).
async function acquireSession(cfg: Record<string, string>): Promise<{ token: string; region: string }> {
  const [accessToken, refreshToken, expiresAt, storedRegion] = await Promise.all([
    trySecret("EWELINK_ACCESS_TOKEN", "ewelink_access_token"),
    trySecret("EWELINK_REFRESH_TOKEN", "ewelink_refresh_token"),
    trySecret("EWELINK_TOKEN_EXPIRES_AT", "ewelink_token_expires_at"),
    trySecret("EWELINK_REGION", "ewelink_region"),
  ]);
  const region = storedRegion || cfg.region || "eu";
  if (accessToken) {
    const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
    if (!Number.isFinite(expMs) || expMs - Date.now() > TOKEN_REFRESH_MARGIN_MS || !refreshToken) {
      authMode = "oauth";
      return { token: accessToken, region };
    }
    try {
      const s = await refreshStored(cfg, refreshToken, region);
      authMode = "oauth";
      return s;
    } catch { /* refresh rifiutato: si riprova sotto col login diretto */ }
  } else if (refreshToken) {
    try {
      const s = await refreshStored(cfg, refreshToken, region);
      authMode = "oauth";
      return s;
    } catch { /* refresh rifiutato: si riprova sotto col login diretto */ }
  }
  authMode = "login";
  return login(cfg);
}

async function withSession<T>(cfg: Record<string, string>, fn: (s: { token: string; region: string }) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!session) session = await acquireSession(cfg);
    try {
      return await fn(session);
    } catch (e) {
      if ((e as { code?: string }).code === "expired") {
        session = null;
        // Token OAuth rifiutato come scaduto: un giro di refresh prima di arrendersi al login.
        if (authMode === "oauth" && attempt === 0) {
          const refreshToken = await trySecret("EWELINK_REFRESH_TOKEN", "ewelink_refresh_token");
          if (refreshToken) {
            try {
              session = await refreshStored(cfg, refreshToken, cfg.region || "eu");
              continue;
            } catch { session = null; }
          }
        }
        continue;
      }
      throw e;
    }
  }
  throw new Error("Sessione eWeLink non valida");
}

Deno.serve(async (req) => {
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ ok: false, error: "Metodo non consentito" }, 405);
    const dry = new URL(req.url).searchParams.get("dry") === "1";
    let hotelId = Deno.env.get("EWELINK_HOTEL_ID") ?? "hotelgio";
    let byUser = false;

    const provided = req.headers.get("x-sync-secret");
    if (provided !== null) {
      // Chiamata programmata (pg_cron): segreto di sincronizzazione.
      const expected = await secret("SYNC_SECRET", "sensor_sync_secret");
      if (!sameSecret(provided, expected)) return json({ ok: false, error: "Non autorizzato" }, 401);
    } else {
      // Tasto "Aggiorna" dell'app: utente con sessione valida e permesso sensors.view nella struttura.
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (!token) return json({ ok: false, error: "Non autorizzato" }, 401);
      const who = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
        headers: { Authorization: `Bearer ${token}`, apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "" },
      });
      const uid = who.ok ? (await who.json())?.id : null;
      if (!uid) return json({ ok: false, error: "Non autorizzato" }, 401);
      const body = await req.json().catch(() => ({}));
      if (typeof body.hotel_id === "string" && body.hotel_id) hotelId = body.hotel_id;
      const allowed = await sql`
        select 1 from randapp.hotel_memberships m
        join randapp.role_permissions rp on rp.role = m.role
        where m.auth_user_id = ${uid} and m.hotel_id = ${hotelId} and m.active and rp.permission = 'sensors.view' limit 1`;
      if (allowed.length === 0) return json({ ok: false, error: "Non autorizzato" }, 403);
      byUser = true;
      // Freno: se i dati sono già di meno di 60 secondi fa non si richiama eWeLink.
      const [recent] = await sql`select max(last_seen) > now() - interval '60 seconds' as fresh from randapp.sensors where hotel_id = ${hotelId}`;
      if (recent?.fresh) return json({ ok: true, throttled: true });
    }

    const [appId, appSecret, email, password] = await Promise.all([
      secret("EWELINK_APP_ID", "ewelink_app_id"),
      secret("EWELINK_APP_SECRET", "ewelink_app_secret"),
      // Email/password servono solo al ramo di riserva (login diretto): coi token
      // OAuth salvati possono anche mancare, quindi non sono più obbligatori qui.
      trySecret("EWELINK_EMAIL", "ewelink_email"),
      trySecret("EWELINK_PASSWORD", "ewelink_password"),
    ]);
    const cfg = {
      appId, appSecret,
      email: email ?? "", password: password ?? "",
      region: Deno.env.get("EWELINK_REGION") ?? "eu",
      countryCode: Deno.env.get("EWELINK_COUNTRY_CODE") ?? "+39",
    };
    // Un solo account eWeLink serve tutte le strutture: si aggiornano i sensori di tutte.
    // Abbinamento primario PER NOME (regola 2026-12-23: i dispositivi sono condivisi e
    // ricondivisi sempre con lo stesso nome; l'id può cambiare), ripiego per id.
    const known = await sql`select id, hotel_id, device_key, name, last_seen from randapp.sensors where active`;

    let things = await withSession(cfg, (s) => listThings(s, cfg.appId));
    let readings = toReadings(things);
    let match = matchReadingsByName(known as any, readings);
    // Recupero per id dei sensori non visti nell'elenco (brand/autorizzazione, altra famiglia):
    // come HotelGio, POST /v2/device/thing con gli id noti dei soli sensori mancanti.
    let recovered = 0;
    if (match.missing.length) {
      const extra = await withSession(cfg, (s) => listThingsByIds(s, cfg.appId, match.missing.map((m: any) => m.device_key)));
      recovered = extra.length;
      if (extra.length) {
        things = things.concat(extra);
        readings = toReadings(things);
        match = matchReadingsByName(known as any, readings);
      }
    }

    const matched = match.pairs;
    const matchedByName = matched.filter((p) => p.via === "name").length;
    // Ricomparsa con id nuovo: la riga esistente cambia codice dispositivo, a parità di nome.
    const rekeys = matched.filter((p) => p.rekey);
    // Dispositivi eWeLink senza sensore nell'app: servono per l'anagrafica ("codice dispositivo").
    const unmatched = match.unmatched.map((r) => ({ device_key: r.device_key, name: r.name }));
    // Sensori in anagrafica non visti in questo giro: NON è un errore (possono essere
    // semplicemente non condivisi in questo momento); si dichiarano e basta.
    const missing = match.missing.map((s: any) => ({ device_key: s.device_key, name: s.name, last_seen: s.last_seen }));

    let updated = 0;
    let rekeyed = 0;
    if (!dry && matched.length) {
      // Prima i cambi di codice (rekey): se il nuovo codice è già di un'altra riga si salta
      // quel rekey (vincolo UNIQUE (hotel_id, device_key)) e la lettura resta per id vecchio.
      const takenKeys = new Set(known.map((s: any) => `${s.hotel_id}|${s.device_key}`));
      for (const p of rekeys) {
        const s: any = p.sensor;
        const target = `${s.hotel_id}|${p.rekey}`;
        if (takenKeys.has(target)) continue;
        const res = await sql`
          update randapp.sensors set device_key = ${p.rekey}
          where id = ${s.id} and device_key = ${s.device_key}`;
        if (res.count > 0) {
          rekeyed += res.count;
          takenKeys.delete(`${s.hotel_id}|${s.device_key}`);
          takenKeys.add(target);
          s.device_key = p.rekey;
        }
      }
      // Poi le letture, abbinate per id riga (immune ai rekey appena fatti).
      const rows = matched.map((p) => ({ id: (p.sensor as any).id, ...p.reading }));
      const res = await sql`
        update randapp.sensors s set
          online = r.online,
          last_seen = r.last_seen,
          temperature = coalesce(r.temperature, s.temperature),
          humidity = coalesce(r.humidity, s.humidity),
          switch_state = coalesce(r.switch_state, s.switch_state)
        from jsonb_to_recordset(${sql.json(rows as any)}::jsonb)
          as r(id uuid, online boolean, last_seen timestamptz, temperature numeric, humidity numeric, switch_state text)
        where s.id = r.id
      `;
      updated = res.count;
    }
    return json({
      ok: true, dry, by_user: byUser, auth: authMode,
      found: readings.length, matched: matched.length, matched_by_name: matchedByName,
      updated, rekeyed, recovered,
      unmatched, missing,
    });
  } catch (e) {
    console.error("ewelink-sync", (e as Error).message);
    return json({ ok: false, error: "temporary_error" }, 500);
  }
});
