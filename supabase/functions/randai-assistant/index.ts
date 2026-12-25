// RandAI — il «cervello»: risposte in sola lettura da conoscenza verificata (memoria dei
// casi, procedure approvate, documenti, impianti, sensori, diagnostica HVAC per zone).
// Recupero deterministico: nessun LLM scrive le risposte. Messa a punto dall'eval 6.4:
// la diagnostica HVAC di zona risponde solo a domande di clima (Q6) e le richieste di
// azione ricevono un rifiuto pulito «actions_not_enabled», senza scritture (Q11) e le
// procedure approvate si presentano solo se tematicamente pertinenti: il solo numero
// camera non aggancia la regola di numerazione a un altro tema (Q6, secondo aggancio).
// Port della funzione MultiHotel
// omonima (v16), adattata allo schema `randapp` (issues/interventions/sensors al posto
// delle vecchie tabelle operative). L'azione diagnostica OpenAI dell'originale NON è
// portata: per decisione di Domenico il generativo resta spento e sul progetto nuovo non
// esiste la chiave OpenAI; la richiesta `openai_connection` riceve una risposta
// "diagnostic_disabled" senza chiamate di rete. Nome pubblicato: "randai-assistant".
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildHvacDiagnostic, inferHvacMode, selectHvacZone } from "../_shared/hvac-routing.js";
import { detectRandAIIntent, detectRandAISection, filterSensorsBySection, isRandAIActionRequest, isRandAIClimateQuery, isRandAISensorContextQuery, randAIQueryTopicWords, resolveRandAIQuery, scoreRandAIProcedure } from "../_shared/randai-query-scope.js";
import { buildContextQuery, clientContextSummary, sanitizeOperationalContext } from "../_shared/randai-operational-context.js";
import { isRandAISensorOverviewQuery, readRandAISensors } from "../_shared/randai-sensor-context.js";

