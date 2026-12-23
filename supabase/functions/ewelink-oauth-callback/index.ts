// Callback OAuth 2.0 eWeLink: riceve il `code` dopo che Domenico ha autorizzato
// l'app «RandApp» sulla pagina ufficiale eWeLink, lo scambia con access token +
// refresh token (API v2, POST /v2/user/oauth/token firmato) e salva i token nella
// tabella `public.edge_function_secrets` dello stesso progetto (chiavi
// ewelink_access_token, ewelink_refresh_token, ewelink_token_expires_at, ewelink_region).
// I valori dei token non compaiono MAI in log, risposte o pagine: la risposta è una
// pagina HTML minima di conferma. Pubblica (verify_jwt=false): il redirect del browser
// non ha una sessione Supabase; la protezione è il `code` monouso di eWeLink.
// Il Redirect URL da impostare nella console sviluppatori eWeLink è l'URL pubblico
// di questa funzione: <SUPABASE_URL>/functions/v1/ewelink-oauth-callback.
import postgres from "npm:postgres@3.4.7";
import { exchangeCode } from "../_shared/ewelink.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

async function secret(envName: string, tableKey: string): Promise<string> {
  const fromEnv = Deno.env.get(envName);
  if (fromEnv) return fromEnv;
  const rows = await sql`select value from public.edge_function_secrets where key = ${tableKey} limit 1`;
  if (rows[0]?.value) return String(rows[0].value);
  throw new Error(`Segreto mancante: ${envName}`);
}

async function saveSecret(tableKey: string, value: string): Promise<void> {
  await sql`
    insert into public.edge_function_secrets (key, value) values (${tableKey}, ${value})
    on conflict (key) do update set value = excluded.value`;
}

const page = (title: string, message: string, status: number) =>
  new Response(
    `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body style="font-family: system-ui, sans-serif; text-align: center; padding: 3rem 1rem;"><h1>${title}</h1><p>${message}</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  if (!code) {
    // Apertura senza code (prova tecnica o link sbagliato): errore pulito, nessuna scrittura.
    return page("Autorizzazione non riuscita", "Codice di autorizzazione mancante. Apri il collegamento di autorizzazione dall'app e riprova.", 400);
  }
  try {
    const [appId, appSecret] = await Promise.all([
      secret("EWELINK_APP_ID", "ewelink_app_id"),
      secret("EWELINK_APP_SECRET", "ewelink_app_secret"),
    ]);
    const region = url.searchParams.get("region") || Deno.env.get("EWELINK_REGION") || "eu";
    const redirectUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/ewelink-oauth-callback`;
    const tokens = await exchangeCode({ appId, appSecret }, { code, redirectUrl, region });
    await saveSecret("ewelink_access_token", tokens.accessToken);
    if (tokens.refreshToken) await saveSecret("ewelink_refresh_token", tokens.refreshToken);
    await saveSecret("ewelink_token_expires_at", new Date(Date.now() + TOKEN_TTL_MS).toISOString());
    await saveSecret("ewelink_region", tokens.region);
    return page("Autorizzazione completata", "Collegamento eWeLink riuscito: i sensori si aggiorneranno da soli. Puoi chiudere questa pagina.", 200);
  } catch (e) {
    console.error("ewelink-oauth-callback", (e as Error).message);
    return page("Autorizzazione non riuscita", "Lo scambio del codice con eWeLink non è riuscito. Riprova il collegamento dall'app.", 502);
  }
});
