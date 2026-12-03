import { describe, expect, it } from "vitest";
import { PRICING_PACKAGES } from "../../src/pricing";
import { schoolFaqCatalog, schoolFaqPrompt, schoolFaqReply } from "../src/school-faq";
import { adRuntimeContext } from "../src/ad-entry";

const catalog = schoolFaqCatalog(PRICING_PACKAGES, true);
describe("verified school service FAQ", () => {
  it("answers actual monthly and fixed-term pricing in the correct billing units", () => {
    expect(schoolFaqReply("כמה עולה מנוי?", catalog)).toContain('סטארט עולה 59 ש"ח לחודש');
    expect(schoolFaqReply("מה המחיר של מסלול סמול טוק?", catalog)).toContain('119 ש"ח לחודש');
    expect(schoolFaqReply("כמה עולה מסלול פרו?", catalog)).toContain('199 ש"ח לחודש');
    const six = schoolFaqReply("כמה עולה מקס?", catalog);
    expect(six).toContain('690 ש"ח בסך הכול ל-6 חודשים');
    expect(six).toContain("עד 6 תשלומים");
    const year = schoolFaqReply("כמה עולה מאסטר?", catalog);
    expect(year).toContain('1,490 ש"ח בסך הכול ל-12 חודשים');
    expect(year).toContain("עד 12 תשלומים");
    expect(year).toContain("בלי חיוב חודשי מתחדש");
    expect(schoolFaqReply("מה המחיר של תוספת זמן שיחה?",catalog)).toContain("רכישה חד פעמית");
  });
  it("excludes offers even if active, avoids promotions for the unverified caller", () => {
    const faq = schoolFaqCatalog([
      ...PRICING_PACKAGES, {id:"school-offer-week",name:"Private",active:true,product:"school",billing:"monthly",minutes:30, validity_days:30,price_ils:20},
      {id:"school-hanukkah",name:"Offer",active:true,product:"school",billing:"one_time",minutes:30,validity_days:180,price_ils:120,duration_months:6,max_payments:6},
    ],true);
    expect(schoolFaqReply("יש מבצע?",faq)).toContain("אין לי כאן מבצע מאומת");
    expect(schoolFaqReply("האם המנוי עולה 20 שקל בחודש הראשון?",faq)).not.toContain('20 ש"ח');
    expect(schoolFaqReply("מה המחיר של המנוי לחנוכה?",faq)).not.toContain('120 ש"ח');
    expect(schoolFaqPrompt(faq)).not.toContain("offer-week");
  });
  it("reads current catalog, omits disabled/unavailable or incompatible entries, and never falls back to old price", () => {
    const data=PRICING_PACKAGES.map(p=>p.id==="school-step"?{...p,price_ils:67}:p.id==="school-pace"?{...p,active:false}:p.id==="school-fluent"?{...p,phone_enabled:false}:p);
    const faq=schoolFaqCatalog(data,true);
    expect(schoolFaqReply("כמה עולה מנוי?",faq)).toContain('67 ש"ח');
    expect(schoolFaqReply("מה המחיר למסלול סמול טוק?",faq)).toContain("אין לי כרגע מחיר מאומת");
    expect(schoolFaqReply("כמה עולה מנוי?",schoolFaqCatalog([],false))).toContain("אין לי כרגע מחיר מאומת");
    const ad=adRuntimeContext({entry:"ad"},false,false,true,faq);
    expect(ad).toContain('67 ש"ח');
    expect(ad).not.toContain('119 ש"ח');
    expect(ad).not.toContain('199 ש"ח');
  });
  it("does not hijack restaurant/ordinary English roleplay, translation, a link request or vague pricing", () => {
    for (const line of [
      "Uh, I don't want to pay.", "How much is the soup?", "How much does it cost to start?",
      "How much does it cost?", "כמה זה עולה?", "איך אומרים מחיר מנוי באנגלית",
      "Translate the subscription price", "איך מצטרפים לקבוצה?", "שלח לי קישור לתשלום",
    ]) expect(schoolFaqReply(line,catalog),line).toBeUndefined();
    expect(schoolFaqReply("How much does a SpeakCall subscription cost?",catalog)).toContain('59 ש"ח');
  });
  it("answers the new caller-specific Start terms only when eligible and the verified catalog agrees", () => {
    const updated = PRICING_PACKAGES.map(p => p.id === "school-step" ? {...p, minutes:180, monthly_minutes:180} : p);
    const faq = schoolFaqCatalog(updated, true, true);
    const promo = schoolFaqReply("יש לכם מבצע?", faq);
    expect(promo).toContain("25 שקלים");
    expect(promo).toContain("59 שקלים");
    expect(promo).toContain("180 דקות");
    expect(promo).toContain("50 המקומות");
    expect(promo).toContain("יימסר לפני אישור התשלום");
    for (const text of ["כמה דקות מקבלים?", "מה מקבלים במנוי?", "כמה זמן אני מקבל בחודש?"]) {
      const answer=schoolFaqReply(text,faq);
      expect(answer,text).toContain("180 דקות"); expect(answer,text).toContain("200 דקות"); expect(answer,text).toContain("300 דקות");
    }
    expect(schoolFaqReply("יש לכם מבצע?",schoolFaqCatalog(updated,true,false))).not.toContain("25 שקלים");
    expect(schoolFaqReply("יש לכם מבצע?",schoolFaqCatalog(updated.map(p=>p.id==="school-step"?{...p,monthly_minutes:60}:p),true,true))).not.toContain("25 שקלים");
    expect(schoolFaqReply("המנוי מתחדש כל חודש?",faq)).toContain("בכל עת");
    expect(schoolFaqReply("How much time do I have?",faq)).toBeUndefined();
  });
  it("uses approved self-service route without claiming payment or obtaining card details", () => {
    expect(schoolFaqReply("איך מצטרפים?",catalog)).toContain("3 בתפריט הראשי");
    const offline=schoolFaqReply("איך מצטרפים?",schoolFaqCatalog(PRICING_PACKAGES,false));
    expect(offline).toContain("speakool.net");
    expect(offline).not.toContain("3");
    expect(offline).toContain("אין צורך למסור פרטי אשראי");
    expect(schoolFaqReply("איך מבטלים מנוי?",catalog)).toContain("בכל עת");
  });
});

it("describes a first redemption of this cohort without falsely excluding historic learners", async()=>{
  const {verifiedStartIntro,schoolFaqCatalog}=await import("../src/school-faq");
  const {PRICING_PACKAGES}=await import("../../src/pricing");
  const faq=schoolFaqCatalog(PRICING_PACKAGES.map(p=>p.id==="school-step"?{...p,minutes:180,monthly_minutes:180}:p),true,true);
  const text=verifiedStartIntro(faq);
  expect(text).toContain("במימוש ראשון של המבצע");
  expect(text).toContain("50 המקומות");
  expect(text).not.toContain("למצטרפים לראשונה");
  expect(text).not.toContain("זכאות אישית");
  expect(verifiedStartIntro({...faq,startIntroAvailable:false})).toBeUndefined();
});
