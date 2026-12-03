import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { canPurchaseAutomatically, FREE_TIER_TEXT, MONTHLY_TERMS, MASTERY_GUARANTEE, PRICING_PACKAGES, replaceSchoolPackages, SCHOOL_FREE_POLICY } from "../../src/pricing";
import { checkoutPaymentTerms, hasStartIntro, planMinutesText, publicPricingPlans } from "../../src/planPresentation";
import { LandingPlanCard } from "../../src/components/portal/LandingPlanCard";
import { INITIAL_ACCESS_POLICIES, INITIAL_PACKAGES } from "../../src/store/initialData";

describe("site and dashboard pricing", () => {
  it("replaces cached school offers without changing translator records", () => {
    const translator = { id: "translator-existing", product: "translator", price_ils: 420, minutes: 600 };
    const school = PRICING_PACKAGES.filter(p => p.product === "school");
    expect(replaceSchoolPackages([{ id: "old-school", product: "school" }, translator])).toEqual([...school, translator]);
    expect(replaceSchoolPackages([])).toEqual(school);
  });

  it("uses the same catalog and free school policies in dashboard defaults", () => {
    expect(INITIAL_PACKAGES).toEqual(PRICING_PACKAGES);
    for (const id of ["maya-child", "alex-adult", "shochi-robot"]) expect(INITIAL_ACCESS_POLICIES[id]).toMatchObject(SCHOOL_FREE_POLICY);
    expect(INITIAL_PACKAGES.filter(canPurchaseAutomatically).map(p => p.id)).toEqual(["school-topup", "pkg_translator_free"]);
    expect(canPurchaseAutomatically({ billing: "monthly", automated_purchase: true })).toBe(false);
    expect(canPurchaseAutomatically({ billing: "yearly" })).toBe(false);
    expect(canPurchaseAutomatically({ billing: "one_time", duration_months: 6 })).toBe(false);
  });

  it("binds the landing to shared terms and online checkout links", () => {
    const source = readFileSync(new URL("../../src/components/portal/SpeakoolLanding.tsx", import.meta.url), "utf8");
    const card = readFileSync(new URL("../../src/components/portal/LandingPlanCard.tsx", import.meta.url), "utf8");
    expect(source).toContain("{FREE_TIER_TEXT}");
    expect(source).toContain("{MONTHLY_TERMS}");
    expect(source).toContain("{MASTERY_GUARANTEE}");
    expect(source).toContain('import { LegalFooter } from "../legal/LegalFooter";');
    expect(source).toContain("<LegalFooter />");
    expect(card).toContain("לעומת מנוי שוטף לאותה תקופה");
    expect(card).toContain('learn + "?plan=" + encodeURIComponent(p.id)');
    expect(card).toContain("מומלץ");
    expect(source).not.toContain("20 דקות מתנה");
    expect(source).not.toContain("₪220");
    expect(source).toContain('base + "/v1/public/packages"');
    expect(source).toContain('cache:"no-store"');
    expect(source).not.toContain("תוספת דקות ותרגומון");
    expect(FREE_TIER_TEXT).toContain("שיעור פתיחה");
    expect(FREE_TIER_TEXT).not.toContain("דקות");
    expect(MONTHLY_TERMS).not.toContain("דקות");
    expect(PRICING_PACKAGES.find(p => p.id === "school-topup").name).toBe("תוספת זמן שיחה");
    expect(card).toContain("planMinutesText(p)");
    expect(MONTHLY_TERMS).not.toContain("₪29");
    expect(MONTHLY_TERMS).toContain("עד חודשיים בשנה");
    expect(MASTERY_GUARANTEE).toContain("70% שליטה");
    expect(PRICING_PACKAGES.filter(p => p.anchor_price_ils).map(p => p.anchor_price_ils)).toEqual([1194, 2388]);
  });

  it("renders the verified Start first-month quote as conditional, with the same 180 minutes and absolute VAT-inclusive renewal", () => {
    const start = { ...PRICING_PACKAGES.find(p=>p.id==="school-step"), minutes:180, monthly_minutes:180, price_ils:59, first_month_price_ils:25 };
    const html = renderToStaticMarkup(createElement(LandingPlanCard,{plan:start,learn:"/learn",tel:"tel:000"}));
    const text=html.replace(/<[^>]*>/g,"");
    expect(text).toContain("₪25לחודש הראשון במבצע · כולל מע״מ");
    expect(text).toContain("180 דקות בכל חודש — בחודש הראשון ובכל חודש אחריו");
    expect(text).toContain("₪59 כולל מע״מ לחודש");
    expect(text).toContain("ל־50 המימושים הראשונים של המבצע");
    expect(text).toContain("מימוש אחד ללקוח וכל עוד נותר מקום");
    expect(text).toContain("המחיר הסופי יוצג לפני התשלום");
    expect(text).not.toContain("נותרו");
    expect(html).toContain('href="/learn?plan=school-step"');
    const regular = {...start, first_month_price_ils:undefined};
    const regularHtml=renderToStaticMarkup(createElement(LandingPlanCard,{plan:regular,learn:"/learn",tel:"tel:000"}));
    expect(regularHtml).toContain("₪59");
    expect(regularHtml).not.toContain("₪25");
    expect(regularHtml).not.toContain("50 המימושים");
    expect(hasStartIntro({...start,monthly_minutes:60})).toBe(false);
  });

  it("shows every verified school plan with actual absolute amount, minutes and VAT, not hidden or unavailable products", () => {
    const rows = PRICING_PACKAGES.filter(p=>p.product==="school");
    const result = publicPricingPlans([...rows,{...rows[0],id:"school-offer-week",price_ils:20}]);
    expect(result.map(p=>p.id)).toEqual(rows.map(p=>p.id));
    for(const plan of result) {
      const html=renderToStaticMarkup(createElement(LandingPlanCard,{plan,learn:"/learn",tel:"tel:000"}));
      expect(html).toContain(`${plan.minutes} דקות`);
      expect(html).toContain("כולל מע״מ");
      expect(html).toContain(plan.price_ils.toLocaleString("he-IL"));
    }
    expect(publicPricingPlans(undefined)).toEqual([]);
    expect(publicPricingPlans([{...rows[0],minutes:undefined}])).toEqual([]);
  });

  it("discloses the actual frozen initial and recurring checkout amounts, including intro/regular/one-time",()=>{
    const recurring={monthly_ils:59,next_date:"03/01/2027"};
    expect(checkoutPaymentTerms({amount_ils:25,installments:1,subscription:recurring})).toContain("סכום החודש הראשון: ₪25 כולל מע״מ. החל מהחודש השני: ₪59 כולל מע״מ לחודש");
    const regular=checkoutPaymentTerms({amount_ils:59,installments:1,subscription:recurring});
    expect(regular).toContain("סכום החודש הראשון: ₪59");
    expect(regular).not.toContain("₪25");
    expect(checkoutPaymentTerms({amount_ils:690,installments:6,subscription:null})).toContain("₪690 כולל מע״מ בסך הכול, עד 6 תשלומים");
    expect(planMinutesText({minutes:180,billing:"monthly"})).toBe("180 דקות בכל חודש");
    expect(planMinutesText({minutes:150,duration_months:6})).toBe("150 דקות בכל חודש");
    expect(planMinutesText({minutes:60,validity_days:30})).toBe("60 דקות ל־30 ימים");
  });
});
