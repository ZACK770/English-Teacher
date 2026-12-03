import { sha256Hex } from "./env";
import { vocabularyCatalog, type LearningTarget, type LessonPlan } from "./learning";
import { allowedSchoolTarget, restrictedSchoolTopic } from "./school-scope";

type Turn = {role:string;text:string};
export type LexicalRecapEvidence = {id:string;learner:boolean;teacher:boolean};
const KIND="lesson-recap-evidence";
const MAX_EVIDENCE=48;
const MAX_TURNS=480;
const MAX_TEXT=2400;
// Structural words and classroom chatter do not fill a vocabulary review.
// A real assigned target or multi-word expression remains eligible.
const filler=new Set("i you he she it we they me us him them my your his her our their mine yours ours theirs myself yourself themselves the a an this that these those to in at on with and or of was were is are am be has have had can could would will do does did not there what who where when how why for from if because but yes no ok okay right good great nice very some any many much more most one two three four five six seven eight nine ten please say said repeat lesson english word words teacher student correct answer question practice example try again listen speak call".split(" "));
const tokenPattern=/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu;
const english=(s:string)=>/^[a-z]+(?:'[a-z]+)?$/.test(s);
const normalize=(s:string)=>s.normalize("NFKC").replace(/[’‘]/g,"'").toLowerCase();
export const recapLexicalKey=(s:string)=>(normalize(s).match(tokenPattern)??[]).join(" ");
let catalogById:Map<string,LearningTarget>|undefined;
let catalogByText:Map<string,LearningTarget[]>|undefined;
function catalogIndexes(){
  if(catalogById&&catalogByText)return {byId:catalogById,byText:catalogByText};
  const byId=new Map(vocabularyCatalog.map(t=>[t.id,t]));
  const byText=new Map<string,LearningTarget[]>();
  for(const target of vocabularyCatalog){
    const value=recapLexicalKey(target.text);
    if(!target.meaning_he.trim()||!value||!value.split(" ").every(english)||!allowedSchoolTarget(target))continue;
    const list=byText.get(value)??[];list.push(target);byText.set(value,list);
  }
  catalogById=byId;catalogByText=byText;return {byId,byText};
}

function safeTeachingTurn(raw:string) {
  // Never derive a vocabulary list from a mail-address collection, account
  // discussion, identifying phrase, unsafe topic or an explicit link/number.
  if(!raw||restrictedSchoolTopic(raw)||
    /(?:\b(?:email(?: address)?|e-mail|my name is|your name|spell your|speakcall|speakool)\b|מייל|דוא"ל|דואר אלקטרוני|כתובת (?:המייל|הדואר)|קוראים לי|שמי |ספיקול)/i.test(raw))return "";
  if(/\bat\b.*\bdot\b.*\b(?:com|net|org|il)\b/i.test(raw))return "";
  return raw.replace(/\b[A-Z0-9]+(?:_[A-Z0-9]+)+\b/g," [redacted] ").replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+|(?:\+?\d[\s().-]*){6,}/gi," [redacted] ").slice(0,MAX_TEXT);
}

// Reconstruct adjacent role chunks conservatively. Old Gemini snapshots store
// trimmed fragments; a space rather than an invented word is safest there.
function groupedTurns(input:readonly Turn[]) {
  const out:Turn[]=[];
  for(const chunk of input.slice(0,MAX_TURNS)){
    if(!["learner","tutor"].includes(chunk?.role)||typeof chunk.text!=="string"||!chunk.text.trim())continue;
    const previous=out.at(-1);
    if(previous?.role===chunk.role&&previous.text.length<MAX_TEXT)previous.text=(previous.text+" "+chunk.text).slice(0,MAX_TEXT);
    else out.push({role:chunk.role,text:chunk.text.slice(0,MAX_TEXT)});
  }
  return out;
}

function candidateFor(key:string,assigned:Map<string,LearningTarget>,topic:string) {
  const selected=assigned.get(key);
  if(selected) return selected;
  const list=catalogIndexes().byText.get(key);
  if(!list?.length||key.split(" ").length===1&&filler.has(key))return undefined;
  // Prefer an unambiguous meaning; do not guess which sense was meant merely
  // because a homograph appears in the transcript.
  const topical=list.filter(t=>t.domain===topic);
  const eligible=topical.length?topical:list;
  const meanings=new Set(eligible.map(t=>t.meaning_he.replace(/\s+/g," ").trim()));
  if(meanings.size!==1)return undefined;
  return eligible.find(t=>t.usage_example)||eligible[0];
}

/** Exact lexical participation evidence, never a grade or mastery claim.
 * Only known vocabulary/phrases from this call are returned; no raw dialogue. */
export function collectRecapLexicalEvidence(plan:LessonPlan,input:readonly Turn[]):LexicalRecapEvidence[] {
  if((plan.language??"en")!=="en")return [];
  const assigned=new Map<string,LearningTarget>();
  for(const t of plan.vocabulary){
    const key=recapLexicalKey(t.text);
    if(key&&key.split(" ").every(english)&&allowedSchoolTarget(t))assigned.set(key,t);
  }
  const evidence=new Map<string,LexicalRecapEvidence>();
  for(const turn of groupedTurns(input)){
    const text=safeTeachingTurn(turn.text);
    if(!text)continue;
    const tokens=[...text.normalize("NFKC").replace(/[’‘]/g,"'").matchAll(tokenPattern)];
    const words=tokens.map(m=>m[0].toLowerCase());
    for(let start=0;start<words.length;start++){
      if(!english(words[start]))continue;
      // A possible proper name within a clause should not become a new
      // curriculum item; initial capitalization is ordinary sentence case.
      const raw=tokens[start][0];
      const possibleName=start>0&&/^[A-Z]/.test(raw)&&raw!=="I"&&!/[.!?]\s*$/.test(text.slice(0,tokens[start].index));
      let longest=0;
      for(let n=Math.min(8,words.length-start);n>=1;n--){
        const part=words.slice(start,start+n);
        if(!part.every(english))continue;
        const gap=text.slice((tokens[start].index??0)+tokens[start][0].length,tokens[start+n-1].index);
        if(n>1&&/[.!?;:\n]/.test(gap))continue;
        const key=part.join(" ");
        const target=candidateFor(key,assigned,plan.topic==="core"?"everyday":plan.topic);
        if(!target||possibleName&&!assigned.has(key)||longest&&!assigned.has(key))continue;
        const previous=evidence.get(target.id)??{id:target.id,learner:false,teacher:false};
        previous[turn.role==="learner"?"learner":"teacher"]=true;
        evidence.set(target.id,previous);
        longest=Math.max(longest,n);
      }
      if(longest>1)start+=longest-1;
    }
  }
  return [...evidence.values()].sort((a,b)=>Number(b.learner)-Number(a.learner)).slice(0,MAX_EVIDENCE);
}

export function recapEvidenceTarget(id:string,plan:LessonPlan):LearningTarget|undefined {
  return plan.vocabulary.find(t=>t.id===id)??catalogIndexes().byId.get(id);
}
const key=(cid:string,callId:string)=>sha256Hex("lesson-recap-evidence:"+JSON.stringify([cid,callId]));
export async function saveRecapLexicalEvidence(db:D1Database,cid:string,callId:string,plan:LessonPlan,turns:readonly Turn[]) {
  if(!cid||cid.startsWith("anonymous-")||!callId||(plan.language??"en")!=="en")return;
  const items=collectRecapLexicalEvidence(plan,turns);
  const at=new Date().toISOString();
  // This is a learning observation only; no transcript, name, email address,
  // arbitrary phrase or score is persisted. Scope to the completed own lesson.
  await db.prepare(`INSERT OR IGNORE INTO console_records(kind,id,body,created_at,updated_at)
    SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE student_id=? AND call_id=?)
      AND EXISTS (SELECT 1 FROM learning_lessons WHERE customer_id=? AND call_id=?)`)
    .bind(KIND,await key(cid,callId),JSON.stringify({version:1,customer_id:cid,call_id:callId,items}),at,at,cid,callId,cid,callId).run();
}
export async function loadRecapLexicalEvidence(db:D1Database,cid:string,callId:string,plan:LessonPlan,transcript:string|null) {
  const row=await db.prepare("SELECT body FROM console_records WHERE kind=? AND id=?").bind(KIND,await key(cid,callId)).first<{body:string}>();
  if(row)try{
    const body=JSON.parse(row.body);
    if(body.version===1&&body.customer_id===cid&&body.call_id===callId&&Array.isArray(body.items)){
      return (body.items as LexicalRecapEvidence[]).slice(0,MAX_EVIDENCE).filter(x=>typeof x?.id==="string"&&!!recapEvidenceTarget(x.id,plan)&&typeof x.learner==="boolean"&&typeof x.teacher==="boolean"&&(x.learner||x.teacher));
    }
  }catch{/* old or invalid record: use only owned transcript if saved */}
  if(transcript)try{
    const turns=JSON.parse(transcript);
    if(Array.isArray(turns))return collectRecapLexicalEvidence(plan,turns);
  }catch{/* never invent evidence */}
  return [];
}
