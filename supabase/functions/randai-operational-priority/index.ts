// RandAI — priorità operative: classifica in sola lettura delle segnalazioni aperte.
// Port della funzione MultiHotel omonima (v7), adattata allo schema `randapp`:
// legge `randapp.issues` (non più `segnalazioni`) e la memoria verificata `randai_memory`.
// Adattamenti di modello: l'urgenza ha 4 livelli (bassa/normale/alta/urgente; la vecchia
// `media` è la nuova `normale`); il blocco «attesa ricambio» si riconosce da stato
// `attesa_pezzo` o da `part_needed`; il tecnico esterno dal `technician_id` con eventuale
// appuntamento (`appointment_at`). Il segnale «stato camera» di `segnalazioni`
// (stato_camera) non ha un corrispondente in `issues` e non viene più usato.
// Nessuna scrittura: propone, non tocca. Nome pubblicato: "randai-operational-priority".
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, service, { db: { schema: "randapp" }, auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const norm = (value: unknown) => String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const HIGH_RISK = ["perdita", "acqua", "allag", "elettric", "quadro", "ascensor", "gas", "incend", "fumo", "serratura", "porta ingresso"];

function scoreIssue(issue: any, memory: any[], actor: any) {
  const reasons: string[] = [];
  const blockers: string[] = [];
  let score = issue.urgency === "urgente" ? 75 : issue.urgency === "alta" ? 60 : issue.urgency === "normale" ? 35 : 18;
  if (issue.urgency === "urgente") reasons.push("urgenza massima dichiarata");
  else if (issue.urgency === "alta") reasons.push("urgenza alta dichiarata");
  else if (issue.urgency === "normale") reasons.push("urgenza normale");

  const text = norm([issue.category, issue.title, issue.description, issue.room].join(" "));
  if (HIGH_RISK.some((token) => text.includes(token))) { score += 18; reasons.push("possibile impatto su sicurezza o danni"); }

  const ageHours = issue.created_at ? Math.max(0, (Date.now() - new Date(issue.created_at).getTime()) / 3_600_000) : 0;
  if (ageHours >= 2) { const bonus = Math.min(16, Math.floor(ageHours / 4) * 3); score += bonus; reasons.push(`aperta da ${Math.floor(ageHours)} ore`); }

  if (issue.status === "attesa_pezzo" || issue.part_needed) { score -= 24; blockers.push("in attesa di ricambio"); }
  if (issue.technician_id) {
    const futureArrival = issue.appointment_at && new Date(issue.appointment_at).getTime() > Date.now();
    score -= futureArrival ? 28 : 14;
    blockers.push(futureArrival ? "tecnico esterno già atteso" : "tecnico esterno richiesto");
  }

  const related = memory.filter((m) => norm(m.category) === norm(issue.category));
  const confirmations = related.reduce((sum, m) => sum + Number(m.confirmation_count || 0), 0);
  if (confirmations >= 2) { score += Math.min(10, confirmations * 2); reasons.push(`${confirmations} conferme da casi verificati simili`); }
  const failures = related.reduce((sum, m) => sum + Number(m.failure_count || 0), 0);
  if (failures >= 2) { score += 5; reasons.push("storico con ricorrenze/problematiche ripetute"); }

  const actionable = blockers.length === 0;
  if (!actionable) reasons.push("importante ma non pienamente azionabile adesso");
  const finalScore = clamp(score);
  const priorityLabel = finalScore >= 80 ? "Critica" : finalScore >= 60 ? "Alta" : finalScore >= 40 ? "Media" : "Bassa";
  const role = norm(actor?.role);
  const assignmentSuggestion = actionable && role.includes("manut") && actor?.name ? `prendila tu (${actor.name})` : actionable ? "assegnare a un manutentore disponibile" : null;

  return { id: issue.id, room: issue.room, category: issue.category, title: issue.title || issue.description || "", status: issue.status, score: finalScore, priorityLabel, reasons, blockers, actionable, assignmentSuggestion, createdAt: issue.created_at };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  try {
    const client = createClient(url, anon, { db: { schema: "randapp" }, global: { headers: { Authorization: req.headers.get("authorization") || "" } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: userData, error: userError } = await client.auth.getUser();
    if (userError || !userData.user) return json({ ok: false, error: "unauthorized" }, 401);
    const body = await req.json().catch(() => ({}));
    const hotelId = String(body?.hotel_id || "").trim();
    if (!hotelId) return json({ ok: false, error: "hotel_required" }, 400);
    const { data: membership } = await admin.from("hotel_memberships").select("active").eq("auth_user_id", userData.user.id).eq("hotel_id", hotelId).maybeSingle();
    if (!membership?.active) return json({ ok: false, error: "forbidden" }, 403);

    const [issuesResult, memoryResult] = await Promise.all([
      admin.from("issues").select("id,hotel_id,room,urgency,category,status,title,description,created_at,updated_at,part_needed,technician_id,appointment_at").eq("hotel_id", hotelId).neq("status", "completata").order("created_at", { ascending: true }).limit(100),
      admin.from("randai_memory").select("category,confirmation_count,failure_count,last_confirmed_at").eq("hotel_id", hotelId).eq("outcome", "resolved").order("last_confirmed_at", { ascending: false }).limit(100),
    ]);
    if (issuesResult.error) throw issuesResult.error;
    if (memoryResult.error) throw memoryResult.error;

    const items = (issuesResult.data || []).map((issue) => scoreIssue(issue, memoryResult.data || [], body?.actor || {})).sort((a, b) => {
      if (a.actionable !== b.actionable) return a.actionable ? -1 : 1;
      return b.score - a.score || new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
    });
    const recommendation = items.find((item) => item.actionable) || items[0] || null;
    return json({ ok: true, recommendation, items: items.slice(0, 10), generatedAt: new Date().toISOString(), policy: "recommendation_first" });
  } catch (error) {
    console.error("randai-operational-priority", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, error: "priority_unavailable" }, 500);
  }
});
