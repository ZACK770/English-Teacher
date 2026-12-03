import { sha256Hex } from "./env";
import type { BusinessStore } from "./business";
import { vocabularyCatalog, vocabularyDomains, type LessonPlan, type LearningTarget } from "./learning";
import { isProVocabularySelection } from "./pro-access";
import { allowedSchoolTarget, restrictedSchoolTopic } from "./school-scope";
import { SCHOOL_SESSION_FILTER } from "./school-history";
import { successUnits } from "./success-scenes";

type Level=LessonPlan["level"];
export type NextLessonPreparation = {
  version:1; selector:string; topic:string; level:Level;
  target_ids:string[]; review_ids:string[];
  /** Explicit coherent preview subset. Legacy snapshots keep their original advertised first three. */
  focus_ids?:string[];
  theme_he:string; exercise_he?:string; course_title?:string;
};
export type AppliedNextPreparation = Pick<NextLessonPreparation,"theme_he"|"exercise_he"|"course_title"> & {source_call_id:string};
export type PreparationOptions = {mode:"plan"|"consume"; course:boolean};
const themes:Record<string,string>={
  "order a drink politely":"הזמנת משקה בנימוס",
  "order or describe a meal":"הזמנת מנה או תיאור ארוחה",
  "describe today's weather":"תיאור מזג האוויר",
  "give or understand simple driving directions":"בקשת הוראות דרך",
  "describe or talk about an animal":"שיחה על בעלי חיים",
  "ask for help at a hotel":"בקשת עזרה בבית מלון",
  "ask about a purchase":"שאלות על קנייה ומחיר",
  "arrange a time to meet":"תיאום פגישה",
  "describe familiar people and home":"תיאור בית ואנשים מוכרים",
  "ask about a home, rental or property viewing":"בירור על דירה, שכירות ונכס",
  "talk about a work task or job interview":"שיחה על משימה בעבודה",
  "ask for information about a flight":"בקשת מידע על טיסה",
  "describe how someone feels and ask for everyday help":"תיאור הרגשה ובקשת עזרה",
  "talk about learning or a school day":"שיחה על לימודים",
  "start and finish a short polite conversation":"שיחת היכרות קצרה",
  "have a short everyday conversation about people, places or a practical choice":"שיחה יומיומית על אנשים, מקומות או בחירה מעשית",
};
const levels:Level[]=["beginner","intermediate","fluent"];
const catalog = new Map(vocabularyCatalog.map(t=>[t.id,t]));
const safeTitle=(v:unknown)=>typeof v==="string"&&v.trim().length>0&&v.length<=160&&!/[\r\n<>]/.test(v)&&!restrictedSchoolTopic(v)?v.trim():undefined;
export async function coursePreparation(b:BusinessStore,customerId:string,botId:string,enabled:boolean) {
  if (!enabled) return null;
  const courses=Object.fromEntries((await b.list("courses")).filter(c=>c.active&&c.bot_id===botId&&Array.isArray(c.lessons)).map(c=>[c.id,c]));
  const item=(await b.list("enrollments")).find(e=>e.customer_id===customerId&&e.status==="active"&&courses[e.course_id]?.lessons[e.lesson_index]);
  if (!item) return null;
  const lesson=courses[item.course_id].lessons[item.lesson_index];
  return {signature:await sha256Hex(JSON.stringify([item.course_id,item.lesson_index,lesson])),title:safeTitle(lesson.title)};
}
export function prepareNextLesson(plan:LessonPlan, selector:string, course:{title?:string}|null):NextLessonPreparation|undefined {
  if ((plan.language??"en")!=="en"||!levels.includes(plan.level)||plan.grammar.length||plan.material_status) return;
  // Course text is administrator-provided free-form, not a structured vocabulary list.
  // Promise only the actual enrolled lesson title when it is safe, never invented words.
  if (course) return course.title ? {version:1,selector,topic:plan.topic,level:plan.level,target_ids:[],review_ids:[],theme_he:course.title,course_title:course.title} : undefined;
  if (!vocabularyDomains.includes(plan.topic)||!plan.vocabulary.length) return;
  const targets=plan.vocabulary.filter(t=>catalog.has(t.id)&&allowedSchoolTarget(t));
  if (!targets.length) return;
  const unit=successUnits(targets,[],!!plan.phone_curriculum)[0];
  const opening=unit?.targetIds.map(id=>targets.find(t=>t.id===id)).filter((t):t is LearningTarget=>!!t)??[];
  // A success unit may carry polite filler or structural pronouns. Do not
  // advertise those as new scene lexicon if they are unrelated to the concrete
  // action. Keep the *entire* planned vocabulary in the real next lesson.
  const goal=unit?.goal??"";
  const unknownScene=goal==="use this assigned expression in one safe, natural everyday exchange";
  const sameScene=unknownScene?opening.slice(0,1):opening.filter(t=>successUnits([t],[],false)[0]?.goal===goal);
  const politeAction=["order a drink politely","order or describe a meal","ask about a purchase","ask for help at a hotel","ask about a home, rental or property viewing"].includes(goal);
  const naturalSupport=politeAction?opening.filter(t=>/^(please|thank you)$/i.test(t.text)&&!sameScene.some(x=>x.id===t.id)):[];
  const everydayFallback=goal==="have a short everyday conversation about people, places or a practical choice";
  const focus=(sameScene.length?[...sameScene,...naturalSupport]:everydayFallback?opening:opening.slice(0,1)).slice(0,3);
  if(!focus.length)focus.push(targets[0]);
  const theme=themes[goal]??"תרגול שימוש בביטוי "+focus[0].text;
  const ordered=[...focus,...opening.filter(t=>!focus.some(x=>x.id===t.id)),...targets.filter(t=>!opening.some(x=>x.id===t.id)&&!focus.some(x=>x.id===t.id))];
  const isProperty=goal==="ask about a home, rental or property viewing";
  const has=(term:string)=>focus.some(t=>t.text.toLowerCase()===term);
  const propertyPractice=isProperty?(has("location")?"דמיינו שאתם מתעניינים בנכס. שאלו באנגלית איפה הוא נמצא.":has("rent")?"דמיינו שאתם מתעניינים בדירה. שאלו באנגלית מה שכר הדירה.":"דמיינו שאתם מתעניינים בנכס. שאלו עליו שאלה שימושית באנגלית.")+" נסו לשלב: "+focus.map(t=>t.text).join(", ")+".":undefined;

  return {version:1,selector,topic:plan.topic,level:plan.level,target_ids:ordered.map(t=>t.id),focus_ids:focus.map(t=>t.id),
    review_ids:(plan.review_vocabulary_ids??[]).filter(id=>targets.some(t=>t.id===id)),theme_he:theme,
    exercise_he:propertyPractice??"נסו להשתמש במילים "+focus.map(t=>t.text).join(", ")+" במשפטים קצרים באנגלית המתאימים לנושא. בשיעור נתרגל אותן בשיחה."};
}

