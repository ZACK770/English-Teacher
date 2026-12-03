import { recapPreparation } from "./next-lesson-prep";
import { loadRecapLexicalEvidence, recapEvidenceTarget, recapLexicalKey } from "./lesson-recap-evidence";
import type { LessonRecap, PrepWord, RecapStatus, RecapWord } from "../../src/lessonRecap";
import { LearningStore, recommendedDomains, vocabularyCatalog, vocabularyDomains, type LearningTarget, type LessonPlan } from "./learning";
import { selectPhoneCurriculum, type CurriculumHistory } from "./phone-curriculum";
import { FREE_DOMAINS, isProVocabularySelection, resolveFreeSelection } from "./pro-access";
import { allowedSchoolTarget } from "./school-scope";
import { SCHOOL_SESSION_FILTER } from "./school-history";

const levels = ["beginner", "intermediate", "fluent"] as const;
type Level = LessonPlan["level"];
const isLevel = (v: unknown): v is Level => typeof v === "string" && (levels as readonly string[]).includes(v);
const isTopic = (v: unknown): v is string => typeof v === "string" && (v === "recommended" || v === "core" || vocabularyDomains.includes(v));
const topicName = (topic: unknown): string | null => isTopic(topic) ? topic === "core" ? "everyday" : topic : null;
const MAX_EVIDENCE_WORDS = 12;
const MAX_ASSIGNED_ONLY = 16;
const MAX_PREP_WORDS = 3;
const canonicalExamples=new Map(vocabularyCatalog.filter(t=>t.usage_example).map(t=>[t.id,t]));

type Source = { call_id: string; started_at: string; learner_turns: number; tutor_turns: number; plan: LessonPlan; transcript_json: string|null };
type CandidateTarget = Pick<LearningTarget,"id"|"text"|"meaning_he"|"domain"|"level"|"usage_example">;
type ScoreRow = { target_id: string; score: number; activity_id: string; body: string | null };
export type PrepContext = { paid: boolean; level?: unknown; topic?: unknown; goal?: string; customMaterial?: boolean; grammar?: boolean };

function safeTarget(value: unknown): CandidateTarget | null {
  if (!value || typeof value !== "object") return null;
  const { id, text, meaning_he, domain, level } = value as Record<string, unknown>;
  if (typeof id !== "string" || !id || id.startsWith("yi.") || id.length > 160 || typeof text !== "string" || !text.trim() || text.length > 180) return null;
  const canonical=canonicalExamples.get(id);
  const usage_example=canonical && canonical.text.trim()===text.trim() && canonical.meaning_he.trim()===(typeof meaning_he==="string"?meaning_he.trim():"") ? canonical.usage_example : undefined;
  return { id, text: text.trim(), meaning_he: typeof meaning_he === "string" ? meaning_he.trim().slice(0, 180) : "",
    domain: typeof domain === "string" ? domain : "", level: typeof level === "string" ? level : "",
    ...(typeof usage_example==="string"&&usage_example.trim()&&usage_example.length<=240?{usage_example:usage_example.trim()}:{}) };
}
function parseTarget(body: string | null) {
  if (!body) return null;
  try { return safeTarget(JSON.parse(body)); } catch { return null; }
}

// Only completed sessions with an English structured learning snapshot and the
// authenticated student on BOTH tables, never a navigation/other learner's plan.
export async function loadLessonRecapSource(db: D1Database, customerId: string, requestedId?: string): Promise<Source | null> {
  const row = await db.prepare(`SELECT sessions.call_id,sessions.started_at,sessions.learner_turns,sessions.tutor_turns,sessions.transcript_json,l.plan_json
    FROM sessions JOIN learning_lessons l ON l.call_id=sessions.call_id AND l.customer_id=sessions.student_id
    WHERE sessions.student_id=? AND ${SCHOOL_SESSION_FILTER}
      AND julianday(sessions.started_at)<=julianday(?) AND julianday(sessions.ended_at)<=julianday(?)
      AND CASE WHEN json_valid(l.plan_json) THEN COALESCE(json_extract(l.plan_json,'$.language'),'en')='en' ELSE 0 END
      ${requestedId === undefined ? "" : "AND sessions.call_id=?"}
    ORDER BY julianday(sessions.started_at) DESC,sessions.id DESC LIMIT 1`)
    .bind(customerId, new Date().toISOString(), new Date().toISOString(), ...(requestedId === undefined ? [] : [requestedId]))
    .first<{call_id:string;started_at:string;learner_turns:number;tutor_turns:number;transcript_json:string|null;plan_json:string}>();
  if (!row) return null;
  try {
    const plan = JSON.parse(row.plan_json) as LessonPlan;
    if (!plan || !Array.isArray(plan.vocabulary) || !Array.isArray(plan.grammar) || !isLevel(plan.level)) return null;
    return { call_id: row.call_id, started_at: row.started_at, learner_turns: Math.max(0, Number(row.learner_turns)||0),
      tutor_turns: Math.max(0, Number(row.tutor_turns)||0), plan, transcript_json:row.transcript_json };
  } catch { return null; }
}

