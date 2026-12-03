import type { CoachDecision } from "./lesson-coach";

/** Only genuine English-school phone sessions with a completed learner turn count.
 * A reservation, browser trial, QA call or sales follow-up does not constitute a conversation.
 * Count by original PBX call so navigating back to the teacher does not consume another slot. */
export async function priorTrialConversations(db: D1Database, customerId: string, parentCallId: string) {
  const result = await db.prepare(`SELECT COUNT(DISTINCT CASE WHEN instr(u.call_id,'~')>0
      THEN substr(u.call_id,1,instr(u.call_id,'~')-1) ELSE u.call_id END) AS n
    FROM usage_allocations u
    JOIN sessions s ON s.call_id=u.call_id
    JOIN call_customers c ON c.call_id=u.call_id
    JOIN console_settings v ON v.id='ivr:'||u.call_id
    WHERE u.customer_id=? AND c.channel='phone' AND u.receipt_id IS NULL
      AND u.product IN ('school','school-opening') AND u.billed_seconds>0
      AND s.learner_turns>0 AND s.tutor_turns>0
      AND json_extract(v.body,'$.quick_entry')='school'
      AND json_extract(v.body,'$.primary_teacher_entry')=true
      AND COALESCE(json_extract(v.body,'$.offer_call'),'')=''
      AND COALESCE(json_extract(v.body,'$.qa_phone_trial_caller'),'')=''
      AND (CASE WHEN instr(u.call_id,'~')>0 THEN substr(u.call_id,1,instr(u.call_id,'~')-1) ELSE u.call_id END)<>?`)
    .bind(customerId,parentCallId.slice(0,160)).first<{n:number}>();
  return Number(result?.n ?? 0);
}

export const TRIAL_NO_MODEL_PITCH = "FREE TRIAL SALES GUARD: Never initiate a subscription invitation, offer, sales question, or price in generated lesson speech, including the closing. The application alone may insert one short fixed invitation after observed practice. Do not repeat it, ask for a purchase decision, or bring it up again if ignored or declined. If asked a direct school/payment question, answer only that question accurately and return to practice.";


// The model does not own unsolicited upselling. Keep the approved fixed
// application invitation outside this filter. Do not filter ordinary lesson
// vocabulary ("can I have ...", prices during a shop roleplay), or direct FAQs.
const normalizePitch = (s: string) => s.normalize("NFKC").replace(/[\u0591-\u05c7]/g,"").trim();
export function unsolicitedTrialPitch(spoken: string, learner: string) {
  const text=normalizePitch(spoken);
  const direct=normalizePitch(learner);
  if (/(?:מנוי|מנויים|חביל(?:ה|ות)|subscription|membership|(?:ספיקול|speakcall).{0,20}(?:buy|pay|מחיר|עולה|תשלום))/i.test(direct) &&
      /(?:כמה|מה |איך|איפה|איכן|רוצה|אפשר|how|what|where|want|can i|price|cost)/i.test(direct)) return false;
  return /(?:מנוי|מנויים|subscription|membership)/i.test(text) &&
    /(?:להמשיך|להצטרף|לרכוש|להירשם|לקנות|לרצות|(?:רוצה|רוצים|תרצה|תרצי) |אפשר|כדאי|מומלץ|join|subscribe|sign up|continue|buy|purchase)/i.test(text)
    || /(?:בתפריט הראשי.{0,30}(?:הקיש|מקיש|שלוש|3)|(?:ספיקול|speakool).{0,30}(?:נקודה נט|\.net))/i.test(text);
}

