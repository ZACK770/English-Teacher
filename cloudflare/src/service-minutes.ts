import type { BusinessStore } from "./business";
import { sha256Hex } from "./env";
import { phoneSchoolSelection } from "./pbx";
import { ProgressStore } from "./progress";
import { visiblePhone } from "./phone";
import type { ServiceVoiceAdmission } from "./service-voice-admission";
import type { StartFrame } from "./technoline";

const unavailable = "לא הצלחתי לאמת את יתרת הדקות כרגע. אפשר לחזור לתפריט השירות ולהשאיר הודעה לבדיקה.";
const onlyHere = "אפשר לבדוק רק את יתרת הדקות של המספר שממנו התקשרתם.";
const repeat = /^(?:עוד פעם|שוב|תחזור על זה|אפשר לחזור על זה)(?: בבקשה)?$/;
const balance = /(?:יש לי עוד|נשארו לי|נותרו לי) (?:דקות|זמן)|(?:כמה|נשאר|נותר|נגמר|ניצלתי).{0,35}(?:דקות|זמן|ניסיון|נסיון).{0,25}(?:נשאר|נותר|יש לי|שלי|נגמר|ניצלתי)|כמה (?:עוד )?(?:נשאר|נותר)(?:ו)? לי|(?:נשאר|נותר|נגמר)ו? (?:לי|לנו) .{0,15}(?:זמן|דקות|ניסיון|נסיון)|(?:ה?יתרה|יתרת (?:הדקות|הזמן))|(?:הדקות|הזמן|הניסיון|הנסיון) (?:שלי )?(?:נגמר|הסתיים)|how (?:much time|many minutes) (?:do i have|are left)|my (?:remaining minutes|balance)/;
const lesson = /(?:שלוחה|מקש|הקשה על|מקישה? על|לוחצת? על|לוחץ על) (?:מספר )?(?:אחת|אחד|1)(?: |$)|שיעור|ללמוד אנגלית/;
const blocked = /נחסמ|נחסם|חסמתם|חסום|חסומה|חוסמ|לא (?:יכול|מצליח|נותנ|נותן|מאפשר|מסכימ|מסכים|נפתח|עובד|נכנס|פותח|ניתן|אפשר)|אין לי גישה/;
const other = /(?:מספר|טלפון|מנוי|חשבון|קו) (?:אחר|שונה|השני|נוסף)|(?:^| )(?:של|ל)(?:ו|ה|הם|הן)(?: |$)|של |(?:\d[ ]*){5}|\b(?:another|other|his|her|their)\b/;

function duration(total: number): string {
  const minutes = Math.floor(total / 60), seconds = total % 60;
  const m = minutes === 1 ? "דקה אחת" : minutes === 2 ? "שתי דקות" : minutes + " דקות";
  const s = seconds === 1 ? "שנייה אחת" : seconds === 2 ? "שתי שניות" : seconds + " שניות";
  return minutes ? m + (seconds ? (seconds > 2 ? " ו־" : " ו") + s : "") : s;
}

/** Local to a single consumed admission. Neither turns nor balances go to a dialogue model. */
export class ServiceMinutes {
  private previous?: "other" | "access" | "minutes";
  constructor(private store: BusinessStore, private start: StartFrame, private admission: ServiceVoiceAdmission) {}

  async answer(raw: string): Promise<string | undefined> {
    const text = raw.normalize("NFKC").replace(/[\u0591-\u05c7]/g,"").replace(/[^\p{L}\p{N}]+/gu," ").trim().toLowerCase();
    if (this.previous && repeat.test(text)) {
      return this.previous === "other" ? onlyHere : this.lookup(this.previous === "access").catch(() => unavailable);
    }
    this.previous = undefined;
    const access = blocked.test(text) && (lesson.test(text) || /נחסמ|נחסם|חסמתם/.test(text));
    const free = lesson.test(text) && /חינם|ניסיון|נסיון|ללא תשלום/.test(text);
    if (!(balance.test(text) || access || free)) return;
    if (/מתאפס|צבירה|נצבר|לחודש הבא|מה קורה ליתרה|לבטל|ביטול|החזר|חיוב|חויב|כרטיס/.test(text)) return;
    // A comparison with another line can only explain access on this line.
    if (other.test(text) && !(access && /אני לא|לא (?:נותנים|מאפשרים|נפתח) לי/.test(text))) {
      this.previous = "other";
      return onlyHere;
    }
    this.previous = access ? "access" : "minutes";
    return this.lookup(access).catch(() => unavailable);
  }

  private async lookup(access: boolean): Promise<string> {
    const { customerId, state, callerHash, source } = this.admission;
    const phone = visiblePhone(this.start.caller);
    if (!phone || source !== "service" || state !== "consumed" || !customerId || customerId.startsWith("anonymous-")
      || callerHash !== await sha256Hex(phone)
      || await this.store.customerForPhone(phone) !== customerId
      || !await this.store.db.prepare("SELECT 1 FROM call_customers WHERE call_id=? AND customer_id=? AND channel='phone'")
        .bind(this.start.callId, customerId).first()) return unavailable;
    const selection = await phoneSchoolSelection(this.store, new ProgressStore(this.store.db), customerId);
    if (!selection?.botId) return unavailable;
    const result = await this.store.schoolTimeLeft(customerId, selection.botId, phone);
    if (!result) return unavailable;
    if (result.kind === "blocked") return "הגישה לשיעור במספר הזה אינה זמינה כרגע. אפשר לחזור לתפריט השירות ולהשאיר הודעה לבדיקה.";
    if (result.kind === "unmetered") return "במספר הזה אפשר כרגע ללמוד עם המורה בטלפון ללא מכסת דקות. לכל שיחה יש מגבלת זמן, ואפשר להתקשר שוב.";
    if (result.kind === "offerEnded") return "מכסת השיחות בהטבה במספר הזה הסתיימה. לבירור אפשר להשאיר הודעה בתפריט השירות.";
    if (!Number.isSafeInteger(result.seconds)) return unavailable;
    if (result.seconds < 1) return "במספר הזה הסתיים זמן הניסיון ולא נותרו דקות זמינות לשיעור בשלוחה אחת. לבירור אפשר להשאיר הודעה בתפריט השירות.";
    const type = result.kind === "package" ? "בחבילה" : "לתרגול בחינם";
    const next = access ? " אם שלוחה אחת עדיין לא נפתחת, אפשר להשאיר הודעה בתפריט השירות לבדיקה." : "";
    return "למספר הזה יש כרגע " + duration(result.seconds) + " " + type + "." + next;
  }
}
