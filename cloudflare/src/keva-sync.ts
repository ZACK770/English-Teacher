import { isStartIntroOrder, startIntroEffectiveAt, START_PACKAGE } from "./start-intro";
import { BusinessStore, PackageSchema } from "./business";
import { type Env, nowIso, paymentsConfigured, sha256Hex } from "./env";
import { manageKeva, providerDay, providerTime } from "./nedarim";
import { agorot, PaymentStore } from "./payments";
import { recordReleasedProviderEvidence, RELEASED_STATE } from "./payment-release-evidence";
import { visiblePhone } from "./phone";
import { addMonths, SubscriptionStore, monthlyGrantExpiry } from "./subscriptions";
import { isSalesOfferPackage } from "./sales-offer-product";

const str = (value: unknown) => (value == null ? "" : String(value)).trim();
const tail9 = (phone: string) => phone.replace(/\D/g, "").slice(-9);
const LEGACY_GROUP = "חבילות ספיקול";

export async function verifyKevaForActivation(env: Env, row: Record<string, unknown>, kevaId: string, enrollment?: Record<string, any>, knownDetail?: Record<string, any>, initialOffer = false) {
  const saved = enrollment ? PackageSchema.safeParse(JSON.parse(enrollment.snapshot)) : null;
  if (saved && !saved.success) return;
  const offer = !!enrollment && isSalesOfferPackage(enrollment.package_id);
  const discounted = offer || isStartIntroOrder(enrollment);
  const monthlyAgorot = discounted && saved?.success ? agorot(saved.data.price_ils) : enrollment?.amount_agorot ?? agorot(row.Amount);
  const providerAgorot = discounted && initialOffer ? enrollment!.amount_agorot : monthlyAgorot;
  const group = enrollment ? "dibura-" + enrollment.id : LEGACY_GROUP;
  if (!/^\d{1,20}$/.test(kevaId) || str(row.Groupe) !== group || str(row.Enabled) !== "1" ||
    str(row.Currency) !== "1" || str(row.ErrorText)) return;
  const phone = visiblePhone(str(row.Phone));
  if (!phone) return;
  if (enrollment && ((enrollment.enrollment_keva_id && str(enrollment.enrollment_keva_id) !== kevaId) || phone !== enrollment.phone || agorot(row.Amount) !== providerAgorot ||
    !["issued", "awaiting_settlement"].includes(enrollment.state))) return;
  if (enrollment) {
    const created = providerTime(row.CreationDate) || providerDay(row.CreationDate);
    if (!created || Date.parse(created) < Date.parse(enrollment.created_at) - 86400000 || Date.parse(created) > Date.now() + 86400000) return;
  }
  if (row.MosadNumber != null && str(row.MosadNumber) !== env.NEDARIM_MOSAD_ID) return;
  const db = env.DB;
  // Entitlement must follow the same verified primary phone used to sign in or call.
  const owner = await db.prepare(`SELECT p.customer_id FROM customer_phones p JOIN customers c ON c.id=p.customer_id
    WHERE p.phone=? AND NOT EXISTS (SELECT 1 FROM standing_orders s WHERE s.keva_id=? OR (s.customer_id=c.id AND s.state IN ('pending','active','past_due')))
    AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.customer_id=c.id AND s.status IN ('active','paused','past_due'))`)
    .bind(phone, kevaId).first<{ customer_id: string }>();
  if (!owner) return;
  if (enrollment && owner.customer_id !== enrollment.customer_id) return;

  const business = new BusinessStore(db);
  if (saved && (!saved.success || saved.data.billing !== "monthly" || saved.data.product !== "school" || saved.data.minutes < 1)) return;
  const plans = offer ? (await db.prepare("SELECT id,included_minutes FROM plans WHERE id='school-step' AND product='school' AND billing='monthly'").all<{ id: string; included_minutes: number }>()).results
    : enrollment && saved?.success ? [{ id: enrollment.package_id, included_minutes: saved.data.minutes }] : (await db.prepare(`SELECT id,included_minutes FROM plans WHERE product='school' AND billing='monthly' AND active=1
    AND CASE WHEN ?1=4900 THEN id='school-step' ELSE price_agorot=?1 END`).bind(monthlyAgorot)
    .all<{ id: string; included_minutes: number }>()).results;
  if (plans.length !== 1 || plans[0].included_minutes < 1) return;
  const plan = plans[0];
  const pkg = saved ?? PackageSchema.safeParse(await business.record("packages", plan.id));
  if (!pkg.success || (!enrollment && !pkg.data.active) || pkg.data.billing !== "monthly" || pkg.data.product !== "school") return;

  const detail = knownDetail ?? JSON.parse(await manageKeva(env, { Action: "GetKevaId", KevaId: kevaId }));
  if (str(detail?.KevaId) !== kevaId || str(detail.KevaStatus) !== "1" || str(detail.KevaFrequency) !== "1" ||
    str(detail.KevaCurrency) !== "1" || str(detail.KevaGroupe) !== group || visiblePhone(str(detail.KevaPhone)) !== phone ||
    agorot(detail.KevaAmount) !== providerAgorot || !Array.isArray(detail.HistoryData)) return;
  if (detail.MosadNumber != null && str(detail.MosadNumber) !== env.NEDARIM_MOSAD_ID) return;
  return { detail, owner, plan, pkg: pkg.data, monthlyAgorot, business, phone };
}

