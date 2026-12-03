import { recapStatusLabels, type LessonRecap, type RecapEmailDeliveryStatus, type RecapEmailStatus } from "../../src/lessonRecap";
import { normalizeSalesEmail, isEmailConfirmation, SALES_SENDER, SALES_SITE } from "./ad-entry";
import { sha256Hex } from "./env";

export const RECAP_OFFER = "רוצים לקבל במייל את המילים מהשיחה והכנה לאימון הבא?";
export const RECAP_EMAIL_GUIDANCE = `Optional educational email, not registration, sales or reminders. After at least two meaningful practice exchanges and at a natural pause, offer this ONCE: "${RECAP_OFFER}" and wait. Do not offer during the greeting, repeat it, or prolong a closing call. If the learner says no, continue practice. Also honor a direct request to email the lesson recap. Only on clear consent ask for the complete address. Call prepare_recap_email with that address. If prepared=true, read it back using ONLY "הכתובת היא [address]. הכתובת נכונה?" (digits individually in English, preserving leading zero, at, dot). Wait for a separate explicit yes before calling confirm_recap_email with the identical address; correct any mistake by preparing and reading back again. Only queued=true means the request was recorded for delivery after the call: say "הכתובת אושרה. רשמתי לשלוח את הסיכום אחרי השיחה." Never claim it was sent in this call or say that no confirmation is needed. If unavailable, say it could not be arranged. Never ask for registration or payment.`;
const emailParameter = { type: "string", description: "Full exact email, including every digit and leading zero." };
export const RECAP_EMAIL_TOOLS = [
  { name: "prepare_recap_email", description: "After a learner's clear request for educational recap email, stage complete address for exact spoken readback. Does not save or send.", parameters: { type: "object", properties: { email: emailParameter }, required: ["email"] } },
  { name: "confirm_recap_email", description: "Only after a separate explicit yes to the exact spoken readback. Record request for delivery after call, not proof of completed delivery.", parameters: { type: "object", properties: { email: emailParameter }, required: ["email"] } },
];

