import { isStartIntroOrder, releaseDeclinedStartQuote } from "./start-intro";
import { BusinessStore } from "./business";
import { type Env, nowIso, paymentsConfigured } from "./env";
import { activatePaidKeva, phoneRenewalSchedule, verifyKevaForActivation, type VerifiedPhoneCharge } from "./keva-sync";
import { manageKeva, providerDay } from "./nedarim";
import { agorot, PaymentStore } from "./payments";
import { notifyPhonePaymentRefusal } from "./payment-refusal-voice";
import { isSalesOfferPackage } from "./sales-offer-product";
import { releasedLateHoldSql } from "./payment-release-evidence";

const str = (value: unknown) => String(value ?? "").trim();
const renewalGuardKind = "phone-keva-renewal-guard";
const providerRow = (detail: Record<string, any>) => ({ KevaId: detail.KevaId, Groupe: detail.KevaGroupe, Phone: detail.KevaPhone, Amount: detail.KevaAmount,
  Currency: detail.KevaCurrency, Enabled: detail.KevaStatus,
  Success: Array.isArray(detail.HistoryData) && detail.HistoryData.some((event: Record<string, unknown>) => str(event.ID) === "1") ? "1" : detail.KevaSuccess,
  CreationDate: detail.CreatedDate,
  ...(detail.MosadNumber != null ? { MosadNumber: detail.MosadNumber } : {}) });
async function readDetail(env: Env, kevaId: string) {
  const detail = JSON.parse(await manageKeva(env, { Action: "GetKevaId", KevaId: kevaId }));
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) throw new Error("Invalid mandate detail");
  return detail as Record<string, any>;
}

const israelDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" });
const activeGuard = (env: Env, orderId: string) => env.DB.prepare(
  "SELECT 1 FROM console_records WHERE kind=? AND id=? AND json_extract(body,'$.state')='checking'")
  .bind(renewalGuardKind, orderId).first();

// Only the existing authenticated creation-webhook path calls this. Move a
// verified, uncharged, fresh mandate away from its same-day billing date even
// if the PBX disconnects before reporting OK. This is NOT a charge or an
// activation; the in-call claim remains the sole authority for first charge.
export async function guardPhoneKevaCreation(env: Env, orderId: string, kevaId: string) {
  if (!paymentsConfigured(env) || !/^\d{1,20}$/.test(kevaId)) return;
  const enrollment = await env.DB.prepare(`SELECT o.*,e.phone,e.keva_id AS enrollment_keva_id FROM payment_orders o JOIN phone_keva_enrollments e ON e.order_id=o.id
    WHERE o.id=? AND o.channel='phone' AND o.state IN ('issued','awaiting_settlement') AND json_extract(o.snapshot,'$.billing')='monthly'
    AND (e.keva_id IS NULL OR e.keva_id=?) AND NOT ${releasedLateHoldSql("o.customer_id")}
    AND NOT EXISTS(SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=o.id)`).bind(orderId, kevaId).first<Record<string, any>>();
  if (!enrollment) return;
  if (await env.DB.prepare("SELECT 1 FROM console_records WHERE kind=? AND id=?").bind(renewalGuardKind, orderId).first()) return;
  // Verify the provider's identity independently of the creation message.
  let detail: Record<string, any>;
  try { detail = await readDetail(env, kevaId); }
  catch { return; } // The ordinary reconciliation remains available.
  const initialOffer = (isSalesOfferPackage(enrollment.package_id) || isStartIntroOrder(enrollment)) && agorot(detail.KevaAmount) === enrollment.amount_agorot;
  if (!await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail, initialOffer) ||
    detail.HistoryData.length || str(detail.KevaSuccess) !== "0" ||
    providerDay(str(detail.CreatedDate).split(/\s/)[0]) !== providerDay(israelDay.format(new Date()))) return;
  const nextDate = phoneRenewalSchedule(nowIso(), JSON.parse(enrollment.snapshot).promotion_month === true).nextDate;
  const now = nowIso();
  // Claim before any provider write. The in-call path may claim its charge
  // concurrently, but cannot execute provider writes while this record is busy.
  const guard = await env.DB.prepare(`INSERT OR IGNORE INTO console_records(kind,id,body,created_at,updated_at)
    SELECT ?,?,?,?,? FROM payment_orders o JOIN phone_keva_enrollments e ON e.order_id=o.id
    WHERE o.id=? AND o.state IN ('issued','awaiting_settlement') AND (e.keva_id IS NULL OR e.keva_id=?)
    AND NOT ${releasedLateHoldSql("o.customer_id")}
    AND NOT EXISTS(SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=o.id)`)
    .bind(renewalGuardKind, orderId, JSON.stringify({ keva_id: kevaId, state: "checking" }), now, now, orderId, kevaId).run();
  if (!guard.meta.changes) return;
  const store = new PaymentStore(new BusinessStore(env.DB));
  const issue = (kind: string, message: string) => store.issueForData({ Groupe: "dibura-" + orderId }, kind, message);
  let state = "failed";
  try {
    // Persist the identified provider enrollment, which also prevents an
    // abandoned-order release from treating this order as absent at provider.
    const linked = await env.DB.prepare(`UPDATE phone_keva_enrollments SET keva_id=? WHERE order_id=? AND (keva_id IS NULL OR keva_id=?)
      AND EXISTS (SELECT 1 FROM payment_orders o WHERE o.id=phone_keva_enrollments.order_id AND o.state IN ('issued','awaiting_settlement') AND NOT ${releasedLateHoldSql("o.customer_id")})`)
      .bind(kevaId, orderId, kevaId).run();
    if (!linked.meta.changes) return;
    await issue("phone_keva_creation_pending", "הוראת הקבע נוצרה. חיוב ראשון עדיין לא אומת; אין לנסות תשלום נוסף לפני בירור.");
    if (providerDay(detail.KevaNextDate) !== providerDay(nextDate)) {
      // Never move a later provider date backwards; defer unusual evidence to
      // the in-call owner/review instead of shortening a verified schedule.
      if (providerDay(detail.KevaNextDate) > providerDay(nextDate)) throw new Error("Unexpected later renewal");
      await manageKeva(env, { Action: "UpdateKevaNew", MosadNumber: env.NEDARIM_MOSAD_ID!, KevaId: kevaId, NextDate: nextDate }).catch(() => undefined);
      detail = await readDetail(env, kevaId);
      if (providerDay(detail.KevaNextDate) !== providerDay(nextDate) ||
        !await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail, initialOffer)) throw new Error("Renewal verification failed");
    }
    state = "verified";
  } catch {
    await issue("phone_keva_next_date", "הוראת קבע נוצרה אך מועד החידוש לא אומת. אין לבצע חיוב נוסף לפני בדיקה בנדרים פלוס.");
  } finally {
    await env.DB.prepare("UPDATE console_records SET body=json_set(body,'$.state',?),updated_at=? WHERE kind=? AND id=?")
      .bind(state, nowIso(), renewalGuardKind, orderId).run();
  }
}