export type VerifiedPhoneCharge = { transactionId: string; confirmation: string; start: string; end: string };

const israelDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" });

export function phoneRenewalSchedule(start: string, promotionMonth = false) {
  let end = addMonths(start, 1);
  if (promotionMonth) {
    const minimum = new Date(Date.parse(start) + 30 * 86400_000 + 120_000);
    const [day, month, year] = israelDate.format(minimum).split("/").map(Number);
    const nextCalendarDay = israelDate.format(new Date(Date.UTC(year, month - 1, day + 1, 12)));
    const earliestRenewal = providerTime(nextCalendarDay + " 00:00");
    if (earliestRenewal > end) end = earliestRenewal;
  }
  const date = israelDate.format(new Date(end));
  const [day, month, year] = date.split("/").map(Number);
  // The phone enrollment uses billing days 1–28. Never advance the renewal.
  if (day <= 28) return { end: promotionMonth ? providerTime(date + " 00:00") : end, nextDate: date };
  const nextDate = israelDate.format(new Date(Date.UTC(year, month, 1)));
  return { end: providerTime(nextDate + " 00:00"), nextDate };
}

export async function activatePaidKeva(env: Env, row: Record<string, unknown>, kevaId: string, enrollment?: Record<string, any>, immediate?: VerifiedPhoneCharge, knownDetail?: Record<string, any>) {
  if (!immediate && (!/^\d+$/.test(str(row.Success)) || Number(row.Success) < 1)) return;
  if (immediate && !enrollment) return;
  const verified = await verifyKevaForActivation(env, row, kevaId, enrollment, knownDetail);
  if (!verified) return;
  const { detail, owner, plan, pkg, monthlyAgorot, business, phone } = verified;
  let start: string, transactionId: string, end: string, providerNextDate: string;
  const renewalIssue = () => enrollment && new PaymentStore(business).issueForData({ Groupe: "dibura-" + enrollment.id },
    "phone_keva_postcharge_date", "החיוב הראשון אושר, אך מועד החידוש או סכומו לא אומתו לאחר החיוב. אין לבצע חיוב נוסף לפני בירור.");
  // If our first charge was confirmed but the renewal readback failed, only
  // the exact same transaction may settle it from later provider history.
  // Use the saved charge time/date, not a second charge or a newer history row.
  const recorded = !immediate && enrollment ? await env.DB.prepare(`SELECT keva_id,transaction_id,confirmation,period_start,next_date
    FROM phone_keva_first_charges WHERE order_id=? AND state='charged'`)
    .bind(enrollment.id).first<Record<string, string>>() : null;
  if (recorded && enrollment) {
    const successful = detail.HistoryData.filter((event: Record<string, unknown>) => str(event.ID) === "1");
    if (str(recorded.keva_id) !== kevaId || successful.length !== 1 || str(successful[0].TransactionId) !== str(recorded.transaction_id)) {
      if (successful.length) await new PaymentStore(business).issueForData({ Groupe: "dibura-" + enrollment.id },
        "phone_keva_duplicate_review", "נמצאה היסטוריית חיוב שאינה תואמת לחיוב הראשון שאושר. יש לבדוק בנדרים פלוס; אין לבצע חיוב נוסף.");
      return;
    }
    if (agorot(str(successful[0].Amount).replace(/\s*₪$/, "")) !== enrollment.amount_agorot) return;
    immediate = { transactionId: recorded.transaction_id, confirmation: recorded.confirmation, start: recorded.period_start, end: recorded.next_date };
  }
  const now = nowIso();
  const promotionMonth = JSON.parse(enrollment?.snapshot ?? "{}").promotion_month === true;
  if (immediate) {
    ({ start, end, transactionId } = immediate);
    if (!Number.isFinite(Date.parse(start))) return;
    const schedule = phoneRenewalSchedule(start, promotionMonth);
    if (end !== schedule.end || providerDay(detail.KevaNextDate) !== providerDay(schedule.nextDate)) { await renewalIssue(); return; }
    providerNextDate = schedule.nextDate;
  } else {
    const events = detail.HistoryData.map((event: Record<string, unknown>) => ({ event, day: providerDay(event.Date) }));
    if (events.some(({ day }: { day: string }) => !day)) return;
    const latestDay = events.map(({ day }: { day: string }) => day).sort().at(-1);
    const latest = events.filter(({ day }: { day: string }) => day === latestDay);
    if (!latestDay || latest.length !== 1 || str(latest[0].event.ID) !== "1") return;
    start = latestDay;
    const charge = latest[0].event;
    transactionId = str(charge.TransactionId);
    if (agorot(str(charge.Amount).replace(/\s*₪$/, "")) !== (enrollment && (isSalesOfferPackage(enrollment.package_id) || isStartIntroOrder(enrollment)) ? enrollment.amount_agorot : monthlyAgorot)) return;
    const nextDate = providerDay(detail.KevaNextDate);
    if (!nextDate || (enrollment && nextDate < providerDay(phoneRenewalSchedule(start, promotionMonth).nextDate))) {
      await renewalIssue();
      return;
    }
    providerNextDate = str(detail.KevaNextDate);
    if (promotionMonth) {
      const renewalTime = providerTime(providerNextDate + " 00:00");
      if (!renewalTime || nextDate < providerDay(phoneRenewalSchedule(start, true).nextDate)) return;
      end = renewalTime;
    } else {
      end = [nextDate, addMonths(start, 1)].sort()[0];
    }
  }
  if (enrollment && Date.parse(start) < Date.parse(enrollment.created_at) - 86400000) return;
  if (!/^\d{1,30}$/.test(transactionId) || start > now || end <= now) return;

  const db = env.DB;
  const customerId = owner.customer_id;
  const id = enrollment?.id ?? (await sha256Hex("legacy-keva:" + kevaId)).slice(0, 32);
  const receiptId = (await sha256Hex("legacy-keva-receipt:" + kevaId + ":" + transactionId)).slice(0, 20);
  const reference = `nedarim:${env.NEDARIM_MOSAD_ID}:${transactionId}`;
  if (await db.prepare("SELECT 1 FROM sales_receipts WHERE reference=?").bind(reference).first()) return;
  const vat = enrollment?.vat_rate ?? (await business.economics()).vat_rate;
  const offer = !!enrollment && isSalesOfferPackage(enrollment.package_id);
  const cutover = !enrollment && plan.id===START_PACKAGE ? await startIntroEffectiveAt(db) : null;
  // An inherited provider charge predating the cutover retains the grant it
  // actually purchased; its next renewal upgrades it like any other Start sub.
  const initialMinutes=cutover && Date.parse(start)<Date.parse(cutover) ? Math.min(60,plan.included_minutes) : plan.included_minutes;
  const renewalPackage = offer ? await business.record("packages", "school-step") : pkg;
  const snapshot = JSON.stringify({ ...renewalPackage, price_ils: monthlyAgorot / 100 });
  const expires=offer ? end : await monthlyGrantExpiry(db,end,enrollment?.created_at??start);
  await new SubscriptionStore(db).create(customerId, plan.id, start, enrollment ? [] : undefined, {
    id, priceAgorot: monthlyAgorot, monthlyMinutes: initialMinutes, termMonths: null, grantFirstPeriod: false,
    period: { number: 1, start, end },
    statements: [
      db.prepare(`INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at,subscription_id,valid_from)
        VALUES (?,?,?,'school',?,?,?,?,?,?,?,?)`).bind(receiptId, customerId, offer ? enrollment!.package_id : plan.id, reference, (offer || isStartIntroOrder(enrollment) ? enrollment!.amount_agorot : monthlyAgorot) / 100, vat, offer ? 30 : initialMinutes, expires, start, id, start),
      ...(enrollment ? [
        db.prepare(`UPDATE payment_orders SET state='paid',transaction_id=?,receipt_id=?,subscription_id=?,entitlement_id=?,updated_at=?,confirmation=COALESCE(?,confirmation)
          WHERE id=? AND state IN ('issued','awaiting_settlement')`).bind(transactionId, receiptId, id, id, now, immediate?.confirmation || null, enrollment.id),
        db.prepare("UPDATE phone_keva_enrollments SET keva_id=? WHERE order_id=?").bind(kevaId, enrollment.id),
        db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution='התשלום אושר מול הסולק' WHERE order_id=? AND kind IN ('pbx_abandoned','pbx_released_late','phone_keva_creation_pending','phone_keva_next_date','phone_keva_postcharge_date','phone_keva_activation') AND status='open' AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND state='paid')").bind(now, enrollment.id, enrollment.id),
      ] : [db.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,channel,transaction_id,receipt_id,subscription_id,entitlement_id,created_at,updated_at)
        VALUES (?1,?2,(SELECT p.customer_id FROM customer_phones p WHERE p.phone=?3 AND p.customer_id=?4
          AND NOT EXISTS (SELECT 1 FROM standing_orders s WHERE s.customer_id=p.customer_id AND s.state IN ('pending','active','past_due'))
          AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.customer_id=p.customer_id AND s.id<>?1 AND s.status IN ('active','paused','past_due'))),
          ?5,?6,?7,?8,'paid','nedarim',?9,?10,?1,?1,?11,?12)`).bind(id, "legacy-keva-" + kevaId, phone, customerId, plan.id, snapshot, monthlyAgorot, vat, transactionId, receiptId, start, now)]),
      db.prepare(`INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,keva_id,next_date,last_charge_at,entitlement_id,created_at,updated_at)
        VALUES (?,(SELECT ? WHERE ? IS NULL OR EXISTS (
          SELECT 1 FROM payment_orders o WHERE o.id=? AND o.state='paid' AND o.transaction_id=?
          AND NOT EXISTS (SELECT 1 FROM standing_orders s WHERE s.customer_id=o.customer_id AND s.state IN ('pending','active','past_due'))
          AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.customer_id=o.customer_id AND s.id<>? AND s.status IN ('active','paused','past_due'))
        )),?,?,?,?,'active',?,?,?,?,?,?)`).bind(id, customerId, enrollment?.id ?? null, id, transactionId, id, plan.id, snapshot, monthlyAgorot, id, kevaId, providerNextDate, start, id, start, now),
      db.prepare("INSERT INTO console_audit(action,entity_id,created_at) VALUES (?,?,?)").bind(enrollment ? "payment:phone_keva_activated" : "payment:keva_imported", id, now),
    ],
  });
}

export async function activatePhoneKeva(env: Env, row: Record<string, unknown>) {
  if (!paymentsConfigured(env)) return false;
  const match = /^dibura-([0-9a-f]{32})$/.exec(str(row.Groupe));
  if (!match) return false;
  const load = () => env.DB.prepare(`SELECT o.*,e.phone,e.keva_id AS enrollment_keva_id FROM payment_orders o JOIN phone_keva_enrollments e ON e.order_id=o.id WHERE o.id=?`)
    .bind(match[1]).first<Record<string, any>>();
  let enrollment = await load();
  if (!enrollment) return false;
  if (await recordReleasedProviderEvidence(env.DB, match[1], "keva")) {
    enrollment = await load();
    if (!enrollment || enrollment.state === RELEASED_STATE) return true;
  }
  if (enrollment.state !== "paid") await activatePaidKeva(env, row, str(row.KevaId), enrollment);
  return true;
}

export async function reconcilePhoneKeva(env: Env, orderId: string, kevaId?: string) {
  if (!paymentsConfigured(env)) return;
  let lastId = "";
  for (let page = 0; page < 5; page++) {
    const rows = JSON.parse(await manageKeva(env, { Action: "GetKevaJson", MaxId: "2000", ...(lastId ? { LastId: lastId } : {}) }));
    if (!Array.isArray(rows)) throw new Error("Invalid standing order report");
    const matches = rows.filter(row => str(row.Groupe) === "dibura-" + orderId && (!kevaId || str(row.KevaId) === kevaId));
    if (matches.length > 1) return;
    if (matches.length === 1) { await activatePhoneKeva(env, matches[0]); return; }
    if (rows.length < 2000) return;
    lastId = str(rows.at(-1)?.KevaId);
    if (!/^\d+$/.test(lastId)) return;
  }
}

export async function syncKevas(env: Env, force = false): Promise<number> {
  if (!env.NEDARIM_MOSAD_ID || !env.NEDARIM_API_KEY) return 0;
  if (!force) {
    const last = await env.DB.prepare("SELECT MAX(synced_at) AS at FROM nedarim_kevas").first<{ at: string | null }>();
    if (last?.at && Date.now() - Date.parse(last.at) < 55 * 60_000) return 0;
  }
  const now = new Date().toISOString();
  let lastId = "";
  let total = 0;
  for (let page = 0; page < 5; page++) {
    const fields: Record<string, string> = { Action: "GetKevaJson", MaxId: "2000" };
    if (lastId) fields.LastId = lastId;
    const rows = JSON.parse(await manageKeva(env, fields));
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) {
      const kevaId = str(row.KevaId);
      if (!kevaId) continue;
      const phone = str(row.Phone);
      const digits = tail9(phone);
      const match = digits.length === 9
        ? await env.DB.prepare(
          "SELECT customer_id AS id FROM customer_phones WHERE substr(replace(replace(phone,'-',''),'+',''),-9)=?1 UNION SELECT id FROM customers WHERE substr(replace(replace(primary_phone,'-',''),'+',''),-9)=?1 LIMIT 1",
        ).bind(digits).first<{ id: string }>()
        : null;
      await env.DB.prepare(
        `INSERT INTO nedarim_kevas (keva_id,name,phone,mail,amount,groupe,comments,enabled,itra,success,error_text,creation_date,next_date,customer_id,raw,synced_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
         ON CONFLICT(keva_id) DO UPDATE SET name=excluded.name,phone=excluded.phone,mail=excluded.mail,amount=excluded.amount,groupe=excluded.groupe,
         comments=excluded.comments,enabled=excluded.enabled,itra=excluded.itra,success=excluded.success,error_text=excluded.error_text,
         creation_date=excluded.creation_date,next_date=excluded.next_date,customer_id=excluded.customer_id,raw=excluded.raw,synced_at=excluded.synced_at`,
      ).bind(kevaId, str(row.ClientName), phone, str(row.Mail), str(row.Amount), str(row.Groupe), str(row.Comments), str(row.Enabled) === "1" ? 1 : 0,
        str(row.Itra), str(row.Success), str(row.ErrorText), str(row.CreationDate), str(row.NextDate), match?.id ?? null, JSON.stringify(row), now).run();
      await (async () => {
        if (!(await activatePhoneKeva(env, row))) await activatePaidKeva(env, row, kevaId);
      })().catch(() => console.error("Paid standing order activation failed"));
      lastId = kevaId;
      total++;
    }
    if (rows.length < 2000) break;
  }
  return total;
}

export async function listKevas(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT k.keva_id,k.name,k.phone,k.mail,k.amount,k.groupe,k.comments,k.enabled,k.itra,k.success,k.error_text,k.creation_date,k.next_date,k.customer_id,c.name AS customer_name,k.synced_at FROM nedarim_kevas k LEFT JOIN customers c ON c.id=k.customer_id ORDER BY k.creation_date DESC",
  ).all();
  return Response.json({ kevas: results });
}
