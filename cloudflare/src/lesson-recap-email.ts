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

// Use the canonical landing palette and its actual PNG wordmark, not a new
// logo or a remote font. Inline table layout also works when email clients
// strip stylesheets, and the complete text body survives image blocking.
const recapBrand={paper:"#111A1A",card:"#1B2726",ink:"#F0F5EF",quiet:"#A9BBB4",line:"#35423E",lime:"#C0F67D",sage:"#25362D"};
const font="Heebo,Arial,'Segoe UI',sans-serif";
const portalUrl=SALES_SITE+"/learn";
const brandLogo=SALES_SITE+"/brand/speakcall/logo-en-reverse.png";
const subject="סיכום השיחה שלך בספיקול";
type EmailWord={text:string;meaning_he:string;statusLabel?:string;usage_en?:string;exercise_he?:string};
const wordText=(w:EmailWord)=>w.text+(w.meaning_he?" — "+w.meaning_he:"")+(w.statusLabel?" · "+w.statusLabel:"");
const wordLines=(w:EmailWord)=>[wordText(w),...(w.usage_en?["דוגמה לשימוש: "+w.usage_en]:[]),...(w.exercise_he?["תרגול קצר: "+w.exercise_he]:[])];
function wordRows(rows:EmailWord[]){
  return rows.map(w=>`<tr><td dir="rtl" style="padding:12px 0;border-bottom:1px solid ${recapBrand.line};color:${recapBrand.ink};font-family:${font};font-size:16px;line-height:1.6;overflow-wrap:anywhere;">
    <span dir="ltr" lang="en" style="font-family:Manrope,Arial,sans-serif;font-size:18px;font-weight:700;color:${recapBrand.ink};word-break:break-word;">${escape(w.text)}</span>${w.meaning_he?`<span dir="rtl" lang="he" style="color:${recapBrand.quiet};"> — ${escape(w.meaning_he)}</span>`:""}${w.statusLabel?` <span dir="rtl" lang="he" style="font-size:14px;font-weight:700;color:${recapBrand.lime};">· ${escape(w.statusLabel)}</span>`:""}
    ${w.usage_en?`<p dir="rtl" style="margin:6px 0 0;color:${recapBrand.quiet};font-size:14px;line-height:1.6;">דוגמה לשימוש: <span dir="ltr" lang="en" style="font-family:Manrope,Arial,sans-serif;font-weight:700;color:${recapBrand.ink};word-break:break-word;">${escape(w.usage_en)}</span></p>`:""}
    ${w.exercise_he?`<p dir="rtl" style="margin:4px 0 0;color:${recapBrand.quiet};font-size:14px;line-height:1.6;">תרגול קצר: ${escape(w.exercise_he)}</p>`:""}
  </td></tr>`).join("");
}
function sectionRows(rows:EmailWord[]){
  return `<table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;">${wordRows(rows)}</table>`;
}
export function recapEmailMessage(recap:LessonRecap) {
  // Optional teaching aids originate in the shared evidence-backed recap
  // source, never generated or inferred by the mail renderer itself.
  const aids=(w:{text:string;meaning_he:string;usage_en?:string;exercise_he?:string})=>({
    text:w.text,meaning_he:w.meaning_he,...(w.usage_en?{usage_en:w.usage_en}:{}),...(w.exercise_he?{exercise_he:w.exercise_he}:{})});
  const words:EmailWord[]=recap.words.filter(w=>w.status!=="not_assessed").map(w=>({...aids(w),statusLabel:recapStatusLabels[w.status]}));
  const prep:EmailWord[]=recap.prep.items.map(aids);
  const greeting="שלום, הנה סיכום השיחה שלך בספיקול.";
  const wordsHeading="המילים מהשיחה שלך";
  const emptyWords="הפעם לא נשמרו מילים לחזרה.";
  const prepSource=recap.prep as typeof recap.prep & {theme_he?:string;exercise_he?:string};
  const isPlanned=String(prepSource.kind)==="planned"&&!!(prep.length||prepSource.theme_he||prepSource.exercise_he);
  const hasPrep=prep.length>0||isPlanned;
  const prepHeading=isPlanned?"התוכנית לאימון הבא":"לקראת האימון הבא";
  const prepLabel=isPlanned?"מילות האימון המתוכנן:":recap.prep.kind==="review_fallback"?"כדאי לחזור על:":"מילים שכדאי להכיר:";
  const theme=isPlanned&&prepSource.theme_he?"נושא האימון: "+prepSource.theme_he:"";
  const plannedExercise=isPlanned&&prepSource.exercise_he?"תרגול קצר לפני האימון: "+prepSource.exercise_he:"";
  const planNote=isPlanned?"זהו התכנון שנשמר לאימון הבא; הוא עשוי להשתנות לפי בקשתך והתקדמותך.":"";
  const prepHint="נסו לומר את המילה באנגלית, ואז בדקו את התשובה.";
  const noTargetWords="טרם נקבעו מילות יעד בתכנון הזה.";
  const genericExercise="להכנה קצרה, בחרו חפץ לידכם ותארו אותו באנגלית במשפט אחד.";
  const noPlanExercise="עוד לא נקבע נושא לשיחה הבאה. בחרו חפץ לידכם ותארו אותו באנגלית במשפט אחד.";
  const portalHint="אפשר לראות את הסיכום גם באזור האישי לאחר הזדהות:";
  // Keep the original plain-text copy and all educational evidence labels.
  const lines=[greeting,wordsHeading,...(words.length?words.flatMap(wordLines):[emptyWords]),
    prepHeading,...(hasPrep?[...(theme?[theme]:[]),...(prep.length?[prepLabel,...prep.flatMap(wordLines)]:[noTargetWords]),
      ...(plannedExercise?[plannedExercise]:[]),...(prep.length?[prepHint]:plannedExercise?[]:[genericExercise]),...(planNote?[planNote]:[])]:[noPlanExercise]),portalHint,portalUrl];
  const html=`<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(subject)}</title></head>
<body dir="rtl" bgcolor="${recapBrand.paper}" style="margin:0;padding:0;background-color:${recapBrand.paper};color:${recapBrand.ink};font-family:${font};font-size:16px;line-height:1.6;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="${recapBrand.paper}" style="width:100%;background-color:${recapBrand.paper};"><tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" border="0" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" dir="rtl" bgcolor="${recapBrand.card}" style="width:100%;max-width:600px;background-color:${recapBrand.card};border:1px solid ${recapBrand.line};border-radius:20px;overflow:hidden;">
<tr><td align="right" bgcolor="${recapBrand.paper}" style="padding:24px 24px 16px;background-color:${recapBrand.paper};border-bottom:3px solid ${recapBrand.lime};">
  <img src="${brandLogo}" alt="SpeakCall — ספיקול" width="184" height="44" style="display:block;width:184px;max-width:100%;height:auto;border:0;color:${recapBrand.ink};font-weight:700;font-size:18px;font-family:${font};">
</td></tr>
<tr><td align="right" dir="rtl" style="padding:24px 24px 8px;">
  <h1 style="margin:0;font-family:${font};font-size:25px;font-weight:800;line-height:1.35;color:${recapBrand.ink};">${escape(greeting)}</h1>
</td></tr>
<tr><td align="right" dir="rtl" style="padding:18px 24px 20px;">
  <h2 style="margin:0 0 8px;font-family:${font};font-size:20px;font-weight:800;line-height:1.4;color:${recapBrand.lime};">${escape(wordsHeading)}</h2>
  ${words.length?sectionRows(words):`<p style="margin:8px 0;color:${recapBrand.quiet};font-size:16px;">${escape(emptyWords)}</p>`}
</td></tr>
<tr><td align="right" dir="rtl" style="padding:0 24px 20px;">
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="${recapBrand.sage}" style="width:100%;background-color:${recapBrand.sage};border:1px solid ${recapBrand.line};border-radius:14px;"><tr><td align="right" dir="rtl" style="padding:18px 16px;">
  <h2 style="margin:0 0 6px;font-family:${font};font-size:20px;font-weight:800;line-height:1.4;color:${recapBrand.lime};">${escape(prepHeading)}</h2>
  ${hasPrep?`${theme?`<p style="margin:0 0 6px;color:${recapBrand.ink};font-family:${font};font-size:17px;font-weight:700;">${escape(theme)}</p>`:""}
  ${prep.length?`<p style="margin:0 0 4px;color:${recapBrand.ink};font-family:${font};font-size:16px;">${escape(prepLabel)}</p>
  ${sectionRows(prep)}`:`<p style="margin:6px 0;color:${recapBrand.quiet};font-family:${font};font-size:15px;">${escape(noTargetWords)}</p>`}
  ${plannedExercise?`<p style="margin:14px 0 0;color:${recapBrand.ink};font-family:${font};font-size:15px;font-weight:700;line-height:1.6;">${escape(plannedExercise)}</p>`:""}
  ${prep.length?`<p style="margin:14px 0 0;color:${recapBrand.quiet};font-family:${font};font-size:15px;line-height:1.6;">${escape(prepHint)}</p>`:plannedExercise?"":`<p style="margin:14px 0 0;color:${recapBrand.quiet};font-family:${font};font-size:15px;line-height:1.6;">${escape(genericExercise)}</p>`}
  ${planNote?`<p style="margin:8px 0 0;color:${recapBrand.quiet};font-family:${font};font-size:14px;line-height:1.6;">${escape(planNote)}</p>`:""}`:`<p style="margin:6px 0 0;color:${recapBrand.ink};font-family:${font};font-size:16px;line-height:1.6;">${escape(noPlanExercise)}</p>`}
  </td></tr></table>
</td></tr>
<tr><td align="right" dir="rtl" style="padding:20px 24px 26px;border-top:1px solid ${recapBrand.line};">
  <p style="margin:0 0 14px;color:${recapBrand.ink};font-family:${font};font-size:16px;">${escape(portalHint)}</p>
  <table role="presentation" border="0" cellspacing="0" cellpadding="0"><tr><td bgcolor="${recapBrand.lime}" style="background-color:${recapBrand.lime};border-radius:24px;">
    <a href="${portalUrl}" style="display:inline-block;padding:12px 22px;color:${recapBrand.paper};font-family:${font};font-size:16px;font-weight:800;line-height:1.4;text-decoration:none;">האזור האישי בספיקול</a>
  </td></tr></table>
  <p dir="ltr" style="margin:10px 0 0;text-align:right;overflow-wrap:anywhere;color:${recapBrand.quiet};font-family:Arial,sans-serif;font-size:13px;">${portalUrl}</p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
  return {subject,text:lines.join("\n"),html};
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
