import {servicePolicyReply} from "./service-policy-faq";
import type {Env} from "./env";
import {acquireGeminiBudget} from "./gemini-budget";
import {schoolFaqReply, schoolPlanComparison, type SchoolFaq} from "./school-faq";
import {serviceGuide} from "./service-guide";
import type {ServiceTurn} from "./service-voice-conversation";

const model = "gemini-3.5-flash";
const limit = 180;
const fallback = "אין לי כרגע תשובה מאומתת. אפשר לומר חזרה לתפריט ואז להקיש אחת להשארת הודעה.";
type Turn = {role: "user" | "model"; parts: {text: string}[]};
type Result = {
  candidates?: {finishReason?: string; content?: {parts?: {thought?: boolean; text?: string}[]}}[];
  usageMetadata?: {promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number};
};

function spokenWords(answer:string) {
  return continueService(answer).normalize("NFKD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
}

function safeReply(answer: string, guide: string): boolean {
  const text = answer.normalize("NFKC").replace(/[\u0591-\u05c7\u200b-\u200f]/g,"");
  if (!/[א-ת]/.test(text) || text.length > 340 || /[<>*#@{}]|https?:|www\.|\d[\d .()-]{5,}\d/i.test(text)) return false;
  // A text-only model cannot provide receipts, inspect an account or promise follow-up.
  if (/נרשמ|נקלט|נפתח|נשלח|העברתי|העברנו|פתחתי|רשמתי|עדכנתי|הוספתי|טיפלתי|בוצע|חויב|זוכ[יה]|בוטל|ביטלתי|אושר|(?:נשאר|נותר)ו? ל|יתרתך|יתרת הדקות שלכם|יש ל(?:ך|כם|כן) (?:עוד )?(?:.{1,12} )?(?:דקות|דקה)|(?:נגמר|הסתיים) ל|אחזור אל|נחזור אל|יחזור אל|ייצור קשר|מספר (?:כרטיס|אשראי|טלפון|זהות)|סיסמ|קוד אימות/.test(text)) return false;
  const numbers = new Set(guide.match(/\d+(?:[.,]\d+)*/g));
  const normalized=text.replace(/(הקישו|הקש|שלוחה|מקש|לחצו) [0-5](?![\d.,]*\d)/g,"$1");
  return (normalized.match(/\d+(?:[.,]\d+)*/g) ?? []).every(n => numbers.has(n));
}

// ServiceVoiceSession plays the welcome before listening. Both response
// models may otherwise treat the first utterance as a fresh conversation.
function continueService(answer:string):string {
  const rest = answer.trim()
    .replace(/^(?:(?:שלום(?: רב| שוב)?|היי|הי|בוקר טוב|ערב טוב)(?:[!,.:־–—\s]+|$))+/u,"")
    .replace(/^(?:אני|כאן) נציג (?:ה)?שירות (?:ה)?וו?ירטואלי של ספיקול[.!,:־–—\s]+/u,"")
    .replace(/^(?:איך|כיצד|במה) (?:אפשר|אוכל|ניתן) (?:לעזור|לסייע)(?: ל(?:ך|כם|כן))?(?: היום)?(?:[?!.]+\s*|$)/u,"");
  return rest.trim() || "אני מקשיב. מה השאלה?";
}

/** One service admission only. No tools, caller metadata, persistence or account mutations. */
export class ServiceChat {
  private backupOnly=false;
  private failedAnswer=false;
  private rejection(answer:string,guide:string) {
    if(!answer.trim())return "empty";
    if(!safeReply(answer,guide))return "unverified";
    const words=spokenWords(answer);
    if(!words.includes(" ") || /^(?:אין|לא|כן|איני)(?: (?:אין|לא|כן|איני))*$/.test(words) || /^(?:אין לי|אין לי מושג|לא יודע|לא יודעת|אני לא יודע|אני לא יודעת)$/.test(words))return "fragment";
    const previous=this.history.at(-1);
    if(previous?.role==="model" && spokenWords(previous.parts[0].text)===words)return "duplicate";
  }
  route="none";
  private history: Turn[] = [];
  constructor(private env: Env, private load: () => Promise<SchoolFaq>, private parent: AbortSignal) {}

  async respond(raw: string): Promise<ServiceTurn> {
    this.parent.throwIfAborted();
    this.route="input";
    const exit = raw.normalize("NFKC").replace(/[\u0591-\u05c7]/g,"").replace(/[^\p{L}\p{N}]+/gu," ").trim().toLowerCase();
    if (/^(?:חזרה(?: לתפריט(?: החבילות| השירות)?)?|לתפריט(?: החבילות| השירות)?|סיימתי|זה הכל|תודה רבה שלום|return to menu|goodbye)$/.test(exit))
      return {text:"תודה, חוזרים לתפריט.",returnTo:exit.includes("חבילות") ? "sales" : "service"};
    const key = this.env.GEMINI_API_KEY?.trim();
    if (!raw.trim() || raw.length > 500) return {text:fallback};
    const text = raw.replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,"[מייל]").replace(/\+?(?:\d[ .()-]*){6,}/g,"[מספר]");
    const user: Turn = {role:"user",parts:[{text}]};
    const stop = new AbortController();
    const signal = AbortSignal.any([this.parent,stop.signal,AbortSignal.timeout(5000)]);
    let cost = 0;
    try {
      const faq=await this.load();
      const guide=serviceGuide(faq)+"\nברכת הפתיחה כבר הושמעה. המשך ישירות בלי ברכה, הצגה עצמית או חזרה על שאלת הפתיחה.";
      const remember=(answer:string)=>{
        this.failedAnswer=false;
        answer=continueService(answer);
        this.history=[...this.history.slice(-4),user,{role:"model" as const,parts:[{text:answer}]}];
        return {text:answer};
      };
      if (/(?:שלוחה|מקש|הקשה על|מקישה? על|לוחץ על|לוחצת על) (?:מספר )?(?:אחת|אחד|1)(?: |$)/.test(exit)
          && /בחינם|חינם|ניסיון|נסיון|ללא תשלום/.test(exit) && !/חויב|חיוב|ביטל|לבטל|שילמ|החזר|כרטיס/.test(exit)){
        this.route="lesson_access";
        return remember("במקש אחת בתפריט הראשי מתחילים שיעור. אם נשאר לכם זמן ניסיון, אפשר לתרגל בחינם במסגרת הזמן הזה.");
      }
      const comparison=schoolPlanComparison(text,faq);
      if(comparison){this.route="catalog";return remember(comparison.text);}
      const backup=(reason:string)=>{
        this.parent.throwIfAborted();
        // Reject one bad completion without turning it into a call-long outage.
        // During actual outages use verified answers only. Never ask another
        // model to invent policy or feed its answer into later context.
        if(/^(?:http_|transport$|guard$|unavailable$)/.test(reason))this.backupOnly=true;
        this.route=reason+"_guide";
        const known=servicePolicyReply(text,faq)
          ?? (/^איך (?:מחליפים|בוחרים) מורה$/.test(exit) ? "באזור האישי מקישים אחת לבחירת מורה." : undefined)
          ?? schoolFaqReply(text,faq);
        if(known)return remember(known);
        this.route=reason+"_voicemail";
        if(this.failedAnswer)return {text:"לא הצלחתי לברר את זה. חוזרים לתפריט השירות, שם אפשר להקיש אחת להשארת הודעה.",returnTo:"service" as const};
        this.failedAnswer=true;
        return {text:fallback};
      };
      const previous=this.history.at(-1);
      if(!this.failedAnswer && previous?.role==="model" && /^(?:עוד פעם|שוב|תחזור על זה|אפשר לחזור על זה)(?: בבקשה)?$/.test(exit)){
        this.route="requested_repeat";
        return {text:previous.parts[0].text};
      }
      if(!key)return backup("unavailable");
      if(this.backupOnly)return backup("pinned");
      const body = JSON.stringify({
        systemInstruction:{parts:[{text:guide}]},contents:[...this.history,user],
        generationConfig:{temperature:0.2,maxOutputTokens:limit,thinkingConfig:{thinkingLevel:"MINIMAL"}},
      });
      signal.throwIfAborted();
      const release = await acquireGeminiBudget(this.env,() => cost,() => stop.abort()).catch(()=>null);
      if(!release)return backup("guard");
      try {
        signal.throwIfAborted();
        const estimate = Math.ceil(new TextEncoder().encode(body).byteLength / 3);
        cost = (1.5 * estimate + 9 * limit) / 1e6;
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent",{
          method:"POST",redirect:"manual",signal,headers:{"x-goog-api-key":key,"Content-Type":"application/json"},body,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(()=>{});
          return backup("http_"+response.status);
        }
        const result = await response.json<Result>();
        signal.throwIfAborted();
        const usage = result.usageMetadata;
        cost = (1.5 * (usage?.promptTokenCount ?? estimate) +
          9 * ((usage?.candidatesTokenCount ?? limit) + (usage?.thoughtsTokenCount ?? 0))) / 1e6;
        const candidate = result.candidates?.[0];
        if (candidate?.finishReason !== "STOP") return backup("incomplete");
        const answer = candidate.content?.parts?.filter(p=>!p.thought).map(p=>p.text ?? "").join("").trim();
        const rejected=this.rejection(answer??"",guide);
        if (rejected || !answer) return backup(rejected??"empty");
        this.route="gemini";
        return remember(answer);
      } catch {
        return backup("transport");
      } finally {
        await release();
      }
    } catch {
      this.parent.throwIfAborted();
      return {text:fallback};
    }
  }
}
