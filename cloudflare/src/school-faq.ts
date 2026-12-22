import { PRICING_PACKAGES } from "../../src/pricing";
import type { Package } from "./business";

// Public IDs only. An active record alone does not authorize a private
// invitation or promotional price (the IVR binds those to eligible callers).
const PUBLIC = PRICING_PACKAGES.filter(p => p.product === "school");
type FaqPlan = Pick<Package, "billing"|"price_ils"|"minutes"|"monthly_minutes"|"duration_months"|"max_payments"|"validity_days"> & {id: string; name: string};
export type SchoolFaq = {plans: FaqPlan[]; phoneCheckout: boolean; startIntroAvailable?: boolean; monthlyGrantReset?: boolean};

export function schoolFaqCatalog(records: readonly Record<string, any>[], phoneCheckout: boolean, startIntroAvailable = false): SchoolFaq {
  const plans: FaqPlan[] = [];
  for (const approved of PUBLIC) {
    const row = records.find(r => r.id === approved.id);
    if (!row?.active || row.product !== "school" || row.phone_enabled === false || row.billing !== approved.billing ||
        !Number.isFinite(row.price_ils) || row.price_ils <= 0) continue;
    if ("duration_months" in approved && (!Number.isInteger(row.duration_months) || row.duration_months < 1 || row.duration_months > 12)) continue;
    if (!Number.isInteger(row.minutes) || row.minutes <= 0 ||
        (row.monthly_minutes !== undefined && (!Number.isInteger(row.monthly_minutes) || row.monthly_minutes < 0)) ||
        !Number.isInteger(row.validity_days) || row.validity_days < 1) continue;
    if ("duration_months" in approved && (!Number.isInteger(row.max_payments) || row.max_payments < 1 || row.max_payments > 12)) continue;
    plans.push({...row, id: approved.id, name: approved.name} as FaqPlan);
  }
  return {plans, phoneCheckout, startIntroAvailable};
}

const amount = (value: number) => value.toLocaleString("en-US", {maximumFractionDigits: 2});

export function schoolPlanPrice(plan: FaqPlan): string {
  const price = amount(plan.price_ils) + ' ש"ח';
  if (plan.billing === "monthly") return price + " לחודש";
  if (plan.duration_months) return price + " בסך הכול ל-" + plan.duration_months + " חודשים";
  return price + " ברכישה חד פעמית";
}

function monthlyAllowance(plan: FaqPlan): number { return plan.monthly_minutes || plan.minutes; }

// Availability is supplied by the same authoritative first-subscriber cap gate
// used by checkout. Never infer promotion eligibility from an active catalog row.
export function verifiedStartIntro(faq: SchoolFaq): string | undefined {
  const start = faq.plans.find(p => p.id === "school-step");
  if (!faq.startIntroAvailable || !start || start.billing !== "monthly" || start.price_ils !== 59 || monthlyAllowance(start) !== 180) return;
  return "במימוש ראשון של המבצע, כל עוד יש מקום מתוך 50 המקומות: חודש ראשון ב-25 שקלים, ולאחריו 59 שקלים מדי חודש, כולל מס ערך מוסף. עד 180 דקות בכל חודש. מחיר ההצטרפות המדויק יימסר לפני אישור התשלום.";
}

export function schoolFaqMonthlyDetails(faq: SchoolFaq): string {
  const monthly = faq.plans.filter(p => p.billing === "monthly");
  if (!monthly.length) return "אין לי כרגע מידע מאומת על החבילות החודשיות. אפשר לברר בשירות הלקוחות.";
  const regular = monthly.map(p => `${p.name}: ${schoolPlanPrice(p)}, עד ${monthlyAllowance(p)} דקות בחודש.`).join(" ");
  const intro = verifiedStartIntro(faq);
  return regular + (intro ? " " + intro : "") + " המנויים מתחדשים מדי חודש וניתן לבטל בכל עת.";
}