const prepPriority: Record<RecapStatus,number> = { review:0, assisted:1, mentioned:2, learner_used:3, not_assessed:4, independent:5 };
const prepWord = (t: CandidateTarget): PrepWord => ({ id:t.id, text:t.text, meaning_he:t.meaning_he,
  ...(t.usage_example&&allowedSchoolTarget(t)?{usage_en:t.usage_example}:{}),
  exercise_he:t.meaning_he ? "נסו לומר באנגלית: "+t.meaning_he+". אחר כך אמרו משפט קצר משלכם עם המילה." : "קראו את הביטוי בקול ונסו להשתמש בו במשפט קצר משלכם." });
const unseen = (h?: CurriculumHistory) => !(Number(h?.assigned) > 0 || Number(h?.attempts) > 0 || Number(h?.exposures) > 0 || h?.score != null);

async function prepCandidates(db: D1Database, customerId: string, source: Source, words: RecapWord[], targets: ReadonlyMap<string,CandidateTarget>, context: PrepContext): Promise<LessonRecap["prep"]> {
  const plan = source.plan;
  const rawLevel = isLevel(context.level) ? context.level : plan.level;
  const rawTopic = isTopic(context.topic) ? context.topic : topicName(plan.topic) ?? "recommended";
  const effective = resolveFreeSelection(rawTopic, rawLevel, context.paid);
  const topic = topicName(effective.domain) ?? "recommended";
  const level = effective.level as Level;
  const allowed = (t: CandidateTarget) => (context.paid || !isProVocabularySelection(t.domain,t.level)) && allowedSchoolTarget(t);
  const displayed = new Set(targets.keys());
  // Current material/grammar track may supersede the catalog. Do not pretend
  // to predict that lesson or grant Pro vocabulary. Historic assigned words
  // remain a review fallback; no new plan is created or saved by this GET.
  if (!context.customMaterial && !context.grammar && !plan.material_status && !plan.grammar.length) {
    const store = new LearningStore(db);
    const history = await store.phoneHistory(customerId);
    const domains = topic === "recommended" ? (()=>{const d=recommendedDomains(level,context.goal);return [...d.primary,...d.rest];})() : [topic];
    const pool = domains.filter(d=>context.paid || FREE_DOMAINS.includes(d)).flatMap(domain=>vocabularyCatalog.filter(t=>t.domain===domain &&
      (levels as readonly string[]).indexOf(t.level)>=0 && (levels as readonly string[]).indexOf(t.level)<=levels.indexOf(level) && allowed(t) && !displayed.has(t.id) && unseen(history.get(t.id))));
    // Shared phone curriculum ordering (including natural scene clustering) and
    // the existing web selector; this is a fresh eligible subset, not an exact
    // promise of the next assigned list, which can rotate with later practice.
    const selected=plan.phone_curriculum ? selectPhoneCurriculum(pool,history,MAX_PREP_WORDS,level).vocabulary : await store.select(customerId,pool,MAX_PREP_WORDS,level,true);
    const items=selected.map(safeTarget).filter((x):x is CandidateTarget=>!!x).map(prepWord);
    if(items.length) return { kind:"new_candidates",items,topic,level };
  }
  const fallback=[...words].sort((a,b)=>prepPriority[a.status]-prepPriority[b.status]).flatMap(w=>{
    const t=targets.get(w.id); return t && allowed(t) ? [prepWord(t)] : [];
  }).slice(0,MAX_PREP_WORDS);
  return { kind:fallback.length?"review_fallback":"none",items:fallback,topic:null,level:null };
}