function validPrep(v:unknown):NextLessonPreparation|undefined {
  if (!v||typeof v!=="object") return;
  const p=v as NextLessonPreparation;
  if(p.version!==1||typeof p.selector!=="string"||! /^[0-9a-f]{64}$/.test(p.selector)||!levels.includes(p.level)||!vocabularyDomains.includes(p.topic)||!safeTitle(p.theme_he)||
    !Array.isArray(p.target_ids)||p.target_ids.length>12||new Set(p.target_ids).size!==p.target_ids.length||
    !p.target_ids.every(id=>typeof id==="string"&&catalog.has(id)&&allowedSchoolTarget(catalog.get(id)!))||
    !Array.isArray(p.review_ids)||!p.review_ids.every(id=>p.target_ids.includes(id)))return;
  if(p.focus_ids!==undefined&&(!Array.isArray(p.focus_ids)||!p.focus_ids.length||p.focus_ids.length>3||p.focus_ids.some((id,i)=>p.target_ids[i]!==id)))return;
  if (p.course_title!==undefined) {
    if(!safeTitle(p.course_title)||p.course_title!==p.theme_he||p.target_ids.length)return;
  } else if (!p.target_ids.length) return;
  if(p.exercise_he!==undefined&&(typeof p.exercise_he!=="string"||p.exercise_he.length>300||restrictedSchoolTopic(p.exercise_he)))return;
  return p;
}
/** Source is the latest completed, actual English teacher session, not the latest
 * recommendation; a new completed lesson without a plan invalidates older plans. */