function clean(s: string) { return s.normalize("NFKC").replace(/[.!?,;:"“”״]/g," ").replace(/\s+/g," ").trim().toLowerCase(); }
export function isRecapOffer(s: string) { return clean(s) === clean(RECAP_OFFER); }
export function recapRefusal(s:string) { return /(?:אל תשלח|לא (?:רוצה|צריך|לשלוח|במייל)|בלי מייל|\b(?:do not|don['’]t|no email|cancel)\b)/i.test(s) || /^(?:לא(?: תודה)?|no(?: thanks| thank you)?|nope)$/.test(clean(s)); }
export function directRecapEmailRequest(s:string) {
  if (recapRefusal(s)) return false;
  return /(?:שלח(?:י|ו)? לי|אפשר לקבל|אני רוצה לקבל|תשלח(?:י|ו)? לי|אשמח לקבל).*(?:סיכום|מילים|שיעור).*(?:מייל|דוא"ל|דואר אלקטרוני)|(?:שלח(?:י|ו)? לי|אפשר לקבל|תשלח(?:י|ו)? לי).*(?:מייל|דוא"ל).*(?:סיכום|מילים|שיעור)|\b(?:please (?:email|send)|(?:can|could) you (?:email|send)|i (?:want|would like)).*(?:recap|summary|words).*(?:email|mail)\b|\b(?:please email|email me).*(?:recap|summary|words)\b/i.test(s);
}
export function recapOfferConsent(s:string) { return !recapRefusal(s) && (isEmailConfirmation(s) || /^(?:אשמח|כן בבקשה|בשמחה|כן תודה|בטח(?: תודה)?|בוודאי|please do|sure(?: thanks)?|yes please)$/.test(clean(s))); }

const iso=()=>new Date().toISOString();
const kind="lesson_recap_email";
async function key(cid:string,callId:string) { return sha256Hex("lesson-recap-email:"+JSON.stringify([cid,callId])); }
export async function queueRecapEmail(db:D1Database,cid:string,callId:string,email:string) {
  if(!cid||cid.startsWith("anonymous-")||!callId||normalizeSalesEmail(email)!==email)return false;
  const id=await key(cid,callId), at=iso();
  const res=await db.prepare("INSERT OR IGNORE INTO console_records(kind,id,body,created_at,updated_at) VALUES (?,?,?,?,?)")
    .bind(kind,id,JSON.stringify({customer_id:cid,call_id:callId,email,status:"pending",confirmed_at:at}),at,at).run();
  return Number(res.meta.changes??0)===1;
}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
export function recapEmailMessage(recap:LessonRecap) {
  const words=recap.words.filter(w=>w.status!=="not_assessed");
  const lines=["שלום, הנה סיכום השיחה שלך בספיקול.", "המילים מהשיחה שלך",
    ...(words.length?words.map(w=>`${w.text}${w.meaning_he?" — "+w.meaning_he:""} · ${recapStatusLabels[w.status]}`):["הפעם לא נשמרו מילים לחזרה."]),
    ...(recap.prep.items.length?["לקראת האימון הבא",recap.prep.kind==="review_fallback"?"כדאי לחזור על:":"מילים שכדאי להכיר:", ...recap.prep.items.map(w=>`${w.text}${w.meaning_he?" — "+w.meaning_he:""}`), "נסו לומר את המילה באנגלית, ואז בדקו את התשובה."]:[]),
    "אפשר לראות את הסיכום גם באזור האישי לאחר הזדהות:", SALES_SITE+"/learn"];
  return {subject:"סיכום השיחה שלך בספיקול",text:lines.join("\n"),html:`<div dir="rtl" lang="he">${lines.slice(0,-1).map(l=>`<p>${escape(l)}</p>`).join("")}<p><a href="${SALES_SITE}/learn">האזור האישי בספיקול</a></p></div>`};
}
export type RecapDelivery = "none"|"unavailable"|"sent"|"unknown"|"canceled";
// The SendEmail binding does not expose a cancellation signal. Bound the local
// wait, not the provider's work. A timeout can still have accepted the email.
export const RECAP_EMAIL_SEND_TIMEOUT_MS=8000;
export async function readRecapEmailStatus(db:D1Database,cid:string,callId:string):Promise<RecapEmailDeliveryStatus|null> {
  const row=await db.prepare("SELECT body FROM console_records WHERE kind=? AND id=?").bind(kind,await key(cid,callId)).first<{body:string}>();
  if(!row)return null;
  const body=JSON.parse(row.body);
  if(body.customer_id!==cid||body.call_id!==callId||typeof body.confirmed_at!=="string"||
      !["pending","sending","sent","unknown","canceled"].includes(body.status))return null;
  const state:RecapEmailStatus=body.status==="sending" && !(Date.parse(body.attempt_deadline_at)>Date.now())?"unknown":body.status;
  // Read-only sanitized status for the owning learner, including if a Worker
  // was interrupted before it could persist a timed-out terminal result.
  return {status:state,confirmed_at:body.confirmed_at,
    ...(typeof body.attempt_started_at==="string"?{attempt_started_at:body.attempt_started_at}:{}),
    ...(typeof body.attempt_deadline_at==="string"?{attempt_deadline_at:body.attempt_deadline_at}:{}),
    ...(typeof body.resolved_at==="string"?{resolved_at:body.resolved_at}:{})};
}
type ProviderOutcome =
  | {status:"sent";messageId:string}
  | {status:"unknown";reason:"provider_rejected"|"acceptance_unknown"|"timeout"};
export async function flushRecapEmail(db:D1Database,mail:SendEmail|undefined,cid:string,callId:string,load:()=>Promise<LessonRecap|null>,cancel=false):Promise<RecapDelivery> {
  const id=await key(cid,callId);
  const row=await db.prepare("SELECT body FROM console_records WHERE kind=? AND id=?").bind(kind,id).first<{body:string}>();
  if(!row)return "none";
  const body=JSON.parse(row.body);
  if(body.status!=="pending"||body.customer_id!==cid||body.call_id!==callId)return "none";
  // Read the same owned, completed recap as the portal. A temporary read
  // failure is retryable BEFORE the atomic provider claim, never afterwards.
  if(!cancel&&!mail)return "unavailable";
  const recap=cancel?null:await load();
  if(!cancel&&!recap)return "unavailable";
  const email=normalizeSalesEmail(body.email);
  if(!email)return "unavailable";
  const terminal={customer_id:cid,call_id:callId,confirmed_at:body.confirmed_at};
  const update=async(status:string,expected:string,details:Record<string,unknown>={})=>Number((await db.prepare("UPDATE console_records SET body=?,updated_at=? WHERE kind=? AND id=? AND json_extract(body,'$.status')=?")
    .bind(JSON.stringify({...terminal,status,...details}),iso(),kind,id,expected).run()).meta.changes??0)===1;
  if(cancel)return await update("canceled","pending",{resolved_at:iso()})?"canceled":"none";
  const message=recapEmailMessage(recap!);
  const attemptStarted=Date.now();
  const deadline=attemptStarted+RECAP_EMAIL_SEND_TIMEOUT_MS;
  const attempt={attempt_started_at:new Date(attemptStarted).toISOString(),attempt_deadline_at:new Date(deadline).toISOString()};
  // Atomic claim prevents concurrent/repeated sends. Strip recipient from
  // storage upon claim; ambiguous provider failure is never retried blindly.
  if(!await update("sending","pending",attempt))return "none";
  let outcome:ProviderOutcome;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const remaining=deadline-Date.now();
    if(remaining<=0)outcome={status:"unknown",reason:"timeout"};
    else {
      const timeout=new Promise<ProviderOutcome>(resolve=>{timer=setTimeout(()=>resolve({status:"unknown",reason:"timeout"}),remaining);});
      const provider=Promise.resolve().then(()=>mail!.send({from:SALES_SENDER,to:email,...message})).then<ProviderOutcome,ProviderOutcome>(
        result=>typeof result?.messageId==="string" && result.messageId.trim().length>0
          ? {status:"sent",messageId:result.messageId.slice(0,256)}
          : {status:"unknown",reason:"acceptance_unknown"},
        ()=>({status:"unknown",reason:"provider_rejected"}));
      // Observe both subscriptions so a late reject never becomes an unhandled
      // promise; after deadline, do not hold the Worker or rewrite uncertainty.
      outcome=await Promise.race([provider,timeout]);
    }
  } finally { if(timer!==undefined)clearTimeout(timer); }
  await update(outcome.status,"sending",{...attempt,resolved_at:iso(),
    ...(outcome.status==="sent"?{provider_message_id:outcome.messageId}:{reason:outcome.reason})});
  return outcome.status;
}
