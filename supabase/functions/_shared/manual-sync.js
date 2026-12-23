// Lancio manuale della sync eWeLink: chi può lanciarla e cosa può tornare al browser.
// Logica pura (JavaScript, testabile in Node): la funzione `ewelink-sync-manual`
// gira in Deno e non passa dal build dell'app.

// Solo questi ruoli possono lanciare la sincronizzazione completa a richiesta:
// è la stessa sync del job pg_cron (tutte le strutture, col segreto di sync
// tenuto lato server), quindi non basta il permesso di vista dei sensori.
export const SYNC_MANAGER_ROLES = ["admin", "direzione"];

export const canLaunchManualSync = (role) => SYNC_MANAGER_ROLES.includes(role);

// L'esito che la wrapper restituisce al browser: solo i campi dichiarati della
// risposta di `ewelink-sync`, mai altro (niente segreti, niente dettagli interni).
const OUTCOME_FIELDS = [
  "ok", "auth", "found", "matched", "matched_by_name",
  "updated", "rekeyed", "recovered", "unmatched", "missing",
];

export function pickSyncOutcome(out) {
  const src = out && typeof out === "object" ? out : {};
  const picked = {};
  for (const key of OUTCOME_FIELDS) if (src[key] !== undefined) picked[key] = src[key];
  return picked;
}
