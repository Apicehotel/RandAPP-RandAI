// Genera l'URL di autorizzazione OAuth 2.0 eWeLink da aprire nel browser per
// collegare (o ricollegare) l'account dei sensori: pagina ufficiale eWeLink
// (c2ccdn.coolkit.cc/oauth/index.html) firmata con l'app secret, redirect verso
// `ewelink-oauth-callback` di questo progetto.
// Protetta dal segreto di sincronizzazione (header x-sync-secret, come ewelink-sync):
// l'URL contiene l'identificativo dell'app e la sua firma, quindi lo riceve solo chi
// chiama lato server. Mai esposta al browser dell'app.
import postgres from "npm:postgres@3.4.7";
import { buildLoginUrl } from "../_shared/ewelink.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

async function secret(envName: string, tableKey: string): Promise<string> {
  const fromEnv = Deno.env.get(envName);
  if (fromEnv) return fromEnv;
  const rows = await sql`select value from public.edge_function_secrets where key = ${tableKey} limit 1`;
  if (rows[0]?.value) return String(rows[0].value);
  throw new Error(`Segreto mancante: ${envName}`);
}

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

Deno.serve(async (req) => {
  try {
    const provided = req.headers.get("x-sync-secret");
    if (provided === null) return json({ ok: false, error: "Non autorizzato" }, 401);
    const expected = await secret("SYNC_SECRET", "sensor_sync_secret");
    if (!sameSecret(provided, expected)) return json({ ok: false, error: "Non autorizzato" }, 401);

    const [appId, appSecret] = await Promise.all([
      secret("EWELINK_APP_ID", "ewelink_app_id"),
      secret("EWELINK_APP_SECRET", "ewelink_app_secret"),
    ]);
    const redirectUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/ewelink-oauth-callback`;
    const url = await buildLoginUrl({ appId, appSecret }, { redirectUrl, state: "randapp" });
    return json({ ok: true, url, redirect_url: redirectUrl });
  } catch (e) {
    console.error("ewelink-oauth-login", (e as Error).message);
    return json({ ok: false, error: "temporary_error" }, 500);
  }
});