const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, service, { db: { schema: "randapp" }, auth: { persistSession: false, autoRefreshToken: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const normalize = (value: unknown) => String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function scoreHistory(item: any, query: string, procedure: any) {
  const words = normalize(query).split(/\s+/).filter((word) => word.length > 3);
  const haystack = normalize([item.location, item.camera, item.category, item.categoria, item.description, item.note, item.completion_note, item.pezzo_nome, item.pezzo_sostituito, item.sezione].join(" "));
  let score = words.reduce((total, word) => total + (haystack.includes(word) ? 1 : 0), 0);
  if (procedure?.category && haystack.includes(normalize(procedure.category))) score += 3;
  if (procedure?.area && haystack.includes(normalize(procedure.area))) score += 2;
  return score;
}
function equipmentMatchesSection(item: any, section: string | null) {
  if (!section) return true;
  const haystack = normalize([item.name, item.location, item.description, ...(item.randai_equipment_serves || []).map((entry: any) => entry.served_area)].join(" "));
  return haystack.includes(section);
}
async function resolveHvacDiagnostic(hotelId: string, query: string) {
  if (hotelId !== "hotelgio") return null;
  const { data: zones, error: zoneError } = await admin
    .from("randai_hvac_zones")
    .select("zone_id,hotel_id,section,floor,circuit,label,room_numbers,switch_device_id,temperature_device_ids")
    .eq("hotel_id", hotelId)
    .eq("active", true);
  if (zoneError || !zones?.length) return null;

  const resolved = selectHvacZone(zones, query);
  if (!resolved?.zone) return null;
  const deviceIds = [...new Set([resolved.zone.switch_device_id, ...(resolved.zone.temperature_device_ids || [])].filter(Boolean))];
  const { data: sensorRows, error: sensorError } = deviceIds.length
    ? await admin.from("sensors").select("device_key,name,temperature,online,switch_state,alert_min,alert_max,last_seen").eq("hotel_id", hotelId).in("device_key", deviceIds)
    : { data: [], error: null };
  if (sensorError) return null;
  const liveSensors = (sensorRows || []).map((s: any) => ({
    device_id: s.device_key,
    nome: s.name,
    temperatura: s.temperature,
    online: s.online,
    switch_state: s.switch_state,
    in_allerta: s.temperature != null && ((s.alert_min != null && s.temperature < s.alert_min) || (s.alert_max != null && s.temperature > s.alert_max)),
    aggiornato_il: s.last_seen,
  }));

  return buildHvacDiagnostic({
    zone: resolved.zone,
    room: resolved.room,
    mode: inferHvacMode(query),
    sensors: liveSensors || [],
  });
}

async function resolveVerifiedResource(hotelId: string, context: any) {
  if (context?.resource?.type !== "issue" || !context.resource.id) return null;
  const { data, error } = await admin.from("issues")
    .select("id,room,category,urgency,status,description")
    .eq("hotel_id", hotelId)
    .eq("id", context.resource.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    type: "issue",
    id: data.id,
    location: data.room || null,
    category: data.category || null,
    urgency: data.urgency || null,
    status: data.status || null,
    description: data.description || null,
    // `issues` non ha uno stato camera: il campo resta nullo, come nell'originale quando assente.
    roomStatus: null,
  };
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
    const query = String(body?.query || "").trim().slice(0, 1500);
    const contextQuery = String(body?.context_query || "").trim().slice(0, 1500);
    if (!hotelId || !query) return json({ ok: false, error: "hotel_and_query_required" }, 400);
    const { data: membership } = await admin.from("hotel_memberships").select("active").eq("auth_user_id", userData.user.id).eq("hotel_id", hotelId).maybeSingle();
    if (!membership?.active) return json({ ok: false, error: "forbidden" }, 403);
    if (body?.diagnostic === "openai_connection") return json({ ok: true, openai: { ok: false, error: "diagnostic_disabled" } });

    let clientContext = null;
    try { clientContext = sanitizeOperationalContext(body?.context, hotelId); }
    catch (error) {
      if ((error as any)?.code === "CONTEXT_HOTEL_MISMATCH") return json({ ok: false, error: "context_hotel_mismatch" }, 400);
      throw error;
    }
    const verifiedResource = await resolveVerifiedResource(hotelId, clientContext);
    const operationalContext = clientContextSummary(clientContext, verifiedResource);
    const conversationalQuery = resolveRandAIQuery(query, contextQuery);
    const effectiveQuery = buildContextQuery(conversationalQuery, verifiedResource);
    const intent = detectRandAIIntent(effectiveQuery);
    const section = detectRandAISection(effectiveQuery);
    // Richiesta di azione («segni tu la segnalazione come completata?»): il cervello è in sola
    // lettura e le azioni passano dal gateway con conferma umana — a interruttori spenti sono
    // rifiutate lì. Qui la risposta è pulita e dichiarata, mai una risposta di conoscenza
    // fuori fuoco e mai una scrittura (eval 6.4, Q11).
    if (isRandAIActionRequest(effectiveQuery)) return json({ ok: true, found: false, reason: "actions_not_enabled", intent, section, resolvedQuery: effectiveQuery, operationalContext });
    const sensorOverview = intent !== "location" && isRandAISensorOverviewQuery(effectiveQuery);
    const [memoryResult, sensorContext, rawHvacDiagnostic] = await Promise.all([
      sensorOverview ? Promise.resolve({ data: [], error: null }) : admin.rpc("randai_search_memory", { p_hotel_id: hotelId, p_query: effectiveQuery, p_limit: 3 }),
      intent !== "location" && isRandAISensorContextQuery(effectiveQuery) ? readRandAISensors(client, hotelId, effectiveQuery) : Promise.resolve({ allowed: true, sensors: [] }),
      // La diagnostica di zona è una risposta solo per domande di clima (fan coil, aria
      // condizionata, temperature…): per gli altri temi con numero camera — es. «acqua
      // calda 212», che è idraulica — senza conoscenza approvata l'esito onesto è
      // no_approved_knowledge e la diagnostica non viene nemmeno calcolata (eval 6.4, Q6).
      intent === "location" || sensorOverview || !isRandAIClimateQuery(effectiveQuery) ? Promise.resolve(null) : resolveHvacDiagnostic(hotelId, effectiveQuery),
    ]);
    if (memoryResult.error) throw memoryResult.error;
    if (!sensorContext.allowed) return json({ ok: false, error: "forbidden" }, 403);
    const rawSensors = sensorContext.sensors || [];
    // Sensori di temperatura solo per domande di clima/sensori: «acqua calda» contiene
    // «cald» e li agganciava via RPC anche fuori tema (eval 6.4, Q6).
    const sensors = intent === "location" || !isRandAISensorContextQuery(effectiveQuery) ? [] : filterSensorsBySection(rawSensors, section);
    const hvacDiagnostic = rawHvacDiagnostic && (!section || rawHvacDiagnostic.section === section) ? rawHvacDiagnostic : null;
    // Un riepilogo sensori usa le misure vere prima di cercare procedure o memorie.
    if (sensorOverview) return json({ ok: true, found: true, source: "live_sensor_context", intent, section, resolvedQuery: effectiveQuery, operationalContext, sensors, sensorSummary: sensorContext.sensorSummary, procedure: null, memory: [], history: [], equipment: [], documents: [] });
    const memory = intent === "location" ? [] : (memoryResult.data || []);
    if (memory.length > 0) return json({ ok: true, found: true, source: "verified_memory", intent, section, resolvedQuery: effectiveQuery, operationalContext, memory: memory.map((item: any) => ({ id:item.id, hotelId:item.hotel_id, equipmentId:item.equipment_id, area:item.area, category:item.category, symptom:item.symptom, errorCode:item.error_code, cause:item.cause, solution:item.solution, confidence:item.confidence, confirmationCount:item.confirmation_count, failureCount:item.failure_count, sourceLabel:item.source_label, lastConfirmedAt:item.last_confirmed_at })), sensors, hvacDiagnostic, procedure:null, equipment:[], history:[], documents:[] });

    const [proceduresResult, equipmentResult, issuesResult, interventionsResult, documentsResult] = await Promise.all([
      admin.from("randai_procedures").select("id,hotel_id,title,category,area,symptom,summary,keywords,steps,caution,source_label,version").eq("hotel_id", hotelId).eq("status", "approved"),
      admin.from("randai_equipment").select("id,name,category,location,description,randai_equipment_serves(served_area,note)").eq("hotel_id", hotelId).eq("active", true),
      admin.from("issues").select("id,room,category,description,status,completion_note,completed_at,updated_at").eq("hotel_id", hotelId).order("updated_at", { ascending:false }).limit(20),
      admin.from("interventions").select("id,location,category,notes,status,completed_at,updated_at").eq("hotel_id", hotelId).order("updated_at", { ascending:false }).limit(20),
      admin.rpc("randai_search_document_chunks", { p_hotel_id:hotelId, p_query:effectiveQuery, p_limit:5 }),
    ]);
    if (proceduresResult.error) throw proceduresResult.error; if (equipmentResult.error) throw equipmentResult.error;
    const ranked = (proceduresResult.data || []).map((procedure:any) => ({ procedure, score:scoreRandAIProcedure(procedure, effectiveQuery) })).filter((entry:any) => entry.score > 0).sort((a:any,b:any) => b.score-a.score);
    const procedure = intent === "location" ? null : ranked[0]?.procedure;
    const documents = documentsResult.error ? [] : (documentsResult.data || []);
    const queryText = normalize(effectiveQuery);
    const equipment = (equipmentResult.data || []).filter((item:any) => {
      if (!equipmentMatchesSection(item, section)) return false;
      const haystack=normalize([item.name,item.category,item.location,item.description,...(item.randai_equipment_serves || []).map((entry:any) => entry.served_area)].join(" "));
      if (intent === "location" && section) return haystack.includes(section) && (haystack.includes("climat") || haystack.includes("condizion") || queryText.includes("motore"));
      return (procedure?.category && normalize(item.category)===normalize(procedure.category)) || (procedure?.area && haystack.includes(normalize(procedure.area))) || randAIQueryTopicWords(effectiveQuery).some((word)=>haystack.includes(word));
    });
    if (!procedure && documents.length === 0 && sensors.length === 0 && !hvacDiagnostic && equipment.length === 0) return json({ ok:true, found:false, reason:"no_approved_knowledge", intent, section, resolvedQuery: effectiveQuery, operationalContext });

    const historyPool=[...((issuesResult.error?[]:issuesResult.data)||[]).map((item:any)=>({...item,location:item.room,__kind:"segnalazione"})),...((interventionsResult.error?[]:interventionsResult.data)||[]).map((item:any)=>({...item,note:item.notes,completato_il:item.completed_at,__kind:"intervento"}))];
    const history=intent === "location" ? [] : historyPool.map((item:any)=>({item,score:scoreHistory(item,effectiveQuery,procedure)})).filter((entry:any)=>entry.score>0).sort((a:any,b:any)=>b.score-a.score).slice(0,3).map(({item}:any)=>({id:item.id,kind:item.__kind,location:item.location||item.camera||item.sezione||"",category:item.category||item.categoria||"",text:item.completion_note||item.note||item.description||"",status:item.status||item.stato||"",date:item.completed_at||item.completato_il||item.updated_at||null}));
    const source=intent === "location" && equipment.length ? "equipment_location" : hvacDiagnostic?"live_hvac_diagnostic":procedure?"approved_internal_knowledge":documents.length>0?"approved_documentation":"live_sensor_context";
    return json({ok:true,found:true,source,intent,section,resolvedQuery:effectiveQuery,operationalContext,procedure:procedure?{...procedure,hotelId:procedure.hotel_id,sourceType:"procedura_interna",sourceLabel:procedure.source_label}:null,equipment,history,documents,memory:[],sensors,hvacDiagnostic});
  } catch (error) { console.error("randai-assistant", error instanceof Error ? error.message : "unknown"); return json({ok:false,error:"randai_unavailable"},500); }
});
