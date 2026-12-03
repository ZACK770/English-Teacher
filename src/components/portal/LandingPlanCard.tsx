import { customerPackageName } from "../../paymentCopy";
import { type PublicPricingPlan, formatILS, hasStartIntro, planMinutesText, vatPrice } from "../../planPresentation";

export function LandingPlanCard({ plan: p, learn, tel }: { plan: PublicPricingPlan; learn: string; tel: string }) {
  const intro = hasStartIntro(p);
  const monthly = p.billing === "monthly";
  const duration = p.duration_months;
  const link = learn + "?plan=" + encodeURIComponent(p.id);
  const paymentLabel = monthly ? "לחודש" : duration ? `בסך הכול ל־${duration} חודשים` : "ברכישה חד־פעמית";
  return <article className={p.recommended ? "is-pro" : ""}>
    {p.recommended && <em>מומלץ</em>}
    <h3>{customerPackageName(p.name)}</h3>
    <p className="sk-land-line">{p.id === "school-step" ? "מתחילים לדבר בקצב נוח" : p.tagline}</p>
    <div className="sk-land-price"><strong>₪{formatILS(intro ? p.first_month_price_ils! : p.price_ils)}</strong><span>{intro ? "לחודש הראשון לזכאים" : paymentLabel} · כולל מע״מ</span></div>
    <p><strong>{planMinutesText(p)}</strong>{intro ? " — בחודש הראשון ובכל חודש אחריו" : ""}</p>
    {intro && <><p><strong>לאחר מכן {vatPrice(p.price_ils)} לחודש</strong> בהוראת קבע.</p><p>ל־50 המצטרפים החדשים הראשונים הזכאים להטבה, בכפוף לזכאות ולזמינות בעת ההצטרפות. אם ההטבה אינה זמינה עבורך, המחיר הוא {vatPrice(p.price_ils)} כבר מהחודש הראשון. המחיר הסופי יוצג לפני התשלום.</p></>}
    {monthly && p.annual_price_ils != null && <ul><li>שנתי: {vatPrice(p.annual_price_ils)} · מחיר של 10 חודשים</li></ul>}
    {duration && p.anchor_price_ils != null && <><p>במקום {vatPrice(p.anchor_price_ils)}</p><small>לעומת מנוי שוטף לאותה תקופה</small></>}
    {p.automated_purchase
      ? <a className="sk-secondary" href={tel}>לרכישה בטלפון, מקש 3</a>
      : <a className={p.recommended ? "sk-primary" : "sk-secondary"} href={link}>{intro ? "בדיקת זכאות והצטרפות" : monthly ? `להצטרפות · ₪${formatILS(p.price_ils)} לחודש` : `להצטרפות · עד ${p.max_payments ?? duration ?? 1} תשלומים`}</a>}
  </article>;
}
