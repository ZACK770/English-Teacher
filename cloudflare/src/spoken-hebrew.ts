/**
 * Repair a few unambiguous written Hebrew alternatives before synthesizing speech.
 * Never guess a learner's gender, modify lexical content, or globally strip slash punctuation.
 * The original model text remains available in transcripts.
 */
export function spokenHebrewText(text: string): string {
  return text
    // Paired Markdown emphasis has no spoken form; preserve its contents.
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/אני\s+(?:ה)?שכן\s*\/\s*(?:ה)?שכנה\s+(?:ה)?חדש\s*\/\s*ה\s+שלך/g, "עברתי לגור לידך")
    .replace(/(?:תארי|תאר|תארו) לי(?: בבקשה)? את (?:ה)?שכן\s*\/\s*(?:ה)?שכנה\s+(?:ה)?קודם\s*\/\s*ת\s+שלך/g, "אפשר לתאר לי את מי שגר לידך קודם")
    .replace(/(?:ה)?שכן\s*\/\s*(?:ה)?שכנה\s+(?:ה)?קודם\s*\/\s*ת\s+שלך/g, "מי שגר לידך קודם")
    .replace(/אני\s+הולך\s*\/\s*הולכת/g, "הגיע הזמן להיפרד")
    .replace(/אני\s+הולכת\s*\/\s*הולך/g, "הגיע הזמן להיפרד")
    // Vocalize the name in clear vocative contexts only. "הוא מרים כוס" is a verb.
    .replace(/([,،]\s*)מרים(?=\s*[,!.?…]|\s*$)/gu, "$1מִרְיָם")
    .replace(/^(מרים)(?=\s*[,!.?…])/u, "מִרְיָם");
}