export async function claimPhoneKevaFirstCharge(env: Env, orderId: string, kevaId: string) {
  if (!paymentsConfigured(env) || !/^\d{1,20}$/.test(kevaId)) return false;
  const result = await env.DB.prepare(`INSERT OR IGNORE INTO phone_keva_first_charges(order_id,keva_id,state,created_at)
    SELECT o.id,?,'checking',? FROM payment_orders o JOIN phone_keva_enrollments e ON e.order_id=o.id
    WHERE o.id=? AND o.channel='phone' AND o.state='issued' AND json_extract(o.snapshot,'$.billing')='monthly'
    AND NOT ${releasedLateHoldSql("o.customer_id")} AND (e.keva_id IS NULL OR e.keva_id=?)
    AND NOT EXISTS(SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=o.id AND json_extract(g.body,'$.keva_id')<>?)
    AND NOT EXISTS(SELECT 1 FROM console_audit a WHERE a.entity_id=o.id AND a.action='payment:pbx_no_result')`)
    .bind(kevaId, nowIso(), orderId, kevaId, kevaId).run();
  return !!result.meta.changes;
}

export async function completePhoneKevaFirstCharge(env: Env, orderId: string): Promise<"charged" | "declined" | "not_charged" | undefined> {
  const attempt = await env.DB.prepare("SELECT keva_id FROM phone_keva_first_charges WHERE order_id=? AND state='checking'")
    .bind(orderId).first<{ keva_id: string }>();
  if (!attempt || !paymentsConfigured(env)) return;
  const enrollment = await env.DB.prepare(`SELECT o.*,e.phone,e.keva_id AS enrollment_keva_id FROM payment_orders o JOIN phone_keva_enrollments e ON e.order_id=o.id
    WHERE o.id=? AND o.channel='phone' AND o.state='awaiting_settlement' AND NOT ${releasedLateHoldSql("o.customer_id")}`).bind(orderId).first<Record<string, any>>();
  if (!enrollment) return;
  const group = "dibura-" + orderId, kevaId = attempt.keva_id;
  const store = new PaymentStore(new BusinessStore(env.DB));
  const issue = (kind: string, message: string) => store.issueForData({ Groupe: group }, kind, message);
  const setState = (state: string) => env.DB.prepare("UPDATE phone_keva_first_charges SET state=? WHERE order_id=?").bind(state, orderId).run();
  try {
    // Give an already-running creation guard a bounded chance to finish. A
    // crashed/uncertain guard must never allow a concurrent first charge.
    for (let i = 0; i < 20 && await activeGuard(env, orderId); i++) await new Promise(resolve => setTimeout(resolve, 250));
    if (await activeGuard(env, orderId)) {
      await setState("unknown");
      await issue("phone_keva_next_date", "בדיקת מועד החידוש עדיין לא הסתיימה. החיוב הראשון לא נשלח; אין לנסות שוב לפני בירור.");
      return "not_charged";
    }
    let detail = await readDetail(env, kevaId);
    const initialOffer = (isSalesOfferPackage(enrollment.package_id) || isStartIntroOrder(enrollment)) && agorot(detail.KevaAmount) === enrollment.amount_agorot;
    if (!await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail, initialOffer)) return;
    const start = nowIso(), { end, nextDate } = phoneRenewalSchedule(start, JSON.parse(enrollment.snapshot).promotion_month === true);
    const needsFirstCharge = !detail.HistoryData.length && str(detail.KevaSuccess) === "0";
    if (initialOffer || (needsFirstCharge && providerDay(detail.KevaNextDate) !== providerDay(nextDate))) {
      const renewal: Record<string, string> = initialOffer ? { Amount: (agorot(JSON.parse(enrollment.snapshot).price_ils) / 100).toFixed(2) } : {};
      try {
        await manageKeva(env, { Action: "UpdateKevaNew", MosadNumber: env.NEDARIM_MOSAD_ID!, KevaId: kevaId, NextDate: nextDate, ...renewal })
          .catch(() => undefined);
        detail = await readDetail(env, kevaId);
        if (providerDay(detail?.KevaNextDate) !== providerDay(nextDate) ||
          !await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail)) throw new Error("Renewal verification failed");
      } catch {
        await setState("unknown");
        await issue("phone_keva_next_date", "מועד החידוש או הסכום לא אומתו. לא נשלח חיוב ראשון מספיקול; יש לבדוק בנדרים פלוס לפני ניסיון נוסף.");
        return "not_charged";
      }
    }
    const row = providerRow(detail);
    if (detail.HistoryData.length) {
      await setState("skipped");
      await activatePaidKeva(env, row, kevaId, enrollment, undefined, detail);
      return;
    }
    if (str(detail.KevaSuccess) !== "0") return;
    const claim = await env.DB.prepare(`UPDATE phone_keva_first_charges SET state='charging' WHERE order_id=? AND state='checking'
      AND EXISTS (SELECT 1 FROM payment_orders o WHERE o.id=? AND o.state='awaiting_settlement' AND NOT ${releasedLateHoldSql("o.customer_id")})`).bind(orderId, orderId).run();
    if (!claim.meta.changes) return;
    await issue("phone_keva_charge_unknown", "החיוב הראשון נשלח לבדיקה. אין לבצע חיוב נוסף לפני בדיקת ההיסטוריה בנדרים פלוס.");
    const result = JSON.parse(await manageKeva(env, { Action: "TashlumBodedNew", MosadNumber: env.NEDARIM_MOSAD_ID!,
      KevaId: kevaId, Amount: String(enrollment.amount_agorot / 100), Currency: "1", Tashloumim: "1", Tashlumim: "1",
      JoinToKevaId: "Join", Groupe: group, AjaxId: "dibura-first-" + orderId }));
    if (result?.Status === "Error") {
      if (str(result.TransactionId)) throw new Error("Conflicting charge result");
      await env.DB.prepare("UPDATE payment_orders SET state='failed',updated_at=? WHERE id=? AND state='awaiting_settlement'")
        .bind(nowIso(), orderId).run();
      await issue("phone_keva_declined", "הכרטיס לא אושר והמנוי לא נפתח.");
      await env.DB.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution=? WHERE order_id=? AND kind='phone_keva_charge_unknown' AND status='open'")
        .bind(nowIso(), "החיוב סורב.", orderId).run();
      let deleted = false;
      try {
        if ((await manageKeva(env, { Action: "DeleteKeva", KevaId: kevaId })).trim() !== "OK") throw new Error("Delete failed");
        deleted = true;
      } catch {
        await issue("phone_keva_delete_failed", "החיוב סורב אך מחיקת הוראת הקבע לא אושרה. נדרשת בדיקה בנדרים פלוס לפני ניסיון נוסף.");
      }
      await setState("declined");
      if (deleted) await releaseDeclinedStartQuote(env.DB,orderId);
      if (deleted && !str(result.TransactionId)) await notifyPhonePaymentRefusal(env, orderId, str(result.ErrorCode) === "125")
        .catch(() => console.warn("Payment refusal voice dispatch failed"));
      return "declined";
    }
    const transactionId = str(result?.TransactionId ?? result?.ID), confirmation = str(result?.Confirmation);
    if (result?.Status !== "OK" || !/^\d{1,30}$/.test(transactionId) || confirmation.length > 100 ||
      (result.ID != null && str(result.ID) !== transactionId) ||
      (result.Amount != null && agorot(result.Amount) !== enrollment.amount_agorot) ||
      (result.Currency != null && str(result.Currency) !== "1") ||
      (str(result.Groupe) && str(result.Groupe) !== group) ||
      (result.KevaId != null && str(result.KevaId).replace(/^-/, "") !== kevaId) ||
      (result.MosadNumber != null && str(result.MosadNumber) !== env.NEDARIM_MOSAD_ID)) throw new Error("Unknown charge result");
    const charge: VerifiedPhoneCharge = { transactionId, confirmation, start, end };
    await env.DB.prepare(`UPDATE phone_keva_first_charges SET state='charged',transaction_id=?,confirmation=?,period_start=?,next_date=? WHERE order_id=?`)
      .bind(transactionId, confirmation, start, end, orderId).run();
    await env.DB.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution=? WHERE order_id=? AND kind='phone_keva_charge_unknown' AND status='open'")
      .bind(nowIso(), "החיוב אושר.", orderId).run();
    try {
      // The provider charge can alter the mandate's date/amount. Never use
      // the stale pre-charge snapshot to grant or announce a verified renewal.
      detail = await readDetail(env, kevaId);
      const resetOfferAmount = (isSalesOfferPackage(enrollment.package_id) || isStartIntroOrder(enrollment)) && agorot(detail.KevaAmount) === enrollment.amount_agorot;
      if (!await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail, resetOfferAmount)) throw new Error("Post-charge identity verification failed");
      if (providerDay(detail.KevaNextDate) > providerDay(nextDate)) throw new Error("Unexpected later renewal");
      // A different confirmed transaction or multiple successful events may
      // indicate a provider-side duplicate; retain evidence for review.
      const successful = detail.HistoryData.filter((event: Record<string, unknown>) => str(event.ID) === "1");
      if (successful.length > 1 || successful.some((event: Record<string, unknown>) => str(event.TransactionId) && str(event.TransactionId) !== transactionId)) {
        await issue("phone_keva_duplicate_review", "נמצאה היסטוריית חיוב שאינה תואמת לחיוב הראשון שאושר. יש לבדוק בנדרים פלוס; אין לבצע חיוב נוסף.");
        throw new Error("Conflicting charge history");
      }
      if (providerDay(detail.KevaNextDate) !== providerDay(nextDate) || resetOfferAmount) {
        const renewal: Record<string, string> = resetOfferAmount ? { Amount: (agorot(JSON.parse(enrollment.snapshot).price_ils) / 100).toFixed(2) } : {};
        await manageKeva(env, { Action: "UpdateKevaNew", MosadNumber: env.NEDARIM_MOSAD_ID!, KevaId: kevaId, NextDate: nextDate, ...renewal }).catch(() => undefined);
        detail = await readDetail(env, kevaId);
      }
      if (providerDay(detail.KevaNextDate) !== providerDay(nextDate) ||
        !await verifyKevaForActivation(env, providerRow(detail), kevaId, enrollment, detail)) throw new Error("Post-charge renewal verification failed");
      await activatePaidKeva(env, providerRow(detail), kevaId, enrollment, charge, detail);
      const paid = await env.DB.prepare("SELECT id FROM payment_orders WHERE id=? AND state='paid'").bind(orderId).first();
      if (!paid) throw new Error("Activation incomplete");
    } catch {
      if (!await env.DB.prepare("SELECT id FROM payment_orders WHERE id=? AND state='paid'").bind(orderId).first()) {
        await issue("phone_keva_postcharge_date", "החיוב הראשון אושר, אך מועד החידוש או סכומו לא אומתו לאחר החיוב. אין לבצע חיוב נוסף לפני בירור.");
        await issue("phone_keva_activation", "החיוב הראשון אושר אך המנוי טרם נפתח. נדרשת בדיקה לפני ניסיון תשלום נוסף.");
      }
    }
    return "charged";
  } catch {
    await env.DB.prepare("UPDATE phone_keva_first_charges SET state='unknown' WHERE order_id=? AND state IN ('checking','charging')").bind(orderId).run();
    await issue("phone_keva_charge_unknown", "לא התקבל אישור סופי לחיוב הראשון. אין לבצע חיוב נוסף לפני בדיקת ההיסטוריה בנדרים פלוס.");
  }
}
