/** High-confidence meta-language that explicitly pulls a learner-led exchange
 * back to a previous scene, not ordinary use of curriculum vocabulary. */
const OLD_SCENE_RETURN = /(^\s*|[.!?…]\s+|\n\s*)(?:(?:(?:so|now|well|anyway)\s*[, :]\s*)?(?:let(?:'s|’s| us)\s+(?:start|continue|go back|return)\s+(?:with|to)\s+(?:our|the|that)\s+(?:(?:old|original|previous)\s+)?(?:scene|role\s?play|exercise)|(?:since|because)\s+we\s+(?:were|are|have been)\s+practi[cs]ing\s+(?:ordering|booking|buying|asking for|our scene|the scene)|to\s+practi[cs]e\s+our\s+(?:goal|assigned words)|as\s+your\s+(?:waiter|waitress|shopkeeper|receptionist))|(?:נחזור (?:עכשיו )?(?:לסצנה|לתרגיל הקודם|לאוצר המילים)|כדי לתרגל את המילה שהוקצתה))/iu;

export function previousSceneReturnStart(text: string): number | undefined {
  const match = OLD_SCENE_RETURN.exec(text);
  return match ? match.index + match[1].length : undefined;
}

/** The recognizer sometimes produces a numbered fragment from spontaneous
 * English (e.g. "Item 3, before going to bed"). Without a numbered exercise,
 * ask once instead of guessing the missing action or assigning a score. */
export function learnerThreadClarification(learner: string, previousTutor: string): string | undefined {
  if (!/^\s*item\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(learner)) return;
  if (/\b(?:item|number|option|step|list|first|second|third)\b|(?:^|\s)[1-9][.)]/i.test(previousTutor)) return;
  if (/\bbefore (?:going to )?bed\b/i.test(learner)) return "Sorry, what do you usually do before bed?";
  return "Sorry, could you say that again?";
}

export const LEARNER_THREAD_FINAL = "CURRENT LEARNER-LED ENGLISH EXCHANGE (overrides earlier SCENE, character, topic and vocabulary suggestions, not school safety/access or service rules): continue the learner's current topic, not the previous roleplay. Do not mention the old scene or append a target-driven question to your answer. Only use assigned vocabulary if it naturally fits their meaning. If the transcript is unclear, ask one clarification rather than guessing. One natural, relevant response or follow-up.";