export async function buildLessonRecap(db: D1Database, customerId: string, source: Source, context: PrepContext): Promise<LessonRecap> {
  const plan=source.plan;
  const targets=new Map<string,CandidateTarget>();
  for(const value of plan.vocabulary){const t=safeTarget(value);if(t&&!targets.has(t.id))targets.set(t.id,t);}
  const assigned=new Set(targets.keys());
  const [results,exposed,lexical]=await Promise.all([
    db.prepare(`WITH ranked AS (SELECT r.target_id,r.score,r.activity_id,ROW_NUMBER() OVER(PARTITION BY r.target_id ORDER BY b.id DESC) AS rn
      FROM learning_results r JOIN learning_batches b USING(customer_id,call_id,activity_id)
      WHERE r.customer_id=? AND r.call_id=? AND r.kind='vocabulary' AND r.score IN (0,50,100))
      SELECT ranked.target_id,ranked.score,ranked.activity_id,t.body FROM ranked LEFT JOIN learning_targets t
      ON t.customer_id=? AND t.kind='vocabulary' AND t.target_id=ranked.target_id WHERE ranked.rn=1 ORDER BY ranked.target_id`)
      .bind(customerId,source.call_id,customerId).all<ScoreRow>(),
    db.prepare("SELECT target_id FROM learning_exposures WHERE customer_id=? AND call_id=? AND count>0")
      .bind(customerId,source.call_id).all<{target_id:string}>(),
    loadRecapLexicalEvidence(db,customerId,source.call_id,plan,source.transcript_json),
  ]);
  const scores=new Map<string,number>();
  // A session without a recorded learner turn cannot claim a demonstrated
  // skill even if contradictory old model-generated result rows exist.
  if(source.learner_turns>0) for(const r of results.results){
    if(!targets.has(r.target_id)&&r.activity_id==="conversation-evidence"&&r.score===100){
      const t=parseTarget(r.body);if(t&&t.id===r.target_id)targets.set(t.id,t);
    }
    if(targets.has(r.target_id))scores.set(r.target_id,r.score);
  }
  const mentions=new Set(exposed.results.map(r=>r.target_id));
  const observed=new Map<string,{learner:boolean;teacher:boolean}>();
  for(const row of lexical){
    const learner=source.learner_turns>0&&row.learner, teacher=source.tutor_turns>0&&row.teacher;
    if(!learner&&!teacher)continue;
    if(!targets.has(row.id)){const t=safeTarget(recapEvidenceTarget(row.id,plan));if(t&&allowedSchoolTarget(t))targets.set(t.id,t);}
    if(targets.has(row.id))observed.set(row.id,{learner,teacher});
  }
  const evidence={independent:0,assisted:0,review:0,learner_used:0,mentioned:0,not_assessed:0};
  const priority:Record<RecapStatus,number>={independent:5,assisted:5,review:5,learner_used:4,mentioned:2,not_assessed:0};
  const dedup=new Map<string,RecapWord>();
  for(const [id,t] of targets){
    const score=scores.get(id), flags=observed.get(id);
    const learner=score===100||score===50||!!flags?.learner, teacher=mentions.has(id)||!!flags?.teacher;
    const status:RecapStatus=score===100?"independent":score===50?"assisted":score===0?"review":learner?"learner_used":teacher?"mentioned":"not_assessed";
    const word={...prepWord(t),status,assigned:assigned.has(id),observed:{learner,teacher,assessed:score!==undefined}};
    const key=recapLexicalKey(t.text)||id, old=dedup.get(key);
    // Never transfer a score to a different ID/sense. Keep the strongest
    // original evidence, with an assigned target preferred on ties.
    if(!old||priority[status]>priority[old.status]||priority[status]===priority[old.status]&&word.assigned&&!old.assigned)dedup.set(key,word);
  }
  const ranked=[...dedup.values()].filter(w=>w.status!=="not_assessed")
    .sort((a,b)=>priority[b.status]-priority[a.status]||Number(b.assigned)-Number(a.assigned)||Number(b.observed?.learner&&b.observed?.teacher)-Number(a.observed?.learner&&a.observed?.teacher)||Number(!!b.usage_en)-Number(!!a.usage_en)||b.text.split(" ").length-a.text.split(" ").length);
  const teacherOnly=ranked.filter(w=>w.status==="mentioned");
  const learnerOrAssessed=ranked.filter(w=>w.status!=="mentioned");
  // If both kinds really occurred, show a few teacher-provided expressions as
  // well as learner participation rather than crowding all teacher evidence out.
  const reserve=Math.min(3,teacherOnly.length);
  const chosen=new Set([...learnerOrAssessed.slice(0,MAX_EVIDENCE_WORDS-reserve),
    ...teacherOnly.slice(0,MAX_EVIDENCE_WORDS-Math.min(learnerOrAssessed.length,MAX_EVIDENCE_WORDS-reserve))].map(w=>w.id));
  const words=[...dedup.values()].filter(w=>chosen.has(w.id));
  // Preserve a small separate list of planned but unassessed words. These are
  // never labeled as learned, nor used to pad the evidence list.
  const unassessed=[...dedup.values()].filter(w=>w.status==="not_assessed").slice(0,MAX_ASSIGNED_ONLY);
  const visible=new Set([...words,...unassessed].map(w=>w.id));
  const ordered=[...dedup.values()].filter(w=>visible.has(w.id));
  for(const w of ordered)evidence[w.status]++;
  const prep=recapPreparation(source.plan) ?? await prepCandidates(db,customerId,source,ordered,targets,context);
  return {version:1,lesson:{started_at:source.started_at,learner_turns:source.learner_turns,tutor_turns:source.tutor_turns,topic:topicName(plan.topic)}, words:ordered,evidence,prep};
}
