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

const PHONE_INVITE = "אפשר להמשיך לתרגל גם במנוי. בתפריט הראשי מקישים שלוש.";
const WEB_INVITE = "אפשר להמשיך לתרגל גם במנוי, באתר ספיקול נקודה נט.";
const stopOrDecline = /(?:לא תודה|לא מעוניי?[נן]|לא רוצה|לא עכשיו|אין לי עניין|בלי מנוי|אל תציע|don't want|not interested|no thanks|not now|no subscription)/i;

/** Shared across reconnects, never retried after interruption or a decline. No LLM
 * self-rating is accepted. One independent recall or two exact successful repetitions
 * support a truthful invitation (not a mastery claim). Ambiguity always abstains. */
/** A narrow, unambiguous roleplay choice can demonstrate successful practice,
 * even though the curriculum's mastery coach rightly abstains from scoring it. */
export function successfulTrialChoice(tutor: string, learner: string) {
  const match = tutor.match(/\b([a-z]{2,20}) or ([a-z]{2,20})\s*\?\s*$/i);
  if (!match || /^(?:yes|no|true|false|you|me|he|she|it|they|is|are)$/i.test(match[1]) ||
      /^(?:yes|no|true|false|you|me|he|she|it|they|is|are)$/i.test(match[2])) return false;
  const normalized = learner.trim().toLowerCase().replace(/[.!?,]/g,"").replace(/\s+/g," ");
  return match.slice(1).map(option=>option.toLowerCase()).some(option => [option, option+" please", "i want "+option, "i would like "+option, "i'd like "+option].includes(normalized));
}

export class TrialPlanInvite {
  private spent = false;
  private successes = 0;
  constructor(private readonly phonePaymentAvailable: boolean,
    private readonly claimOnce: () => Promise<boolean>, private readonly available: () => boolean) {}
  observe(text: string) {
    if (!this.spent && stopOrDecline.test(text.normalize("NFKC").replace(/[\u0591-\u05c7]/g,""))) {
      this.spent = true;
      void this.claimOnce().catch(() => false); // also suppress on a fresh segment of this PBX call
    }
  }
  async take(decision: CoachDecision | undefined, choiceSuccess=false): Promise<string | undefined> {
    if (this.spent || !decision || decision.mode !== "active" || !decision.prompt_available || !this.available()) return;
    const supported = decision.outcome === "repeated" || (decision.outcome === "unknown" && choiceSuccess);
    if (supported) this.successes++;
    if (decision.outcome !== "independent_word" && !(supported && this.successes >= 2)) return;
    this.spent = true; // reserve before I/O; fail closed or interruption never retries
    return await this.claimOnce().catch(() => false) && this.available()
      ? this.phonePaymentAvailable ? PHONE_INVITE : WEB_INVITE : undefined;
  }
}

export async function claimTrialInvite(db: D1Database, parentCallId: string) {
  const result = await db.prepare("INSERT OR IGNORE INTO console_settings(id,body) VALUES (?,?)")
    .bind("trial-plan-invite:"+parentCallId.slice(0,160),JSON.stringify({ attempted:true })).run();
  return (result.meta?.changes ?? 0) === 1;
}
