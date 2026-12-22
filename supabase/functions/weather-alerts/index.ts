// Edge Function: weather-alerts
// Avvisi meteo operativi per struttura (vento e pioggia), da Open-Meteo.
//
// Riscrittura adattata del vecchio `weather-alert-worker` di MultiHotel (v10), che inviava
// da solo un messaggio ntfy sul topic della struttura leggendo le vecchie tabelle `public`.
// Soglie, testi, finestra di valutazione (-30 min / +2 ore) e antiripetizione sono gli stessi;
// cambia il modello, che qui è quello della nuova app (migration 0013):
// - Consegna: niente ntfy diretto. La funzione crea l'avviso con `randapp.notify(...)`:
//   casella in app per i destinatari + coda `notification_deliveries`, da cui `notify-dispatch`
//   (ogni minuto) invia su ntfy/push/WhatsApp secondo canali accesi, preferenze e dispositivi.
// - Destinatari: i manutentori della struttura «in struttura» in quel momento
//   (`p_only_present = true`: tabella `randapp.presence`, stessa finestra di 7h20 del vecchio
//   controllo di presenza). Se non c'è nessun manutentore in struttura, non parte nessun avviso,
//   come nel vecchio worker.
// - Stato/antiripetizione: `randapp.notification_state`, chiave `weather:<hotel_id>`, come i
//   controlli sensori della 0013 (non una tabella nuova).
// - Tipo di notifica: `weather_alert`, aggiunto dalla migration 0047 alla lista della 0013.
// - Coordinate: la tabella `randapp.hotels` non le ha; stanno in `_shared/weather.js`
//   (stessi valori del vecchio worker).
//
// Chiamata solo da pg_cron (seed `07_weather_cron.sql`: ogni 2 ore nella fascia diurna UTC,
// come il vecchio job `weather-alert-worker-2h-daytime`), mai dal browser: intestazione
// `x-sync-secret` come gli altri worker (notify-dispatch, ewelink-sync).
// Segreti (Supabase → Edge Functions → Secrets, MAI nel repo): NOTIFY_SYNC_SECRET
// (o SENSOR_SYNC_SECRET) per l'intestazione; in alternativa gli stessi nomi stanno nella
// tabella `edge_function_secrets` del progetto, come per notify-dispatch.
import postgres from "npm:postgres@3.4.7";
import { WEATHER_HOTELS, evaluateWeather, shouldNotifyWeather, weatherBody, weatherTitle } from "../_shared/weather.js";

// Postgres diretto (SUPABASE_DB_URL), come notify-dispatch e come il vecchio worker.
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Previsioni Open-Meteo: stessi parametri e stessi ritenti (3, timeout 6,5 s) del vecchio worker.
async function fetchWeather(coords: { latitude: number; longitude: number }) {
  const qs = new URLSearchParams({
    latitude: String(coords.latitude), longitude: String(coords.longitude),
    hourly: "precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m",
    forecast_days: "2", timezone: "Europe/Rome", wind_speed_unit: "kmh",
  });
  const endpoint = `https://api.open-meteo.com/v1/forecast?${qs}`;
  let lastError = "open_meteo_unknown";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6500);
      const res = await fetch(endpoint, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) return await res.json();
      lastError = `open_meteo_${res.status}`;
      if (res.status < 500 && res.status !== 429) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "open_meteo_fetch_failed";
    }
    if (attempt < 3) await sleep(250 * attempt);
  }
  throw new Error(lastError);
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ ok: false, error: "Metodo non consentito" }, 405);
    const provided = req.headers.get("x-sync-secret");
    const expected = (await secret("NOTIFY_SYNC_SECRET")) ?? (await secret("SENSOR_SYNC_SECRET"));
    if (!provided || !expected || !sameSecret(provided, expected)) return json({ ok: false, error: "Non autorizzato" }, 401);

    const hotels = await sql`select id, name from randapp.hotels where active order by id`;
    const summary: unknown[] = [];
    for (const hotel of hotels) {
      const coords = WEATHER_HOTELS[hotel.id as string];
      if (!coords) {
        summary.push({ hotel_id: hotel.id, error: "coordinate_mancanti" });
        continue;
      }
      try {
        const result = evaluateWeather(await fetchWeather(coords));
        const key = `weather:${hotel.id}`;
        const stRows = await sql`select value from randapp.notification_state where key = ${key} limit 1`;
        const previous = (stRows[0]?.value ?? null) as { signature?: string; level?: string; notified_at?: string | null } | null;
        let recipients = 0;
        if (shouldNotifyWeather(previous, result)) {
          const rows = await sql`select randapp.notify(${hotel.id}, array['manutentore'], null, 'weather_alert',
            ${weatherTitle(String(hotel.name))}, ${weatherBody(result)}, '/notifications',
            ${result.level === "danger" ? "urgent" : "normal"}, null, null, true) as n`;
          recipients = Number(rows[0]?.n ?? 0);
        }
        const notified = recipients > 0;
        const value = {
          level: result.level, signature: result.signature,
          gust: result.gust, wind: result.wind,
          rain_probability: result.rainProbability, rain_amount: result.rainAmount,
          actions: result.actions, checked_at: new Date().toISOString(),
          notified_at: notified ? new Date().toISOString() : (previous?.notified_at ?? null),
        };
        await sql`insert into randapp.notification_state (key, value) values (${key}, ${sql.json(value)})
          on conflict (key) do update set value = excluded.value, updated_at = now()`;
        summary.push({ hotel_id: hotel.id, level: result.level, notified, recipients });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown";
        console.error("weather-alerts", hotel.id, reason);
        summary.push({ hotel_id: hotel.id, error: true, reason: reason.slice(0, 120) });
      }
    }
    const ok = summary.every((item) => !(item as { error?: unknown }).error);
    return json({ ok, summary });
  } catch (error) {
    return json({ ok: false, error: String((error as Error)?.message ?? error).slice(0, 200) }, 500);
  }
});