async function latestSource(db:D1Database,customerId:string) {
  return db.prepare(`SELECT sessions.call_id,l.plan_json FROM sessions JOIN learning_lessons l
    ON l.call_id=sessions.call_id AND l.customer_id=sessions.student_id
    WHERE sessions.student_id=? AND sessions.learner_turns>0 AND sessions.tutor_turns>0 AND sessions.ended_at IS NOT NULL
    AND julianday(sessions.ended_at)<=julianday(?) AND ${SCHOOL_SESSION_FILTER}
    AND CASE WHEN json_valid(l.plan_json) THEN COALESCE(json_extract(l.plan_json,'$.language'),'en')='en' ELSE 0 END
    ORDER BY julianday(sessions.started_at) DESC,sessions.id DESC LIMIT 1`).bind(customerId,new Date().toISOString()).first<{call_id:string;plan_json:string}>();
}
/** Immutable, idempotent result persisted on the completed source learning snapshot.
 * No GET/report creates a plan; no transcript, new entitlement or grade is written. */
export async function persistNextPreparation(db:D1Database,customerId:string,callId:string,prep:NextLessonPreparation|undefined):Promise<boolean> {
  if(!validPrep(prep))return false;
  const source=await latestSource(db,customerId);
  if(!source||source.call_id!==callId)return false;
  const changed=await db.prepare(`UPDATE learning_lessons SET plan_json=json_set(plan_json,'$.next_preparation',json(?))
    WHERE customer_id=? AND call_id=? AND json_valid(plan_json) AND json_type(plan_json,'$.next_preparation') IS NULL`)
    .bind(JSON.stringify(prep),customerId,callId).run();
  return Number(changed.meta?.changes)>0;
}
export async function applyNextPreparation(db:D1Database,customerId:string,current:LessonPlan,selector:string,paid:boolean,limit:number):Promise<LessonPlan> {
  const source=await latestSource(db,customerId);
  if(!source)return current;
  let p:NextLessonPreparation|undefined;
  try{p=validPrep(JSON.parse(source.plan_json).next_preparation);}catch{return current;}
  if(!p||p.selector!==selector||p.level!==current.level||current.grammar.length||current.material_status)return current;
  const picked=p.target_ids.map(id=>catalog.get(id)!);
  if(picked.some(t=>!paid&&isProVocabularySelection(t.domain,t.level)))return current;
  const applied:AppliedNextPreparation={source_call_id:source.call_id,theme_he:p.theme_he,...(p.exercise_he?{exercise_he:p.exercise_he}:{}),...(p.course_title?{course_title:p.course_title}:{})};
  // The current selected course context is included in selector. Its exact
  // administrator-provided lesson remains authoritative; do not invent its lexicon.
  if(p.course_title)return {...current,vocabulary:[],review_vocabulary_ids:[],prepared_from:applied};
  const vocabulary=picked.slice(0,limit), review=p.review_ids.filter(id=>vocabulary.some(t=>t.id===id));
  return {...current,topic:p.topic,vocabulary,review_vocabulary_ids:review,prepared_from:applied};
}
export function recapPreparation(plan:LessonPlan) {
  const p=validPrep(plan.next_preparation);if(!p)return;
  return {kind:"planned" as const,topic:p.topic,level:p.level,theme_he:p.theme_he,
    ...(p.exercise_he?{exercise_he:p.exercise_he}:{}),items:(p.focus_ids??p.target_ids.slice(0,3)).map(id=>{const t=catalog.get(id)!;return {id,text:t.text,meaning_he:t.meaning_he,...(t.usage_example?{usage_en:t.usage_example}:{})};})};
}
