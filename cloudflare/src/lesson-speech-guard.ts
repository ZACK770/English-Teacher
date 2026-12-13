/** Only unambiguous standalone service requests. An exercise word such as
 * "stop", "goodbye" or a request for its translation is not a hangup command. */
export function explicitLearnerStop(text: string): boolean {
  const value = text.normalize("NFKC").trim().replace(/[.!?…]+\s*$/u, "").trim();
  return /^(?:(?:בבקשה )?(?:(?:אני )?רוצה (?:לסיים|להפסיק)(?: את (?:השיחה|השיעור))?|אמרתי (?:שאני רוצה )?(?:לסיים|להפסיק)|בוא(?:י|ו)? נסיים(?: כאן)?|תנתק(?:י|ו)?(?: אותי)?|(?:סיים|סיימי|סיימו) את השיחה)|(?:please )?(?:i (?:want|need|would like) to (?:stop|finish|end (?:the|this) (?:call|lesson))|i said (?:to )?(?:stop|finish)|i said i (?:want|wanted) to (?:stop|finish)|hang up(?: the call)?|stop (?:the|this) (?:call|lesson)|end (?:the|this) (?:call|lesson)))(?: בבקשה| please| now)?$/iu.test(value);
}

/** Tool protocol is never part of the learner-facing speech. A leak starts a
 * structured payload, so discard the rest of this model message, not just the
 * label: its values can include punctuation and arrive across SSE boundaries. */
export function lessonSpeechPrefix(text: string): { text: string; leaked: boolean } {
  const marker = /(?:["'`*{]\s*)?\b(?:summary_he|success_he|next_step_he|record_lesson_summary|report_learning_batch|record_learning_observation|end_session)\b|(?:["'`*]\s*)?\bpoints\s*["'`*]?\s*:\s*\d/iu.exec(text);
  if (!marker) return { text, leaked: false };
  return { text: text.slice(0, marker.index).replace(/[\s{`*]+$/u, ""), leaked: true };
}

/** Suppress high-confidence personal numeric-score announcements, not English
 * lessons about numbers, sports, or other ordinary uses of the word points. */
export function stripSpokenLessonScore(text: string): string {
  return text
    .replace(/(?:^|\s)(?:ו)?הנקודות שצברת היום (?:הן|זה)\s+\d{1,3}[.!?…]?/giu, "")
    .replace(/(?:^|\s)\d{1,3}\s+נקודות\s+על\s+(?:המאמץ|ההתמדה|ההשתתפות|ההשקעה|התרגול|הביצוע)[^.!?…\n]*[.!?…]?/giu, "")
    .replace(/(?:^|\s)(?:you (?:earned|scored|got)\s+\d{1,3}\s+points(?:\s+today|\s+for (?:your )?(?:effort|practice|participation))|your (?:lesson|practice) score (?:is|was)\s+\d{1,3}(?:\s+points)?)(?:\s+today)?[.!?…]?/giu, "");
}

export const confusedLearner = (text: string) => /(?:מבלבל(?:ת)? אותי|אני מבולבל(?:ת)?|לא הבנתי|לא מבינ(?:ה|ים)|לא מבין|i (?:don['’]?t|didn['’]?t) understand|i(?: am|'m) confused|this is confusing)/iu.test(text);
export const LESSON_SPOKEN_CONTRACT = "SPOKEN LESSON OUTPUT: the listener hears your text verbatim. Keep all tool names, argument keys, JSON and internal evaluations exclusively inside tool calls. Never speak numeric lesson points or personal scores. Do not invent mastery or praise an incorrect, unclear, copied, unobserved or bare acknowledgement as a correct exercise answer. Trust understanding when demonstrated. In ongoing English phone practice, one short natural reply OR one question (usually 6–15 words); let a completed real-world action itself show success. If recognition is uncertain, ask one neutral clarification rather than guessing or praising. Honor a permitted new practice topic without returning to the previous one or changing saved curriculum. If closing is permitted, one truthful brief acknowledgement and a natural goodbye suffice; save the detailed recap silently with the tool.";
export const CONFUSION_GUIDANCE = "The learner says they are confused. Explain only the last misunderstood point in simple words, then wait; if that explanation failed, explain differently or offer one easier clue. If the learner did not hear, repeat only the last short question once, not the whole exercise. Do not infer a request to end, announce a summary, score or claim success.";