const PHONE_INVITE = "אפשר להמשיך לתרגל בדיוק ככה במנוי. בתפריט הראשי מקישים שלוש.";
const WEB_INVITE = "אפשר להמשיך לתרגל בדיוק ככה במנוי, באתר ספיקול נקודה נט.";
const stopOrDecline = /(?:לא תודה|לא מעוניי?[נן]|לא רוצה|לא עכשיו|אין לי עניין|בלי מנוי|אל תציע|don't want|not interested|no thanks|not now|no subscription)/i;

/** Shared across reconnects, never retried after interruption or a decline. No LLM
 * self-rating is accepted. One independent recall or two exact successful repetitions
 * support a truthful invitation (not a mastery claim). Ambiguity always abstains. */
/** A narrow, unambiguous roleplay choice can demonstrate successful practice,
 * even though the curriculum's mastery coach rightly abstains from scoring it. */
export function successfulTrialChoice(tutor: string, learner: string) {
  if (/(?:repeat|(?:can|would|could) you (?:say|pronounce)|how (?:do|would|can) you say|translate|what (?:does .* mean|is the english)|איך אומרים|תרגם|תחזור|תאמר|לומר|להגיד)/i.test(tutor.split(/[.!?]\s+/).at(-1) ?? tutor)) return false;
  const match = tutor.match(/\b([a-z]{2,20}) or ([a-z]{2,20})\s*\?\s*$/i);
  if (!match || /^(?:yes|no|true|false|you|me|he|she|it|they|is|are)$/i.test(match[1]) ||
      /^(?:yes|no|true|false|you|me|he|she|it|they|is|are)$/i.test(match[2])) return false;
  const normalized = learner.trim().toLowerCase().replace(/[.!?,]/g,"").replace(/\s+/g," ");
  return match.slice(1).map(option=>option.toLowerCase()).some(option => [option, option+" please", "i want "+option, "i would like "+option, "i'd like "+option].includes(normalized));
}

/** Conservative evidence of actual English conversation, not a test of mastery.
 * Use only recognizable English questions and demonstrably aligned responses.
 * The existing coach remains the authority for mastery. A supplied echo,
 * translation question or generic yes is not independent communication. */
export function trialExchangeKey(tutor: string) {
  return (tutor.trim().match(/(?:^|[.!?\n])\s*([^.!?\n]{2,150})\?\s*$/)?.[1] ?? "")
    .normalize("NFKC").toLowerCase().replace(/[^a-zא-ת ]/g," ").replace(/\s+/g," ").trim();
}
// A limited set of familiar everyday items and places makes local matching
// high-confidence. We do not infer fluency from token count or generic English.
const food = "pizza|soup|salad|bread|sandwich|pasta|rice|apple|orange|banana|fruit|egg|eggs|fish|chicken|cheese|food";
const fruit = "apple|orange|banana";
const drink = "water|coffee|tea|milk|juice|orange juice|apple juice";
const place = "home|work|school|office|park|store|shop|restaurant|market|library|station|hotel";
const time = "today|tomorrow|morning|afternoon|evening|night";
const simple = "(?:"+food+"|"+drink+"|"+place+"|"+time+"|red|blue|green|yellow|white|black)";
const oneOption = (answer:string, pattern:string, action="(?:eat|drink)") => new RegExp("^(?:(?:yes|no) )?(?:(?:i|we) (?:would like|like|want|prefer|love|need) (?:to "+action+" )?|(?:can|could|may) i (?:have|get|order) |(?:a|an|some) )?(?:a |an |some |a (?:glass|cup) of )?(?:"+pattern+")(?: please)?$").test(answer);

function alignedPlaceExchange(q: string, answer: string) {
  // A shared place noun does not establish success if the learner answered
  // a different question. Recognize only a bounded predicate/tense pair.
  const timePattern = "now|right now|today|tomorrow|yesterday|on weekends";
  const question = q.match(new RegExp("^where (?:(do|did|will|would) you (live|work|study|go|stay)|(are|were) you)(?: ("+timePattern+"))?$"));
  if (!question) return false;
  const [,aux,verb,be,when] = question;
  const past = {live:"lived",work:"worked",study:"studied",go:"went",stay:"stayed"} as const;
  const predicate = be ? (be === "are" ? "(?:i am|we are)" : "(?:i was|we were)") :
    "(?:i|we) "+(aux === "did" ? past[verb as keyof typeof past] : aux === "do" ? verb : aux+" "+verb);
  const location = "(?:(?:"+(verb === "go" ? "to" : "at|in|near")+") (?:the )?(?:"+place+")|home)";
  const response = answer.match(new RegExp("^"+predicate+" "+location+"(?: ("+timePattern+"))?$"));
  if (!response) return false;
  const normalizeWhen = (value?: string) => value === "right now" ? "now" : value;
  return !when || !response[1] || normalizeWhen(when) === normalizeWhen(response[1]);
}

export function meaningfulTrialExchange(tutor: string, learner: string) {
  const t = tutor.trim(), l = normalizePitch(learner).toLowerCase().replace(/[’‘]/g,"'");
  if (!t || !l || /[\u0590-\u05ff]/.test(l) || !/^[a-z' ,.?!;:\-]+$/.test(l) ||
      /(?:subscription|membership|speakcall|speakool|payment|i (?:don'?t know|can'?t|don'?t understand)|what (?:does|do you) mean|how (?:do i|to) say)/i.test(l)) return false;
  const q = (t.match(/(?:^|[.!?\n])\s*([^.!?\n]{4,150})\?\s*$/)?.[1] ?? "").toLowerCase().replace(/[’‘]/g,"'");
  if (!q || /(?:repeat|(?:can|would|could) you (?:say|pronounce)|how (?:do|would|can) you say|translate|what (?:does .* mean|is the english)|pronounce|your (?:name|age|level|phone|address|email)|subscription|membership|ספיקול|מנוי|איך אומרים|תרגם|תחזור|תאמר|לומר|להגיד)/i.test(q)) return false;
  const answer = l.replace(/[^a-z' ]/g," ").replace(/\s+/g," ").trim()
    .replace(/\b(i|we)'d\b/g,"$1 would");
  if (!answer || answer.length>100 || /^(?:no thanks|yes please|yes|no|hello|thank you|goodbye|i love you)$/.test(answer)) return false;

  // A natural choice with reused auxiliaries/prepositions ("at work or
  // at home", "water or would you like coffee?") is still communication,
  // even when the curriculum observer correctly declines to score it.
  const choice = q.match(new RegExp("\\b("+simple+")\\b.{0,25}\\bor\\b.{0,35}\\b("+simple+")\\b[. ]*$"));
  if (choice && choice[1]!==choice[2] && (oneOption(answer,choice[1]) || oneOption(answer,choice[2]))) return true;
  const copied = (" "+t.toLowerCase().replace(/[^a-z' ]/g," ").replace(/\s+/g," ")+" ").includes(" "+answer+" ");
  // A free request for a familiar item, not a copied example or generic
  // confirmation. The object follows the actual food/drink question.
  const beverage = /(?:what (?:do|would) you (?:like|want) to drink|what (?:can|could|may) i (?:get|offer|bring)(?: for)? you to drink|would you like .*?(?:water|coffee|tea|milk|juice))/.test(q);
  const meal = /(?:what (?:do|would) you (?:like|want) to eat|what (?:can|could|may) i (?:get|offer|bring)(?: for)? you to eat|would you like .*?(?:pizza|soup|salad|bread|sandwich))/.test(q);
  if (!copied && beverage && oneOption(answer,drink,"drink")) return true;
  if (!copied && meal && oneOption(answer,food,"eat")) return true;
  const favorite = q.match(/^what is your favou?rite (food|fruit|drink)$/)?.[1];
  if (!copied && favorite) {
    const options = favorite === "drink" ? drink : favorite === "fruit" ? fruit : food;
    if (new RegExp("^(?:my favou?rite "+favorite+" is|i (?:like|love|prefer)) (?:"+options+")$").test(answer)) return true;
  }
  if (!copied && alignedPlaceExchange(q,answer)) return true;
  return false;
}

export type TrialInvitePlan = { monthlyPrice?: number };
type TrialInviteEvidence = { choice?: boolean; exchange?: boolean; key?: string };

/** Public terms are optional; never infer a discount from a marketing phrase. */
export function trialInvitePhrase(phone: boolean, plan?: TrialInvitePlan, genuineConversation=false) {
  const start = genuineConversation ? "הנה, כבר השתמשת באנגלית בשיחה. " : "";
  const price = plan?.monthlyPrice;
  if (phone && typeof price === "number" && Number.isFinite(price) && price > 0)
    return start + "אפשר להמשיך במנוי סטארט, "+price+" שקלים לחודש מתחדש, וניתן לבטל. בתפריט הראשי מקישים שלוש.";
  return start + (phone ? PHONE_INVITE : WEB_INVITE);
}

export class TrialPlanInvite {
  private spent = false;
  private successes = 0;
  private conversation = new Set<string>();
  constructor(private readonly phonePaymentAvailable: boolean,
    private readonly claimOnce: (reason?: "eligible"|"declined") => Promise<boolean>, private readonly available: () => boolean,
    private readonly verify?: () => Promise<TrialInvitePlan | undefined>) {}
  observe(text: string) {
    if (!this.spent && stopOrDecline.test(text.normalize("NFKC").replace(/[\u0591-\u05c7]/g,""))) {
      this.spent = true;
      void this.claimOnce("declined").catch(() => false); // also suppress on a fresh segment of this PBX call
    }
  }
  async take(decision: CoachDecision | undefined, evidence: boolean | TrialInviteEvidence=false): Promise<string | undefined> {
    if (this.spent || !decision || decision.mode !== "active" || !decision.prompt_available || !this.available()) return;
    const e = typeof evidence === "boolean" ? {choice:evidence} : evidence;
    // Unknown is a curriculum abstention, not a failure. Independently
    // authored conversational practice is distinct from scored knowledge.
    const conversational = decision.outcome === "unknown" && (e.choice || e.exchange);
    if (conversational && e.key) this.conversation.add(e.key);
    const supported = decision.outcome === "repeated" || (decision.outcome === "unknown" && e.choice);
    if (supported) this.successes++;
    // A clear authored response after an established exchange is sufficient,
    // just as the existing independent recall is. Never sell on the opening
    // answer; two distinct local successes can still establish the opportunity.
    const establishedAuthored = decision.turn >= 3 && decision.outcome === "unknown" && (e.exchange === true || e.choice === true);
    if (decision.outcome !== "independent_word" && !establishedAuthored && this.conversation.size < 2 &&
        !(supported && this.successes >= 2 && (!e.key || !conversational || this.conversation.size >= 2))) return;
    this.spent = true; // reserve before I/O; fail closed or interruption never retries
    const plan = this.verify ? await this.verify().catch(() => undefined) : {};
    if (!plan || !this.available()) return;
    return await this.claimOnce("eligible").catch(() => false) && this.available()
      ? trialInvitePhrase(this.phonePaymentAvailable, plan, this.conversation.size >= 2 || establishedAuthored) : undefined;
  }
}

export async function claimTrialInvite(db: D1Database, parentCallId: string, reason: "eligible"|"declined"="eligible") {
  const result = await db.prepare("INSERT OR IGNORE INTO console_settings(id,body) VALUES (?,?)")
    .bind("trial-plan-invite:"+parentCallId.slice(0,160),JSON.stringify({ attempted:true, reason })).run();
  return (result.meta?.changes ?? 0) === 1;
}
