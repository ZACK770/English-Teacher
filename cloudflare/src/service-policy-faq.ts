import { schoolFaqReply, type SchoolFaq } from "./school-faq";

// Approved policy subset from the owner's service FAQ (3 December 2026).
// Prices, availability and individual balances are never stored in this file.
// Source: https://docs.google.com/document/d/1yEnSgB3-3Bx3MuvtSZhvq-E9CvN8YNxCxj9rWTEzAtY/edit
// These switches stay closed until end-to-end billing verification, including outstanding legacy grants.

const monthlyReset = "במכסה חודשית חדשה הדקות מתאפסות בסוף התקופה ואינן עוברות לחודש הבא. דקות שנרכשו לפני השינוי נשארות בתוקף לפי תנאי הרכישה המקוריים.";
const cancellation = "לפי תנאי המנוי, בקשת ביטול שנקלטה לפני החיוב הבא עוצרת את החידוש. אפשר להמשיך ללמוד עד סוף התקופה ששולמה. כדי לדעת מה קרה במנוי שלכם צריך לבדוק את הבקשה ואת מצב החיוב.";
const personalBalance = "כדי לברר כמה דקות נשארו לכם צריך לבדוק את נתוני המנוי האישי.";

export function servicePolicyReply(raw: string, faq: SchoolFaq, planName?: string, readiness = { cycleExpiry: faq.monthlyGrantReset === true, timelyCancellation: false }): string | undefined {
  const text = raw.normalize("NFKC").replace(/[\u0591-\u05bd\u05bf-\u05c7]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
  if (!text) return;
  // Mirror the approved root menu without routing the caller or starting a lesson.
  if (/^(?:שלום )?איך (?:מתחילים|אפשר להתחיל|אני מתחיל(?:ה)?) שיעור(?: ב?אנגלית)?$/.test(text)) {
    return "בתפריט הראשי של ספיקול הקישו אחת לשיעור אנגלית.";
  }
  const plan = faq.plans.find(item => item.name === planName);
  const namedStart = /סטארט|סטרט|\bstart\b/.test(text) || planName === "סטארט";
  // The public catalog cannot answer an individual account question, even
  // when the caller mentioned a plan earlier in this conversation.
  const asksBalance = /כמה (?:דקות|זמן) (?:נשאר(?:ו)?|נותר(?:ו)?) לי|(?:מה |כמה )?(?:היתרה שלי|יתרת (?:הדקות|הזמן) שלי)|כמה נשאר לי (?:במנוי|בחבילה)/.test(text);
  if (asksBalance) return personalBalance;
  const asksOwnCharge = /כמה (?:אני (?:משלם|משלמת|אשלם)|חייבתם אותי|ירד לי|חויבתי)|(?:מחיר|עלות|דמי מנוי|מתי).{0,35}(?:המנוי שלי|המסלול שלי|החבילה שלי|תחייבו אותי|מחייבים אותי)|מה (?:החיוב|הסכום) שלי/.test(text);
  if (asksOwnCharge) return "כדי לברר את המחיר או את מועד החיוב במנוי שלכם צריך לאמת את נתוני החשבון ואת ההזמנה.";
  const answers: string[] = [];
  const carry = /נצבר|מצטבר|צבירה|נגרר|מתאפס|איפוס|גלגול|עוברות? (?:איתי |לי )?ל(?:חודש|תקופה)|(?:שנשאר|שנשארו|לא (?:גמרתי|ניצלתי|השתמשתי)|נותרו).{0,45}(?:חודש|תקופה|יתרה)|מה קורה (?:ל|עם )?(?:יתרת|יתרה|דקות שנשארו)|roll.?over|carry over/.test(text);
  const frequency = /כמה (?:שיחות|פעמים|אימונים|שיעורים)|(?:הגבלה|מגבלה|מוגבל).{0,20}(?:מספר|כמות) (?:השיחות|האימונים)|(?:לחייג|להתקשר|להתאמן|לתרגל) (?:שוב ושוב|כמה (?:שארצה|שאני רוצה)|יותר מפעם|פעמיים)|(?:שתי|שלוש) שיחות ביום/.test(text);
  const callLimit = /(?:שיחה אחת|שיחה בודדת|לכל שיחה|בכל שיחה|לשיחה|שיחה אחת ברצף).{0,30}(?:דקות|זמן|תקרה|הגבלה)|(?:תקרת|אורך|משך|ארוכה|כמה דקות).{0,24}(?:לשיחה|שיחה אחת|כל שיחה)|(?:עשר|10) דקות (?:בכל |ל)?שיחה/.test(text);
  const cancelTerms = /(?:ביטול|ביטלתי|מבטל|אבקש לבטל|אבטל|להפסיק את המנוי|בקשת הביטול).{0,65}(?:חיוב|גישה|ללמוד|לתרגל|תקופה|סוף|מתי|להשתמש|יחייבו)|(?:יחייבו|גישה|ממשיך|אפשר ללמוד|אפשר לתרגל|מה קורה|מה יקרה).{0,50}(?:אבקש לבטל|אביטל|אבטל|ביטול|ביטלתי|מבטל)|(?:לא תחייבו|לא יחייבו) אותי בחודש הבא/.test(text);
  const stopMidPeriod = /(?:מפסיק|אפסיק|מסיים|אסיים|עוזב|אעזוב).{0,35}(?:תקופה|חודש|מנוי).{0,45}(?:עד מתי|גישה|פתוח|לתרגל|להשתמש|חיוב)/.test(text);
  if (cancelTerms || stopMidPeriod) answers.push(readiness.timelyCancellation ? cancellation : "אפשר לבקש ביטול לפני החיוב הבא. נציג צריך לאמת את עצירת החידוש ואת מועד סיום הגישה במנוי שלכם. קליטת פנייה לטיפול אינה אישור שהחיוב הופסק.");
  if (frequency) {
    if (!namedStart) answers.push("על איזה מסלול אתם שואלים לגבי מספר השיחות?");
    else if (plan?.id === "school-step" && plan.billing === "monthly" && (plan.monthly_minutes ?? plan.minutes) === 180) {
      answers.push("בסטארט אפשר להתקשר כמה פעמים שרוצים, כל עוד נשאר זמן מתוך 180 דקות המנוי באותה תקופה.");
    } else answers.push("אין לי כרגע נתון מאומת על מספר השיחות במסלול הזה.");
  }
  if (callLimit && namedStart) answers.push("אין לי תקרה מאומתת לאורך שיחה בודדת בסטארט.");
  if (carry) answers.push(readiness.cycleExpiry ? monthlyReset : "לגבי העברת דקות לתקופה הבאה, צריך לבדוק את תוקף הדקות שנרשמו למנוי שלכם.");
  if (!answers.length) return;
  if (/מחיר|כמה עולה|כמה זה עולה|כמה אשלם/.test(text) && plan) {
    const price = schoolFaqReply("כמה עולה מנוי " + plan.name, faq);
    if (price) answers.unshift(price);
  }
  return answers.join(" ");
}
