// Redirect monouso per consegnare il link di autorizzazione OAuth eWeLink:
// l'URL firmato generato da `ewelink-oauth-login` non può transitare dagli
// strumenti (la firma viene redatta), quindi questa funzione lo genera lato
// server al momento del clic. Si apre con un codice monouso `k`: qui si
// confronta l'hash SHA-256 di `k` con quello salvato in
// `public.edge_function_secrets` (chiavi `oauth_link_hash` e
// `oauth_link_expires_at`), si invalida subito il codice (monouso) e si
// risponde 302 verso l'URL di autorizzazione costruito con la stessa libreria
// condivisa di `ewelink-oauth-login`. Il codice in chiaro non è salvato da
// nessuna parte: nel database c'è solo il suo hash.
// Pubblica (verify_jwt=false): il redirect del browser non ha una sessione
// Supabase; la protezione è il codice monouso a scadenza breve. Codice errato,
// scaduto o già usato → pagina di errore pulita, nessun dettaglio interno;
// un codice errato NON consuma quello valido.
import postgres from "npm:postgres@3.4.7";
import { buildLoginUrl } from "../_shared/ewelink.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10 });

async function linkRow(key: string): Promise<string | null> {
  const rows = await sql`select value from public.edge_function_secrets where key = ${key} limit 1`;
  return rows[0]?.value ? String(rows[0].value) : null;
}

async function secret(envName: string, tableKey: string): Promise<string> {
  const fromEnv = Deno.env.get(envName);
  if (fromEnv) return fromEnv;
  const value = await linkRow(tableKey);
  if (value) return value;
  throw new Error(`Segreto mancante: ${envName}`);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function burnLink(): Promise<void> {
  await sql`delete from public.edge_function_secrets where key in ('oauth_link_hash', 'oauth_link_expires_at')`;
}

const page = (title: string, message: string, status: number) =>
  new Response(
    `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body style="font-family: system-ui, sans-serif; text-align: center; padding: 3rem 1rem;"><h1>${title}</h1><p>${message}</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const k = url.searchParams.get("k");
  if (!k) {
    // Apertura senza codice (prova tecnica o link sbagliato): errore pulito, nessuna scrittura.
    return page("Collegamento non valido", "Codice mancante. Chiedi un nuovo collegamento di autorizzazione.", 400);
  }
  try {
    const [storedHash, expiresAt] = await Promise.all([linkRow("oauth_link_hash"), linkRow("oauth_link_expires_at")]);
    if (!storedHash || !expiresAt) {
      // Nessun codice attivo: già usato oppure mai emesso.
      return page("Collegamento non più valido", "Questo collegamento è già stato usato o non è più attivo. Chiedi un nuovo collegamento di autorizzazione.", 410);
    }
    if (Date.now() > Date.parse(expiresAt)) {
      await burnLink();
      return page("Collegamento scaduto", "Questo collegamento è scaduto. Chiedi un nuovo collegamento di autorizzazione.", 410);
    }
    const candidateHash = await sha256Hex(k);
    if (!sameSecret(candidateHash, storedHash)) {
      // Codice errato: errore pulito e codice valido NON consumato.
      return page("Collegamento non valido", "Codice non riconosciuto. Chiedi un nuovo collegamento di autorizzazione.", 400);
    }
    // Monouso: invalida il codice prima di generare l'URL di autorizzazione.
    await burnLink();
    const [appId, appSecret] = await Promise.all([
      secret("EWELINK_APP_ID", "ewelink_app_id"),
      secret("EWELINK_APP_SECRET", "ewelink_app_secret"),
    ]);
    const redirectUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/ewelink-oauth-callback`;
    const target = await buildLoginUrl({ appId, appSecret }, { redirectUrl, state: "randapp" });
    return new Response(null, { status: 302, headers: { Location: target, "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("ewelink-oauth-go", (e as Error).message);
    return page("Collegamento non riuscito", "Si è verificato un problema. Chiedi un nuovo collegamento di autorizzazione.", 502);
  }
});
