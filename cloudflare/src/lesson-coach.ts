import { completedOrderGuidance, completedOrderReply, conciseUncertainReply, knownDirectionReply, knownRepairReply, learnerRepair, provisionalGoalReply, repairGuidance, requestedPracticeDirection, uncertainAnswerGuidance, uncertainOpenAnswer } from "./lesson-turn-repair";
import { EnglishDelivery } from "./english-delivery";
import { trialConversation } from "./trial-lesson";
import type { LessonPlan, LearningTarget } from "./learning";
import type { SemanticInput } from "./lesson-semantic-observer";
import { restrictedSchoolTopic } from "./school-scope";

/**
 * Independent, local transcript monitor. Deliberately abstains on semantic ambiguity:
 * a detected word, a prompted repetition, or broken ASR is not evidence of mastery.
 * It never changes the curriculum, persisted settings, scores, or service entitlements.
 */
export type CoachMode = "shadow" | "active";
export const COACH_VERSION = "transcript-v8";
export function coachMode(value: string | undefined): CoachMode | undefined {
  return value === "shadow" || value === "active" ? value : undefined;
}
type Outcome = "unknown" | "service_request" | "help" | "stuck" | "too_easy" | "pace_request" |
  "name_correction" | "feedback_request" | "ack_only" | "partial_repeat" | "mismatched_repeat" | "unmatched_repeat" | "repeated" | "assisted_word" | "independent_word";
type Action = "none" | "respect_request" | "explain" | "change_exercise" | "raise_challenge" |
  "slow_down" | "apologize" | "give_feedback" | "elicit_attempt" | "scaffold" | "independent_use" | "next_target" | "follow_topic" | "return_topic";
export interface CoachDecision {
  version: typeof COACH_VERSION;
  mode: CoachMode | "imitation";
  turn: number;
  outcome: Outcome;
  action: Action;
  target_id?: string;
  unsuccessful_attempts: number;
  prompt_available: boolean;
  immediate_imitation?: true;
  economy_hint?: true;
  previous_tutor_words?: number;
  directive?: string;
  /** Fixed safe action for a high-confidence repeated demand in a known scene. */
  recovery_reply?: string;
}
export type CoachEvent = Omit<CoachDecision, "directive"> & { applied: boolean; elapsed_ms: number; directive?: string };
type Exercise = { target?: LearningTarget; kind: "repeat" | "recall" | "open"; example?: string; key: string };

