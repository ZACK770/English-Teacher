import { PRICING_PACKAGES } from "./pricing";

export type PublicPricingPlan = {
  id: string; name: string; billing: string; price_ils: number; minutes: number;
  monthly_minutes?: number; duration_months?: number; validity_days: number;
  annual_price_ils?: number; anchor_price_ils?: number; first_month_price_ils?: number;
  max_payments?: number; recommended?: boolean; tagline?: string; automated_purchase?: boolean;
};

// Only the public, existing school-plan IDs; never synthesize a quote from
// build-time defaults when the live catalog cannot be verified.
export function publicPricingPlans(items: unknown): PublicPricingPlan[] {
  if (!Array.isArray(items)) return [];
  return PRICING_PACKAGES.filter(p => p.product === "school").flatMap(approved => {
    const row = items.find(p => p && p.id === approved.id);
    if (!row || typeof row.name !== "string" || row.billing !== approved.billing ||
        !Number.isFinite(row.price_ils) || row.price_ils <= 0 || !Number.isInteger(row.minutes) || row.minutes <= 0 ||
        !Number.isInteger(row.validity_days) || row.validity_days <= 0 ||
        ("duration_months" in approved && (!Number.isInteger(row.duration_months) || row.duration_months <= 0))) return [];
    return [{...row, id: approved.id, automated_purchase: approved.automated_purchase}] as PublicPricingPlan[];
  });
}

/** Availability is conveyed by the server exposing the approved intro price.
 * Never promise individual eligibility or infer a remaining cohort count. */
export function hasStartIntro(plan: Pick<PublicPricingPlan, "id"|"billing"|"price_ils"|"minutes"|"monthly_minutes"|"first_month_price_ils">) {
  return plan.id === "school-step" && plan.billing === "monthly" && plan.price_ils === 59 && plan.minutes === 180 && plan.monthly_minutes === 180 && plan.first_month_price_ils === 25;
}

export const formatILS = (n: number) => n.toLocaleString("he-IL", {maximumFractionDigits: 2});
export const vatPrice = (n: number) => `₪${formatILS(n)} כולל מע״מ`;

export function planMinutesText(plan: {minutes:number; billing?:string; duration_months?:number; validity_days?:number}) {
  return plan.billing === "monthly" || plan.duration_months
    ? `${plan.minutes} דקות בכל חודש`
    : `${plan.minutes} דקות${plan.validity_days ? ` ל־${plan.validity_days} ימים` : ""}`;
}

export function checkoutPaymentTerms(order: {amount_ils:number;installments:number;subscription:{monthly_ils:number;next_date:string|null}|null}) {
  if (order.subscription) {
    const sub = order.subscription;
    return `סכום החודש הראשון: ${vatPrice(order.amount_ils)}. החל מהחודש השני: ${vatPrice(sub.monthly_ils)} לחודש בהוראת קבע.${sub.next_date ? ` החיוב הבא ב־${sub.next_date}.` : ""} אפשר לבטל בכל עת.`;
  }
  return `${vatPrice(order.amount_ils)} בסך הכול, ${order.installments > 1 ? `עד ${order.installments} תשלומים בכרטיס אשראי` : "תשלום אחד"}.`;
}