export function schoolFaqPrompt(faq: SchoolFaq): string {
  return faq.plans.length
    ? faq.plans.map(p => p.name + " (" + p.id + "): " + schoolPlanPrice(p) + (p.billing === "monthly" ? ", up to " + monthlyAllowance(p) + " minutes/month" : "")).join("; ")
    : "No verified public prices available; direct to speakool.net and do not quote any price";
}

function normalized(text: string) {
  return text.normalize("NFKC").replace(/[\u0591-\u05c7]/g, "").replace(/[׳״"'’\u2010-\u2015]/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

const publicNames: Record<string, RegExp> = {
  "school-step": /(?:סטארט|סטרט|\bstart\b)/,
  "school-pace": /(?:סמול טוק|סמולטוק|\bsmall talk\b)/,
  "school-fluent": /(?:\bpro\b|(?:^| )פרו(?: |$))/,
  "school-foundations": /(?:\bmax\b|(?:^| )מקס(?: |$))/,
  "school-mastery": /(?:מאסטר|מסטר|\bmaster\b)/,
  "school-topup": /(?:תוספת (?:זמן|דקות)|\btop ?up\b)/,
};

// Match only explicit real-service requests, not an exercise about a shop or
// restaurant, an utterance we just asked learners to repeat, or bare "pay".
export function schoolFaqReply(text: string, faq: SchoolFaq): string | undefined {
  const t = normalized(text);
  if (!t || /(?:איך (?:אומרים|כותבים|מתרגמים)|מה (?:התרגום|הפירוש)|תרגם|תגיד באנגלית|\bhow (?:do (?:you|i) say|to say)|\btranslate\b|\bwhat does .* mean\b)/.test(t)) return;
  if (/(?:שלח(?:י|ו)? (?:לי )?(?:קישור|לינק)|(?:קישור|לינק) (?:לתשלום|להצטרפות)|\b(?:send|text|email) (?:me )?(?:a |the )?(?:payment )?link\b)/.test(t)) return;
  const comparison = schoolPlanComparison(text,faq);
  if (comparison) return comparison.text;
  const namedId = Object.keys(publicNames).find(id => publicNames[id].test(t));
  const namedHebrew = /(?:סטארט|סטרט|סמול טוק|סמולטוק|פרו|מקס|מאסטר|מסטר|תוספת (?:זמן|דקות))/.test(t);
  const service = /(?:ספיקול|ספיקולל|ספיקואל|מנוי|מינוי|השירות|לשירות|לימוד(?:י| )? אנגלית|שיעור(?:י|ים)? אנגלית|(?:^| )לחבילה(?: |$)|החבילה|המסלול|המסלולים|\bspeak(?:call|ool)\b|\b(?:subscription|membership)\b|\benglish lessons\b|\bschool plans\b)/.test(t);
  const price = /(?:מחיר|כמה .*עולה|כמה עולה|כמה (?:זה|צריך) (?:לשלם|לתשלום)|עלות|תשלום|עולה|בתשלום|\b(?:price|cost|costs|pricing|payment|pay|how much)\b)/.test(t);
  const promotion = /(?:מבצע|הנחה|חודש ראשון|(?:^| )(?:15|20|25|עשרים(?: וחמש)?|חמש עשרה) (?:שקל|שקלים)|\b(?:discount|promotion|first month|deal)\b)/.test(t);
  const cancel = /(?:לבטל|ביטול|לביטול|מבטלים|\bcancel(?:lation)?\b)/.test(t);
  const join = /(?:איך (?:מצטרפים|נרשמים|אפשר להצטרף)(?: אליכם| לשירות| למנוי| לספיקול|$)|איך (?:משלמים לכם|קונים מנוי)|(?:רוצה|מעוניי?נ(?:ת|ים)?) (?:להצטרף|להירשם)(?: אליכם| לשירות| למנוי| לספיקול|$)|(?:רוצה|מעוניי?נ(?:ת|ים)?) לרכוש מנוי|\b(?:how (?:do i|can i) (?:subscribe|(?:join|sign up)(?: for speak(?:call|ool)| for the service|$))|i want to subscribe)\b)/.test(t);
  const menu = /(?:מחירון|(?:אילו|איזה) (?:מסלולים|מנויים|חבילות) (?:יש|קיימים)|כל (?:המחירים|המסלולים|המנויים)|\b(?:pricing plans|all subscription plans)\b)/.test(t);
  const details = /(?:כמה (?:דקות|זמן|שיעורים|שיחות|אימונים)|מה (?:מקבלים|אקבל|כולל|כלול)|מה (?:כלול|יש) ב|מכסת (?:הדקות|השיחה|השימוש)|\b(?:minutes|included|includes|quota)\b)/.test(t);
  const serviceDetails = /^(?:כמה (?:דקות|שיעורים|שיחות|אימונים) (?:מקבלים|אני מקבל(?:ת)?|יש (?:לי |לכם )?בחודש)(?: בחודש)?|כמה זמן (?:אני מקבל(?:ת)?|מקבלים) בחודש|מה (?:מקבלים|אקבל) (?:במנוי|בחבילה|בתשלום)|מה כוללות החבילות)$/.test(t);
  const renewalQuestion = /(?:מתחדש|חידוש|הוראת קבע|מתי מחייבים|החיוב הבא|חודש הבא|\b(?:renew|renews|renewal|billed monthly|recurring payment)\b)/.test(t);
  const payMethod = /(?:איך (?:משלמים|אפשר לשלם)|אפשר לשלם ב|אשראי|פרטי תשלום|\bhow (?:do i|can i) pay\b)/.test(t);
  if (!(menu || join || serviceDetails || ((service || namedHebrew) && (price || promotion || cancel || details || renewalQuestion || payMethod)) ||
        /^(?:יש (?:לכם )?(?:מבצע|הנחה)(?: על המנוי)?|מנוי כמה עולה|כמה עולה מנוי)$/.test(t))) return;
  const route = faq.phoneCheckout ? "אפשר לבחור 3 בתפריט הראשי של הקו, או להיכנס לאתר ספיקול, speakool.net." : "אפשר לפנות דרך אתר ספיקול, speakool.net.";
  const plan = namedId ? faq.plans.find(p => p.id === namedId) : faq.plans.find(p => p.id === "school-step");
  if (cancel) return "מנוי חודשי מתחדש וניתן לביטול בכל עת. לבירור וביטול " + (faq.phoneCheckout ? "אפשר לפנות לשירות הלקוחות בשלוחה 4, או בתפריט החבילות בשלוחה 3." : "יש לפנות לשירות הלקוחות באתר ספיקול.");
  if (promotion) {
    const intro = (!namedId || namedId === "school-step") && verifiedStartIntro(faq);
    return intro ? intro + " " + route : "אין לי כאן מבצע מאומת שאוכל להציע. " + (plan ? plan.name + ": " + schoolPlanPrice(plan) + ". " : "") + "אפשר לברר בתפריט ההצטרפות או באתר ספיקול.";
  }
  if (serviceDetails && !namedId) return schoolFaqMonthlyDetails(faq);
  if (renewalQuestion && !namedId) return "מנוי חודשי מתחדש אוטומטית מדי חודש באשראי, ללא התחייבות, וניתן לבטל בכל עת. רכישה מראש אינה מנוי חודשי מתחדש. " + route;
  if (payMethod && !namedId && !details) return "התשלום מתבצע בתהליך הצטרפות מאובטח. " + route + " אין למסור פרטי כרטיס אשראי בשיחה עם המורה.";
  if (join && !price && !menu) return "אפשר להצטרף אחרי השיעור. " + route + " אין צורך למסור פרטי אשראי בשיחה עם המורה.";
  if (menu && !namedId) {
    const subscriptions = faq.plans.filter(p => p.id !== "school-topup");
    return subscriptions.length
      ? subscriptions.map(p => p.name + ": " + schoolPlanPrice(p) + (p.billing === "monthly" ? ", עד " + monthlyAllowance(p) + " דקות בחודש" : "")).join(". ") + "."
      : "אין לי כרגע מחירון מאומת. אפשר לברר באתר ספיקול.";
  }
  if (!plan) return "אין לי כרגע מחיר מאומת למסלול הזה. אפשר לברר באתר ספיקול.";
  const renewal = plan.billing === "monthly" ? "המנוי מתחדש מדי חודש וניתן לביטול בכל עת."
    : plan.duration_months ? "אפשר לשלם עד " + (plan.max_payments ?? 1) + " תשלומים באשראי, בלי חיוב חודשי מתחדש." : "זו רכישה ללא מנוי מתחדש.";
  const included = details ? " כולל עד " + monthlyAllowance(plan) + " דקות" + (plan.billing === "monthly" || plan.duration_months ? " בחודש." : " ל-" + plan.validity_days + " ימים.") : "";
  return plan.name + " עולה " + schoolPlanPrice(plan) + "." + included + " " + renewal + (plan.id === "school-step" && verifiedStartIntro(faq) ? " " + verifiedStartIntro(faq) : "");
}

// Only direct catalog questions. Do not infer personal charges or start checkout.
export function schoolPlanComparison(raw: string, faq: SchoolFaq): {text:string; plan?:string} | undefined {
  const t = normalized(raw);
  const cheapest = /^(?:ו?מה(?:י|ו)? |ו?איזו? |ו?איזה |ו?כמה עולה )?(?:ה?חבילה|ה?מסלול|ה?מנוי) (?:הכי זול|הזול ביותר)(?:ה)?(?: שיש| שלכם| אצלכם)?$/.test(t)
    || /^(?:מה|מהי|איזו) החבילה הזולה ביותר$/.test(t);
  const compare = /^(?:ו?מה (?:ההבדל|ההבדלים) בין (?:החבילות|המסלולים|המנויים)|(?:תשווה לי|אפשר להשוות) בין החבילות)(?: שלכם| אצלכם)?$/.test(t);
  if (!cheapest && !compare) return;
  faq = schoolFaqCatalog(faq.plans.map(plan => ({active:true,product:"school",...plan})), faq.phoneCheckout, faq.startIntroAvailable);
  const monthly = faq.plans.filter(p => p.billing === "monthly" && p.id !== "school-topup").sort((a,b)=>a.price_ils-b.price_ils);
  if (!monthly.length) return {text:"אין לי כרגע מחיר חודשי מאומת. אפשר לברר בשירות הלקוחות."};
  if (cheapest) {
    const p = monthly[0];
    const intro = p.id === "school-step" && verifiedStartIntro(faq);
    return {plan:p.name,text:"בין המנויים החודשיים, המחיר הרגיל הנמוך ביותר הוא של " + p.name + ". " +
      (intro || schoolPlanPrice(p) + " עבור עד " + monthlyAllowance(p) + " דקות בחודש.") +
      " המנוי מתחדש אוטומטית וניתן לבטל בכל עת."};
  }
  const fixed = faq.plans.filter(p=>p.billing==="one_time" && p.duration_months);
  const rates = monthly.map(p=>p.name + " ב-" + amount(p.price_ils) + " שקלים לעד " + monthlyAllowance(p) + " דקות").join(", ");
  const totals = fixed.map(p=>p.name + " עולה " + schoolPlanPrice(p) + ", עם עד " + monthlyAllowance(p) + " דקות בחודש.").join(" ");
  return {text:"המנויים מתחדשים כל חודש וניתנים לביטול בכל עת. במחיר רגיל, " + rates + "." +
    (totals ? " ברכישה מראש ללא חידוש אוטומטי, " + totals : "")};
}