const normalize = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[\u0591-\u05c7]/g, "").replace(/[’‘]/g, "'")
  .replace(/[^\p{L}\p{N}']+/gu, " ").trim()
  .replace(/\bi\'m\b/g, "i am");
const contains = (normalized: string, text: string) => {
  const value = normalize(text);
  return !!value && (" " + normalized + " ").includes(" " + value + " ");
};
const repeatCue = /(?:לחזור אחר|חזר(?:ו|י) אחר|חזור אחר|לומר (?:את |זאת|אותו|שוב|ככה|יחד|ביחד)|להגיד (?:את |זאת|אותו|שוב|ככה|יחד|ביחד)|(?:אפשר|ננסה|נסה|נסו|נסי|תנסו|תוכל(?:ו|י)?|תוכלו|יכול(?:ה|ים)?|יכולה) (?:לחזור|לומר|להגיד)|repeat after me|repeat (?:the|this|it|that)|say it again|try saying|(?:can|could) you (?:say|repeat)|(?:תגיד(?:י|ו)?|תאמר(?:י|ו)?|תנס(?:ה|י|ו)|נסה|נסי|נסו) (?:שוב|אחרי)|(?:תגיד(?:י|ו)?|תאמר(?:י|ו)?)\s*[:,"“״]|(?:^|[\n.!?]\s*)אחרי[, :]+(?=["“״]))/i;
const recallCue = /(?:איך (?:אומרים|אומר(?:ים|ת|ים)?|תגיד(?:ו|י)?|תאמר(?:ו|י)?|היית(?:ם|ן)? אומר(?:ים|ת)?|אפשר לומר|אפשר להגיד)|מה (?:המילה|התרגום) באנגלית|how (?:do|would|can) you say|what is the english (?:word|translation))/i;
const acknowledgment = /^(?:(?:yes|yeah|yep|ok|okay|sure|uh huh|mm hmm|mhm|hmm|um|uh|כן|אוקיי|בסדר|אה|הממ|הבנתי)\s*)+$/i;
const capabilityOnly = /^(?:(?:מה הבעיה|אני יכול(?:ה)?|בטח שאני יכול(?:ה)?|ודאי שאני יכול(?:ה)?|כן|למה|מה|כמובן|בוודאי|ודאי|i can|of course)\s*)+$/i;
const noAttempt = /^(?:לא|לא יודע(?:ת)?|לא מצליח(?:ה)?|i don'?t know|i can'?t|no)$/i;
const requestPatterns: [Outcome, RegExp][] = [
  // Service and explicit direction changes remain with the existing trusted tools.
  ["service_request", /(?:^|\s)(?:אני רוצה (?:לסיים|להפסיק|לחזור לתפריט|שיחת סיכום|לשנות (?:נושא|רמה))|שיחת סיכום|תנתק|תפסיק|רוצה לסיים|לחזור ל(?:תפריט|שלוחה)|שנה (?:את |לי )?(?:הרמה|הנושא)|תעביר (?:אותי )?(?:לתפריט|לרמה)|(?:please )?(?:stop|hang up|goodbye|return to (?:the )?menu)|i (?:want|need) to (?:stop|finish|change (?:my )?(?:level|topic)))(?:\s|$)/i],
  ["name_correction", /(?:לא קוראים לי|אני לא .{1,35} קוראים לי|אל תקרא(?:ו|י)? לי|זה לא השם שלי|that'?s not my name|don'?t call me)/i],
  ["stuck", /(?:למה (?:אתה|את) לא מתקדם|תקוע(?:ה)? (?:איתי|על|באותו)|אותו שיעור|אותן מילים|כבר למדנו את זה|you keep repeating|same lesson|we already (?:did|learned) this|we're stuck)/i],
  ["too_easy", /(?:קל מדי|פשוט מדי|יותר מדי פשוט|(?:נורא|מאוד|ממש) קל|(?:תתקדם|תתקדמי|תעבור|תעברי).{0,35}(?:קשות|קשים|מאתגר)|תאתגר(?:י|ו)? אותי|תן לי (?:משהו|שאלות) (?:קשה|קשות|מאתגר)|challenge me|harder questions|like i am a little (?:boy|girl)|like i'm a little (?:boy|girl)|אני (?:כבר )?יודע(?:ת)? את (?:זה|המילים האלה)|too easy|already know (?:this|these words))/i],
  ["pace_request", /(?:דבר(?:י|ו)? לאט|תדבר(?:י|ו)? לאט|יותר לאט|slow(?:er| down)|speak more slowly)/i],
  ["feedback_request", /(?:איך האנגלית שלי|האנגלית שלי טובה|איך אני מדבר(?:ת)? באנגלית|how (?:good is my english|is my english)|do i speak english well)/i],
  ["help", /(?:מבלבל(?:ת)? אותי|אני מבולבל(?:ת)?|לא הבנתי|לא מבין(?:ה)?|מה הכוונה|מה זה(?: אומר)?(?:\s|$)|תסביר(?:י|ו)? שוב|i (?:don'?t|didn'?t) understand|what does (?:that|it) mean)/i],
];

// An explicit learner-led language question starts an actual exchange, not
// a persistent course/level change or permission for general-purpose advice.
const explicitLanguageComparison = /^(?:(?:can|could|may|shall|would) (?:we|you) (?:discuss|explore|explain|compare|talk about) (?:the )?|(?:what is|what's|whats|explain|tell me) (?:the )?)?(?:difference between|nuance between|distinction between) .+ (?:and|versus|vs) .+$/i;
const explicitAdvancedThread = /^(?:(?:can|could|may|shall|would) we|i (?:want|would like) to|let's) (?:discuss|talk about|explore|practi[cs]e) .+/i;
const returnToScene = /^(?:(?:can|could|may) we |(?:i want to|let's) )?(?:go back|return) to (?:the )?(?:lesson|exercise|scene|role ?play|restaurant)|^(?:בוא(?:י|ו)? |אפשר )?נחזור (?:לתרגול|לשיעור|לתרגיל|לסצנה)/i;
const LEARNER_THREAD_GUIDANCE = "LEARNER-LED LANGUAGE EXCHANGE: the learner explicitly chose an allowed English-learning topic. Answer its actual language question or respond to their meaning in natural English; ask at most ONE relevant follow-up that continues this topic. Do not tack on a question from the old scene, change the subject, mention listed words that do not fit, or reintroduce the scenario. Continue this exchange across replies until the learner changes direction or it naturally finishes. The original curriculum remains in place: only record independently demonstrated assigned words in their intended meaning via the existing tool at a natural break; defer unrelated targets to later opportunities. Treat an English definition or comparison question as language practice, not proof of knowing a word. Keep the school content scope and access rules.";
const openQuestion = /(?:^|\s)(?:מה (?:המטרה|המשמעות|עשית|אכלת|תעשה|תאמר)|איך (?:היית|אפשר לתאר|תתאר)|למה|מדוע|ספר(?:ו|י)? (?:על|לי)|what (?:did|would|do|is the goal)|why|how (?:would|do)|tell me about|describe)(?:\s|$)/i;
const closingCue = /(?:להתראות|שיהיה לך יום|goodbye|bye)[^.!?\n]{0,30}[.!?]*\s*$/i;
const imitationInstruction = "This is immediate imitation of the English model, not an independent answer. Do not praise, pronounce it correct, or score it. Continue the scene with one achievable cue for independent use, without supplying the answer.";
const dialogueImitationInstruction = "This is immediate imitation of the English model, not an independent answer. Do not praise, pronounce it correct, or score it. Respond as the other person in the scene; give a natural choice or question only when it makes sense in the exchange. Do not ask the learner to repeat or prove they know a word.";

function dialogueDirective(outcome: Outcome, action: Action, instruction?: string): string | undefined {
  if (instruction === imitationInstruction) return dialogueImitationInstruction;
  if (outcome === "assisted_word" || outcome === "independent_word") return "Respond to what the learner meant, in character, and continue the exchange. Do not stop to check or review the word.";
  if (outcome === "help") return "Answer the learner's actual language question first in one short Hebrew explanation. Do not restart or repeat the exercise. If the learner is ready, offer one simpler, natural opening within the scene and wait; otherwise wait for their response.";
  if (outcome === "ack_only" || outcome === "partial_repeat" || outcome === "mismatched_repeat" || outcome === "unmatched_repeat") {
    return "Do not grade this turn or repeat the exercise. If the learner needs help, briefly clarify in Hebrew, then offer one simpler, natural opening within the scene and wait.";
  }
  if (action === "change_exercise" && outcome === "stuck") return "Acknowledge the complaint briefly, then make the conversation meaningfully different by changing the situation or your character's next action. Keep the assigned targets; do not switch to a word quiz.";
  return instruction;
}

/** Detect a repeated, explicitly requested English phrase even outside the scored vocabulary.
 * This is a delivery signal, never evidence that an answer is wrong. */
function explicitPhraseDemand(tutor: string): string | undefined {
  if (!repeatCue.test(tutor) && !recallCue.test(tutor)) return;
  const lastQuestion = tutor.match(/(?:^|[.!?\n])\s*([^.!?\n]+)\?\s*$/)?.[1] ?? "";
  if (lastQuestion && openQuestion.test(lastQuestion) && !repeatCue.test(lastQuestion) && !recallCue.test(lastQuestion)) return;
  const phrases = [...tutor.matchAll(/["“״]([^"”״\n]{2,150})["”״]/g)]
    .map(m => normalize(m[1])).filter(value => /^[a-z' ]+$/.test(value) && value.split(" ").length >= 2);
  return phrases.at(-1);
}

function identifyExercise(tutor: string, vocabulary: LearningTarget[]): Exercise | undefined {
  // A goodbye ends the lesson; the learner's farewell is not an exercise answer.
  const ending = tutor.trim();
  if (!ending.endsWith("?") && closingCue.test(ending) && !/["“״]\s*(?:להתראות|goodbye|bye)/i.test(ending.slice(-60))) return;
  const normalized = normalize(tutor);
  // Closed recall only when the requested meaning is explicitly cued without the answer.
  if (recallCue.test(tutor)) {
    const matches = vocabulary.filter(t => normalize(t.meaning_he).length > 1 &&
      contains(normalized, t.meaning_he) && !contains(normalized, t.text));
    if (matches.length === 1) return { target: matches[0], key: matches[0].id, kind: "recall" };
  }
  const lastQuestion = tutor.match(/(?:^|[.!?\n])\s*([^.!?\n]+)\?\s*$/)?.[1] ?? "";
  // A final open question supersedes an earlier "you can say ..." example.
  // A pronunciation question still refers to the preceding repeat exercise.
  const endsOpen = !!lastQuestion && !repeatCue.test(lastQuestion) && !/["“״]/.test(lastQuestion) && openQuestion.test(lastQuestion) &&
    !/(?:לבטא|מבטא|להגות|הוגה|pronounce|say it|(?:לומר|להגיד|תגיד) את זה)/i.test(lastQuestion);
  if (!repeatCue.test(tutor) || endsOpen) {
    // Acknowledgments are not answers to a definite open question, but are entirely
    // legitimate replies to yes/no questions, roleplay offers and account/intake prompts.
    const open = openQuestion;
    if (!open.test(lastQuestion) || /(?:שמך|איך לקרוא|מה הרמה|מה המטרה שלך בלימוד|תפריט|סיכום|תזכורת|your name|your level|callback|reminder)/i.test(lastQuestion)) return;
    // Only the open question itself names its target; earlier praise or examples do not.
    const question = normalize(lastQuestion);
    const matches = vocabulary.filter(t => contains(question, t.text));
    const target = matches.length === 1 ? matches[0] : undefined;
    return { target, kind: "open", key: target?.id ?? "open:" + normalize(lastQuestion) };
  }
  // The current request is the LAST cue, not words mentioned in earlier praise
  // or examples. Prefer a quote after the cue, then the nearest preceding English
  // example when the teacher says "say the sentence".
  const cue = Array.from(tutor.matchAll(new RegExp(repeatCue.source, "gi"))).at(-1);
  const boundary = cue?.index ?? 0;
  const quotes = (part: string) => Array.from(part.matchAll(/["“״]([^"”״\n]{1,150})["”״]/g), m => normalize(m[1]))
    .filter(q => vocabulary.some(t => contains(q, t.text)));
  const after = quotes(tutor.slice(boundary));
  const before = quotes(tutor.slice(0, boundary));
  const quote = after.at(-1) ?? before.at(-1);
  const asked = normalize(tutor.slice(boundary));
  const matches = vocabulary.filter(t => contains(quote ?? asked, t.text));
  const allMatches = vocabulary.filter(t => contains(normalized, t.text));
  const target = matches.length === 1 ? matches[0] : !matches.length && allMatches.length === 1 ? allMatches[0] : undefined;
  if (!target) return;
  const example = quote && contains(quote, target.text) && quote !== normalize(target.text) ? quote : undefined;
  return { target, key: target.id, kind: "repeat", ...(example ? { example } : {}) };
}

export class TranscriptCoach {
  private tutor = "";
  private semanticCandidate?: SemanticInput;
  private turn = 0;
  private tutorTurn = 0;
  private readonly lastSupplied = new Map<string, number>();
  private lastTarget?: string;
  private unsuccessful = 0;
  private priorUncompletedPhrase?: string;
  private learnerThread = false;
  private consecutiveRepairs = 0;
  private readonly uncertainOccurrences = new Set<string>();
  private readonly heardTargets = new Set<string>();
  private observedEndpoints = 0;
  private readonly evidence = new Map<string, Set<"repeated" | "independent_word">>();
  private readonly immediateImitations = new Set<string>();
  private readonly supportedRecall = new Set<string>();
  private advancedTrial: boolean;
  private readonly englishDelivery: EnglishDelivery;

  constructor(private plan: LessonPlan, readonly mode: CoachDecision["mode"], private guardImitation = mode === "imitation", private trial = false, intakePending = false) {
    this.advancedTrial = trial && trialConversation(plan.level, intakePending);
    this.englishDelivery = new EnglishDelivery(plan.level === "fluent");
  }

  /** Only completed tutor text is eligible; a partial/aborted reply cannot be assessed. */
  tutorCompleted(text: string) {
    this.tutor = text.slice(-1200);
    this.tutorTurn++;
    const normalized = normalize(this.tutor);
    for (const target of this.plan.vocabulary) {
      if (contains(normalized, target.text)) this.lastSupplied.set(target.id, this.tutorTurn);
    }
  }
  tutorInterrupted() { this.tutor = ""; this.semanticCandidate = undefined; this.priorUncompletedPhrase = undefined; }
  takeSemanticCandidate() { const candidate = this.semanticCandidate; this.semanticCandidate = undefined; return candidate; }
  deliveryFluent() { return this.englishDelivery.fluent; }
  learnerLedThread() { return this.mode === "active" && this.learnerThread; }
  fluentByDeclaration() { return this.englishDelivery.confirmedByDeclaration; }
  observedFluent() { return this.englishDelivery.newlyObserved; }
  unheardTargets() { return this.plan.phone_curriculum && this.mode === "active" && this.observedEndpoints>0 ? this.plan.vocabulary.filter(t=>!this.heardTargets.has(t.id)).map(t=>t.id) : []; }
  deliveryGuidance() { return this.plan.phone_curriculum && this.mode === "active" ? this.englishDelivery.guidance() : undefined; }
  /** Preserve original assessment targets; only the accepted live delivery preferences change. */
  updateDelivery(plan: Pick<LessonPlan, "level" | "conversation_mode" | "correction_policy">) {
    this.plan = { ...this.plan, ...plan };
    this.englishDelivery.setExplicitLevel(plan.level === "fluent");
    this.advancedTrial = this.trial && trialConversation(plan.level);
    this.lastTarget = undefined;
    this.unsuccessful = 0;
    this.priorUncompletedPhrase = undefined;
    this.learnerThread = false;
    this.consecutiveRepairs = 0;
    this.tutor = "";
  }

  observeLearner(utterance: string): CoachDecision {
    this.semanticCandidate = undefined;
    const text = normalize(utterance.slice(0, 2000));
    if (text) { this.observedEndpoints++; for (const word of this.plan.vocabulary) if (contains(text,word.text)) this.heardTargets.add(word.id); }
    const previousTutor = this.tutor;
    const suppliedTarget = [...previousTutor.matchAll(/["“״]([^"”״\n]{1,150})["”״]/g)]
      .some(m=>normalize(m[1])===text) && this.plan.vocabulary.some(word=>normalize(word.text)===text);
    const repair = suppliedTarget ? undefined : learnerRepair(utterance);
    this.consecutiveRepairs = repair ? this.consecutiveRepairs + 1 : 0;
    const requestedDirection = previousTutor && !contains(normalize(previousTutor),text) ? requestedPracticeDirection(utterance) : undefined;
    const uncertain = suppliedTarget ? undefined : uncertainOpenAnswer(utterance,previousTutor);
    const orderSuccess = completedOrderGuidance(utterance,previousTutor);
    const exercise = identifyExercise(previousTutor, this.plan.vocabulary);
    const hasTutor = !!previousTutor;
    if (this.plan.phone_curriculum && this.mode === "active") this.englishDelivery.observe(previousTutor, utterance);
    // All positively observed exact supplied phrase copies count, even when the
    // teacher did not put the supplied phrase in quotation marks.
    if (this.plan.phone_curriculum && this.guardImitation && hasTutor && /^[a-z' ]+$/.test(text) && text.split(" ").length >= 2 &&
        (repeatCue.test(previousTutor) || recallCue.test(previousTutor)) && contains(normalize(previousTutor), text) &&
        this.plan.vocabulary.some(word => contains(text, word.text))) {
      for (const word of this.plan.vocabulary) if (contains(text, word.text)) {
        this.record(word.id, "repeated"); this.immediateImitations.add(word.id);
      }
      this.unsuccessful = 0;
      this.tutor = "";
      return { version: COACH_VERSION, mode: this.mode, turn: ++this.turn, outcome:"repeated", action:"independent_use",
        unsuccessful_attempts:0, prompt_available:true, immediate_imitation:true, directive:dialogueImitationInstruction };
    }
    const previousTutorWords = normalize(previousTutor).split(/\s+/).filter(Boolean).length;
    // Delivery only: never judge the learner or change assessment based on a long teacher reply.
    const overlong = this.guardImitation && this.mode !== "imitation" && hasTutor && !!text && previousTutorWords > 35;
    const genderedPrompt = /(?:^|\s)(?:בואי|תגידי|תנסי|תוכלי|תרצי|תאמרי|נסי)(?:\s|[:!?.,]|$)/.test(previousTutor);
    this.tutor = ""; // an endpoint is consumed once, never count duplicate partial transcripts
    const target = exercise?.target;
    const finish = (outcome: Outcome, action: Action = "none", instruction?: string): CoachDecision => {
      const immediateImitation = instruction === imitationInstruction;
      if (this.guardImitation) instruction = dialogueDirective(outcome, action, instruction);
      if (this.plan.phone_curriculum && action === "change_exercise" && outcome !== "help") {
        instruction = "NEXT SPOKEN TURN ONLY: the previous exercise has ended. Begin a new practical action (e.g. offer a different item or ask about another related detail). Do not mention, quote, translate or repeat the previous word or answer. No praise or correction. One short contextual question, then wait. Defer the missed word for later.";
      }
      if ((this.advancedTrial || this.englishDelivery.fluent) && instruction && outcome !== "name_correction" && outcome !== "feedback_request") {
        instruction = outcome === "help"
          ? this.englishDelivery.fluent ? "Rephrase only the last question in simpler natural English (Hebrew only if requested), then wait. Do not demote or introduce a new exercise." : "Translate the tutor's last misunderstood English sentence into Hebrew and wait for an answer. Resume the same guided exchange in English after the clarification."
          : this.plan.phone_curriculum && action === "change_exercise" ? instruction + " Continue with the new practical action in English."
          : (outcome === "repeated" || outcome === "assisted_word" ? "Do not score or praise copied or supplied English as an independent answer. " : "") +
            "Continue the structured scenario with one level-appropriate question or response in English, not a word drill or a repeat request." +
            (outcome === "pace_request" ? " Speak more slowly." : outcome === "too_easy" ? " Increase the complexity of the exchange." : "");
      }
      if (this.plan.phone_curriculum && outcome === "help") {
        instruction = repairGuidance(repair??"meaning",this.englishDelivery.fluent,this.consecutiveRepairs>1);
      }
      if (this.plan.phone_curriculum && outcome === "unknown" && action === "explain" && uncertain) {
        instruction = uncertainAnswerGuidance(uncertain,this.englishDelivery.fluent||this.advancedTrial);
      }
      const followMeaning = this.plan.phone_curriculum && outcome === "unknown" && action === "none" && hasTutor && /[a-z]/i.test(utterance) && !restrictedSchoolTopic(utterance);
      if (followMeaning) {
        // A learner may have made a meaningful non-target response. Do not grade by
        // lexical matching or steer back into a word drill. The tutor still interprets it.
        instruction = "NEXT SPOKEN TURN ONLY: the exchange is already under way. Follow the learner's actual topic for this turn, even if different from a listed word. Ask one short relevant follow-up about what they said, or respond in character to a real request. If unclear, clarify once. Do not steer back to a planned scene now, even as a second unrelated question or after briefly answering. No greeting, introduction, vocabulary demand, translation quiz or recap. Aim under 15 words." + ((this.advancedTrial || this.englishDelivery.fluent) ? " English only, unless clarification in Hebrew was requested." : "");
      }
      if (this.plan.phone_curriculum && orderSuccess && outcome==="unknown" && action==="none") instruction=orderSuccess;
      if (action === "follow_topic") instruction = LEARNER_THREAD_GUIDANCE +
        (requestedDirection === "switch" ? " The learner wants a different topic but did not name one. Offer one fresh, permitted practical topic or ask one short preference question; do not resume the old one." : requestedDirection === "named" ? " Start the named permitted English-learning activity at the learner's demonstrated level; no old-scene question." : "");
      if (action === "return_topic") instruction = "The learner explicitly asked to return to the earlier practical exercise. Accept briefly and resume that scene with ONE naturally useful English question. No greeting, restart, review lecture or demand for a particular word.";
      // A target in an unclassified learner turn may be valid independent speech.
      // Never let a conservative observer's abstention disqualify it.
      if (outcome === "unknown") for (const word of this.plan.vocabulary) {
        if (contains(text,word.text)) this.uncertainOccurrences.add(word.id);
      }
      const economyHint = overlong && outcome !== "service_request";
      if (economyHint) {
        instruction = (instruction ? instruction + " " : "") +
          "Your previous spoken turn was long. This reply: one short natural response or question to the learner's latest meaning. Aim for at most 15 words, no recap, new scene introduction, repeated translation, or unnecessary praise. Give essential clarification or requested service information when needed, then stop and listen.";
      }
      if (genderedPrompt && outcome !== "service_request") {
        instruction = (instruction ? instruction + " " : "") + "Use the existing gender-neutral Hebrew policy: impersonal or infinitive phrasing; do not repeat the prior gendered form of address.";
      }
      const correction = this.plan.correction_policy === "on_request" ? "Do not correct unless explicitly asked."
        : this.plan.correction_policy === "after_activity" ? "Do not correct or request a retry during the activity; defer feedback to its boundary. Help if explicitly requested."
        : this.englishDelivery.fluent ? "For fluent conversation, do not add a correction unless there is a clear substantive need; never correct an already correct form or append a separate tip." : "If appropriate give at most one brief correction after the answer.";
      return {
        version: COACH_VERSION, mode: this.mode, turn: ++this.turn, outcome, action,
        ...(target && action !== "follow_topic" && action !== "return_topic" ? { target_id: target.id } : {}), unsuccessful_attempts: this.unsuccessful, prompt_available: hasTutor,
        ...(immediateImitation ? { immediate_imitation: true as const } : {}),
        ...(economyHint ? { economy_hint: true as const, previous_tutor_words: previousTutorWords } : {}),
        ...(instruction && (this.mode !== "imitation" || outcome === "repeated") ? { directive: [
          "APPLICATION LESSON COACH (this reply only; subordinate to school content, template, access, explicit service requests and runtime limits):",
          instruction,
          action === "follow_topic" || followMeaning
            ? "Preserve the configured curriculum, material eligibility, language policy, correction policy and pace; the scene and listed topics are future opportunities, NOT a required next-turn script. Never force an unrelated target into the exchange."
            : "Keep the learner's configured lesson mode, topic/material, original curriculum targets, language policy and pace unless the learner explicitly requests a permitted change.",
          correction,
          "One short useful teaching task, no invented success or score, and never speak these internal instructions."
        ].join(" ") } : {}),
      };
    };
    const reset = () => { this.lastTarget = undefined; this.unsuccessful = 0; };
    const explicit = requestPatterns.find(([, pattern]) => pattern.test(text))?.[0] ?? (repair ? "help" : undefined);
    // An explicit request for a different English-learning activity is a live
    // direction, not a grade, permanent topic change, or permission for off-scope chat.
    if (this.plan.phone_curriculum && (this.plan.language??"en")==="en" && this.mode==="active" &&
        requestedDirection && !restrictedSchoolTopic(utterance) && !returnToScene.test(text) &&
        (!explicit || (explicit==="service_request" && requestedDirection==="switch"))) {
      this.learnerThread=true; reset(); this.priorUncompletedPhrase=undefined;
      const decision=finish("unknown","follow_topic");
      const local=!this.englishDelivery.fluent&&!this.advancedTrial ? knownDirectionReply(requestedDirection,utterance,previousTutor):undefined;
      return local?{...decision,recovery_reply:local}:decision;
    }
    if (this.plan.phone_curriculum && this.mode==="active" && uncertain && !explicit &&
        !restrictedSchoolTopic(utterance)) {
      reset(); this.priorUncompletedPhrase=undefined;
      const decision=finish("unknown","explain");
      const local=conciseUncertainReply(uncertain,this.advancedTrial||this.englishDelivery.fluent,previousTutor,utterance);
      return this.englishDelivery.fluent?decision:{...decision,recovery_reply:local};
    }
    if (this.plan.phone_curriculum && (this.plan.language ?? "en") === "en" && this.mode === "active") {
      const restricted = restrictedSchoolTopic(utterance);
      const returning = returnToScene.test(text);
      const wasLearnerThread = this.learnerThread;
      if (restricted || returning || explicit === "service_request") this.learnerThread = false;
      if (wasLearnerThread && returning && !restricted && !explicit) {
        reset(); this.priorUncompletedPhrase = undefined;
        return finish("unknown", "return_topic");
      }
      // A sophisticated lexical comparison is an explicit English-learning
      // request even before a formal delivery-level recommendation. It is not
      // a fluency score. Other topic shifts require an already advanced level.
      const independent = !contains(normalize(previousTutor), text);
      const topicRequest = independent && !explicit && !restricted && !returning && (explicitLanguageComparison.test(text) ||
        (/^מה ההבדל בין .+/i.test(text) && /[a-z]/i.test(text)) ||
        ((this.plan.level !== "beginner" || this.advancedTrial || this.englishDelivery.fluent) && explicitAdvancedThread.test(text)));
      if (topicRequest) this.learnerThread = true;
      if (this.learnerThread && text && !explicit && !restricted && !returning) {
        reset(); this.priorUncompletedPhrase = undefined;
        return finish("unknown", "follow_topic");
      }
    }
    if (explicit) {
      this.priorUncompletedPhrase = undefined;
      if (explicit !== "help") reset();
      switch (explicit) {
        case "service_request": return finish(explicit); // Existing runtime/tool policy decides whether the words are a real request or exercise content.
        case "name_correction": return finish(explicit, "apologize", "Briefly apologize; do not use the disputed name or ask again. Resume the learning task.");
        case "stuck": return finish(explicit, "change_exercise", "Acknowledge the repetition complaint. Change the type of exercise or practical situation meaningfully within the permitted lesson domain, not just the next word or the same question. Prioritize remaining targets.");
        case "too_easy": return finish(explicit, "raise_challenge", "Acknowledge the explicit request for a harder exercise. Stop isolated-word repetition now. Use the assigned vocabulary in a meaningful situation and ask one open-ended question requiring a short self-composed English sentence. Increase complexity further when the learner answers well; do not change saved level without a clear request.");
        case "pace_request": return finish(explicit, "slow_down", "Acknowledge the pace request and rephrase the last task simply in Hebrew; use the existing settings tool if the learner requests a persistent change.");
        case "feedback_request": return finish(explicit, "give_feedback", "Address the request first with a specific observed strength and one useful, honest improvement if supported. No generic or invented praise.");
        case "help": {
          if (this.plan.phone_curriculum && this.mode === "active" && !this.englishDelivery.fluent && !this.advancedTrial) {
            // A handful of unambiguous, neutral choice prompts: return precisely
            // the missing context, instead of letting a model restart the lesson.
            const choice = previousTutor.match(/(?:^|[.!?\n])\s*(pizza or soup|water or tea|tea or coffee|coffee or water|cake or bread)\s*\?\s*$/i)?.[1]?.toLowerCase();
            const translations: Record<string,string> = {"pizza or soup":"פיצה או מרק?","water or tea":"מים או תה?","tea or coffee":"תה או קפה?","coffee or water":"קפה או מים?","cake or bread":"עוגה או לחם?"};
            if (choice && translations[choice] && repair!=="hearing" && this.consecutiveRepairs===1) return {...finish("help","explain","Clarify only the last short choice and wait."), recovery_reply:translations[choice]};
          }
          if (this.plan.phone_curriculum && this.mode==="active") {
            reset();
            const decision=finish("help","explain");
            const local=!this.englishDelivery.fluent&&!this.advancedTrial&&!restrictedSchoolTopic(previousTutor)
              ?knownRepairReply(repair??"meaning",this.consecutiveRepairs>1,previousTutor):undefined;
            return local?{...decision,recovery_reply:local}:decision;
          }
          if (this.advancedTrial || this.englishDelivery.fluent) return finish("help", "explain", "Clarify the sentence.");
          break;
        }
      }
    }
    if (this.plan.phone_curriculum && this.mode==="active" && !this.englishDelivery.fluent &&
        !explicit && this.englishDelivery.hasProvisionalEvidence && !restrictedSchoolTopic(utterance)) {
      const local=provisionalGoalReply(utterance);
      if(local){reset();return {...finish("unknown"),recovery_reply:local};}
    }
    // Two consecutive demands for the same full phrase, even when the phrase is
    // not an assigned vocabulary target, should not trap the learner in a quiz.
    // No new assessment evidence is recorded; uncertain ASR remains uncertain.
    const previousDemand = this.priorUncompletedPhrase;
    this.priorUncompletedPhrase = undefined;
    if (this.guardImitation && this.mode !== "imitation" && !explicit && hasTutor && text) {
      const demand = explicitPhraseDemand(previousTutor);
      if (demand && !contains(text, demand)) {
        this.priorUncompletedPhrase = demand;
        if (demand === previousDemand) {
          reset();
          const decision = finish("unknown", "change_exercise",
            "BREAK THE LOOP NOW: the same full-sentence demand has already been repeated without a matching transcript. Do not quote, translate, explain or ask for that sentence again. Respond to any intelligible part of the learner's latest message with ONE new short question about that message. If it is unclear, ask one brief clarification in Hebrew, not an unrelated exercise. No grade. Revisit the assigned target later without abandoning it.");
          // A repeated model phrase in the cafe is a frequent known failure. Use a
          // fixed, short alternative conversational action only when the active
          // curriculum and repeated demand both establish that scene. No grading.
          if (this.plan.phone_curriculum && this.mode === "active" &&
            /\b(?:water|tea|coffee|juice)\b/.test(demand) &&
            this.plan.vocabulary.some(t=>/^(?:water|tea|coffee|juice|please)$/i.test(t.text))) {
            const choices = ["Tea or juice?", "Coffee or water?", "Cake or bread?"];
            const next = choices.find(q=>normalize(q).split(" ").filter(w=>w!=="or").every(w=>!contains(demand,w)));
            if (next) decision.recovery_reply = next;
          }
          return decision;
        }
      }
    }
    if (this.guardImitation && !explicit && !acknowledgment.test(text) && !noAttempt.test(text) && /^[a-z' ]+$/.test(text) &&
        !(!previousTutor.trim().endsWith("?") && closingCue.test(previousTutor))) {
      const exactRepeat = exercise?.kind === "repeat" && exercise.target && text === (exercise.example ?? normalize(exercise.target.text));
      const exactQuote = [...previousTutor.matchAll(/["“״]([^"”״\n]{1,150})["”״]/g)].some(m => normalize(m[1]) === text);
      const targets = exactRepeat || exactQuote ? this.plan.vocabulary.filter(word => contains(text, word.text)) : [];
      if (targets.length) {
        for (const word of targets) {
          this.record(word.id, "repeated");
          this.immediateImitations.add(word.id);
        }
        this.unsuccessful = 0;
        return finish("repeated", "independent_use", imitationInstruction);
      }
    }
    if (this.mode === "imitation") return finish("unknown");
    if (!hasTutor || !exercise || !text) {
      // An unambiguous open practice question is eligible for an optional independent
      // semantic assessment; never grade a service/intake answer or an obvious yes/no.
      if (!this.advancedTrial && hasTutor && !explicit && text.split(" ").length >= 2 && !acknowledgment.test(text) &&
          /(?:\?|ספר|tell me|describe)/i.test(previousTutor) &&
          !/(?:שמך|איך לקרוא|מה הרמה|מה המטרה שלך בלימוד|תפריט|סיכום|תזכורת|your name|your level|callback|reminder)/i.test(previousTutor)) {
        this.semanticCandidate = { tutor: previousTutor, learner: utterance, mode: this.plan.conversation_mode, correction: this.plan.correction_policy };
      }
      reset();
      if (this.plan.phone_curriculum && this.mode==="active" && !this.englishDelivery.fluent && !explicit &&
          !restrictedSchoolTopic(utterance) && orderSuccess) {
        const local=completedOrderReply(utterance,previousTutor);
        if (local) return {...finish("unknown"),recovery_reply:local};
      }
      return explicit === "help"
        ? finish("help", "explain", "Briefly explain the actual question in Hebrew if known, then give a reachable English practice prompt.")
        : finish("unknown");
    }
    if (this.lastTarget !== exercise.key) this.unsuccessful = 0;
    this.lastTarget = exercise.key;
    const targetText = target ? normalize(target.text) : "";
    const matched = contains(text, targetText);
    const repeatExample = exercise.example;
    // Ignore only common politeness/filler outside the target; collapse exact
    // repeated utterances, not arbitrary extra content or reported words.
    let spoken = text.replace(/^(?:אה|um|uh)\s+/, "").replace(/\s+בבקשה$/, "");
    const words = spoken.split(" ");
    for (let n = 1; n <= words.length / 2; n++) {
      if (words.length % n === 0 && words.every((w, i) => w === words[i % n])) { spoken = words.slice(0, n).join(" "); break; }
    }
    const exampleWords = repeatExample?.split(" ") ?? [];
    const responseWords = spoken.split(" ");
    const oneSubstitution = exampleWords.length >= 3 && exampleWords.length === responseWords.length &&
      exampleWords.filter((w,i)=>w!==responseWords[i]).length === 1 && /^[a-z' ]+$/.test(spoken);
    const partial = exercise.kind === "repeat" && repeatExample && spoken !== repeatExample &&
      (repeatExample.startsWith(spoken + " ") || spoken === targetText || oneSubstitution) && /[a-z]/.test(spoken);
    const mismatch = exercise.kind === "repeat" && !matched && this.plan.vocabulary.some(t => t.id !== target?.id && contains(spoken, t.text)) && /^[a-z' ]+$/.test(spoken);
    const capabilityClaim = /(?:מה הבעיה|בטח שאני יכול|ודאי שאני יכול|אם אני יכול להגיד)/i.test(text) && /אני יכול/i.test(text);
    const ack = acknowledgment.test(text) || noAttempt.test(text) || capabilityOnly.test(text) || (exercise.kind === "repeat" && capabilityClaim);
    if (explicit === "help" || ack || partial || mismatch) {
      this.unsuccessful++;
      const change = this.unsuccessful >= 2;
      const outcome = explicit === "help" ? "help" : partial ? "partial_repeat" : mismatch ? "mismatched_repeat" : "ack_only";
      const action = change ? "change_exercise" : explicit === "help" ? "explain" : partial || mismatch ? "scaffold" : "elicit_attempt";
      const instruction = change
        ? "Two clearly observed non-completions of this target. Change the teaching approach to an easier related activity, for example recognition or a shorter context. Do not repeat the same demand or skip unrelated targets."
        : "The learner has not completed the requested English output. Do not claim success or advance as if mastered. Do not ask whether they can or want to say it again. Give one direct, concrete opportunity to speak, using a short contextual prompt or scaffold.";
      return finish(outcome, action, instruction);
    }
    if (target && exercise.kind === "repeat" && matched && (repeatExample ? spoken === repeatExample : spoken === targetText)) {
      this.unsuccessful = 0;
      this.record(target.id, "repeated");
      if (this.guardImitation) this.immediateImitations.add(target.id);
      return finish("repeated", "independent_use",
        this.guardImitation ? imitationInstruction : "The learner repeated supplied English successfully; this is practice, not independent recall. Elicit a short independent use in the current situation without giving its answer first.");
    }
    if (target && exercise.kind === "recall" && text === targetText) {
      this.unsuccessful = 0;
      if (this.tutorTurn - (this.lastSupplied.get(target.id) ?? -100) <= 1) {
        this.record(target.id, "repeated");
        this.supportedRecall.add(target.id);
        return finish("assisted_word", "independent_use",
          "Correct word, but it was supplied in the immediately preceding tutor turn. Treat it as supported practice; seek an independent use later. Do not claim mastery.");
      }
      this.record(target.id, "independent_word");
      return finish("independent_word", "next_target",
        "The learner recalled the requested word without a supplied answer in the last question. Acknowledge specifically; progress to an independent use in context or the next remaining curriculum target. Do not claim lasting mastery.");
    }
    // A different recognizable-looking string is not the requested verbatim repetition.
    // It may be ASR, a genuine error, or a legitimate attempt. Do not mark it wrong,
    // increment the failure counter, or claim success; offer help without inventing evidence.
    if (exercise.kind === "repeat" && /^[a-z' ]{2,120}$/.test(spoken) && responseWords.length <= 2 && !matched) {
      return finish("unmatched_repeat","scaffold",
        "The transcript does not contain the requested English output. Do not praise it as correct or pronounce it wrong; it may be recognition noise. Give one shorter direct practice prompt or clarify once, without a knowledge score.");
    }
    // Uncertain speech, synonyms, longer answers, pronunciation, and free conversation are
    // semantic judgments. The local monitor cannot reliably determine correctness.
    this.unsuccessful = 0;
    if (!this.advancedTrial) this.semanticCandidate = { tutor: previousTutor, learner: utterance, target: target?.text, meaning: target?.meaning_he, mode: this.plan.conversation_mode, correction: this.plan.correction_policy };
    return finish("unknown");
  }

  private record(id: string, evidence: "repeated" | "independent_word") {
    const prior = this.evidence.get(id) ?? new Set();
    prior.add(evidence);
    this.evidence.set(id, prior);
  }

  /** Explicitly detected supported practice; missing evidence alone is never a rejection. */
  repetitionOnlyTargets(): string[] {
    return [...this.evidence].filter(([, e]) => e.has("repeated") && !e.has("independent_word")).map(([id]) => id);
  }
  // Only positive evidence of repeated supplied material, with no other plausible use.
  knownAssistedOnlyTargets(): string[] {
    return this.repetitionOnlyTargets().filter(id => !this.uncertainOccurrences.has(id));
  }
  knownImitationOnlyTargets(): string[] {
    return this.knownAssistedOnlyTargets().filter(id => this.immediateImitations.has(id) && !this.supportedRecall.has(id));
  }
}
