import { confusedLearner, explicitLearnerStop } from "../lesson-speech-guard";
import { hesitationOnly } from "./school";

type Listening = { playing: boolean; final: boolean; nowMs?: number };
const clean = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[\u0591-\u05c7]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const command = /(?:^| )(?:עצור|תעצור|תפסיקי?|תנתק|תנתקי|רגע|חכה|חכי|שקט|חזור|תחזור|תחזרי|שוב|עוד פעם|לאט|יותר לאט|תסביר|תסבירי|מה זה|איך אומרים|לא שמעתי|עזרה|תעזור|תעזרי|שומע|שומעת|החלף מורה|להחליף מורה|קול|מנוי|לבטל|ביטול|תשלום|כסף|אשראי|תלונה|שירות|stop|wait|pause|hold on|repeat|again|slower|slow down|help|cancel|payment|subscription|hang up|end the call)(?: |$)/;
const side = /^(?:אני לא מדבר(?:ת)? (?:איתך|אליך|אלייך)|שאלתי (?:אותו|אותה)|אני מדבר(?:ת)? (?:עם מישהו אחר|בטלפון)|(?:אמא|אימא|אבא|אשתי|בעלי|תקשיבו|תגידו) .+|i (?:am|m) not talking to you|i was talking to someone else)(?: |$)/;
const repetition = /(?:^| )(?:repeat|say|try saying|your turn|after me|חזרו|תחזור|תחזרי|תחזרו|אחריי?|ננסה|נסו|נסה|נסי|תגידו|תגידי?|לומר|להגיד|ביחד|אפשר לומר)(?: |$)/;

// Adapted from kosher-waze navigation-attention and navigation-intent.echoOf.
// Decide before dropping output. There is no speaker identification. A learner
// may legitimately repeat a model answer, even while it is still playing.
export class LessonBarge {
  private recent: { text: string; at: number; question: boolean }[] = [];

  spoken(text: string, nowMs = Date.now()) {
    const normalized = clean(text);
    if (!normalized) return;
    this.recent = this.recent.filter(row => nowMs - row.at < 4000).slice(-3);
    this.recent.push({text:normalized.slice(-800), at:nowMs, question:text.includes("?")});
  }

  ignore(raw: string, {playing, final, nowMs = Date.now()}: Listening): boolean {
    const text = clean(raw);
    if (!text) return true;
    // A reflected instruction includes the coaching cue. Repeating only its
    // exercise phrase, or asking the teacher to repeat, is still legitimate.
    if (playing && /^(?:repeat after me|say it with me|חזרו אחריי?|תחזור אחריי?|תחזרי אחריי?) .+/.test(text) &&
        this.recent.some(row => row.text === text)) return true;
    if (explicitLearnerStop(raw) || confusedLearner(raw) || command.test(text)) return false;
    if (playing && (hesitationOnly(raw) || /^מ{3,}$/.test(text) || /^\[(?:noise|music|silence|רעש|מוזיקה)\]$/i.test(raw.trim()))) return true;
    if (playing && !final && (text.replace(/ /g,"").length < 4 ||
        /^(?:אוקיי|טוב|הבנתי|בסדר|תודה|okay|yeah|right|thanks)$/.test(text))) return true;

    const words = text.split(" ");
    const recent = this.recent.filter(row => playing || nowMs - row.at < 4000);
    const spoken = recent.map(row => row.text).join(" ");
    const practice = repetition.test(spoken);
    if (playing && side.test(text) && !(practice && spoken.includes(text))) return true;
    // Keep short answers and numbers. Delay matching partials until more
    // evidence arrives, but never suppress their short final forms.
    if (words.length < 3) return playing && !final && (" "+spoken+" ").includes(" "+text+" ");
    if (!spoken) return false;
    if (final && practice && !repetition.test(text)) return false;
    const known = new Set(spoken.split(" "));
    const matches = words.filter(word => known.has(word));
    if (new Set(matches).size < 2 || matches.length / words.length < 0.7) return false;
    // Word overlap alone would discard corrected sentences and answers like
    // "I would like tea" after "Would you like tea?". Require ordered overlap.
    if (!words.some((_,i)=>i>=2 && (" "+spoken+" ").includes(" "+words.slice(i-2,i+1).join(" ")+" "))) return false;
    if (final && /^[a-z0-9 ]+$/.test(text)) {
      return recent.some(row => row.question && row.text === text);
    }
    return true;
  }
}
