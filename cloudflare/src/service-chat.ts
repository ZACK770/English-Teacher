import {servicePolicyReply} from "./service-policy-faq";
import type {Env} from "./env";
import {acquireGeminiBudget} from "./gemini-budget";
import {schoolPlanComparison, type SchoolFaq} from "./school-faq";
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

function safeReply(answer: string, guide: string): boolean {
  const text = answer.normalize("NFKC").replace(/[\u0591-\u05c7\u200b-\u200f]/g,"");
  if (!/[א-ת]/.test(text) || text.length > 340 || /[<>*#@{}]|https?:|www\.|\d[\d .()-]{5,}\d/i.test(text)) return false;
  // A text-only model cannot provide receipts, inspect an account or promise follow-up.
  if (/נרשמ|נקלט|נפתח|נשלח|העברתי|העברנו|פתחתי|רשמתי|עדכנתי|הוספתי|טיפלתי|בוצע|חויב|זוכ[יה]|בוטל|ביטלתי|אושר|נשארו ל|יתרתך|אחזור אל|נחזור אל|יחזור אל|ייצור קשר|מספר (?:כרטיס|אשראי|טלפון|זהות)|סיסמ|קוד אימות/.test(text)) return false;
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
  route="none";
  private history: Turn[] = [];
  constructor(private env: Env, private load: () => Promise<SchoolFaq>, private parent: AbortSignal) {}

  async respond(raw: string): Promise<ServiceTurn> {
    this.parent.throwIfAborted();
    const exit = raw.normalize("NFKC").replace(/[\u0591-\u05c7]/g,"").replace(/[^\p{L}\p{N}]+/gu," ").trim().toLowerCase();
    if (/^(?:חזרה(?: לתפריט(?: החבילות| השירות)?)?|לתפריט(?: החבילות| השירות)?|סיימתי|זה הכל|תודה רבה שלום|return to menu|goodbye)$/.test(exit))
      return {text:"תודה, חוזרים לתפריט.",returnTo:exit.includes("חבילות") ? "sales" : "service"};
    const key = this.env.GEMINI_API_KEY?.trim();
    if (!key || !raw.trim() || raw.length > 500) return {text:fallback};
    const text = raw.replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,"[מייל]").replace(/\+?(?:\d[ .()-]*){6,}/g,"[מספר]");
    const user: Turn = {role:"user",parts:[{text}]};
    const stop = new AbortController();
    const signal = AbortSignal.any([this.parent,stop.signal,AbortSignal.timeout(5000)]);
    let cost = 0;
    try {
      const faq=await this.load();
      const guide=serviceGuide(faq)+"\nברכת הפתיחה כבר הושמעה. המשך ישירות בלי ברכה, הצגה עצמית או חזרה על שאלת הפתיחה.";
      const remember=(answer:string)=>{
        answer=continueService(answer);
        this.history=[...this.history.slice(-4),user,{role:"model" as const,parts:[{text:answer}]}];
        return {text:answer};
      };
      const comparison=schoolPlanComparison(text,faq);
      if(comparison){this.route="catalog";return remember(comparison.text);}
      const backup=async(reason:string)=>{
        this.parent.throwIfAborted();
        this.backupOnly=true;
        this.route=reason+"_guide";
        const known=servicePolicyReply(text,faq);
        if(known)return remember(known);
        if(!this.env.AI)return {text:fallback};
        const deadline=AbortSignal.any([this.parent,AbortSignal.timeout(2600)]);
        try{
          const out=await Promise.race([
            this.env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast",{
              messages:[{role:"system",content:guide},...[...this.history,user].map(t=>({role:t.role==="model"?"assistant":"user",content:t.parts[0].text}))],
              temperature:0.1,max_tokens:140
            },{signal:deadline}),
            new Promise<null>(resolve=>deadline.addEventListener("abort",()=>resolve(null),{once:true}))
          ]) as {response?:string,choices?:{message?:{content?:string}}[]}|null;
          this.parent.throwIfAborted();
          const reply=out?.response??out?.choices?.[0]?.message?.content;
          if(typeof reply==="string"&&safeReply(reply,guide)){
            this.route=reason+"_ai";
            return remember(reply.trim());
          }
        }catch{this.parent.throwIfAborted();}
        this.route=reason+"_voicemail";
        return {text:fallback};
      };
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
        if (!answer || !safeReply(answer,guide)) return backup("invalid");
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
