import { type Env, HttpError, nowIso } from "./env";
import { qaCustomerSql } from "./qa-customers";
import { testPaymentOrderSql } from "./sales-offer-product";
import { RELEASE_KIND, RELEASED_STATE } from "./payment-release-evidence";

const REPORT_MAX_AGE_MS = 5 * 60_000;
const MIN_RELEASE_AGE_MS = 24 * 60 * 60_000;
const ID = /^[0-9a-f]{32}$/;

type ReleaseInput = { report_run_id: string; order_ids: string[]; confirm_release: true };
type ReviewReport = {
  run_id: string; started_at: string; completed_at: string; candidates_truncated: boolean; page_size: number;
  source_proof: Record<string, { state: string; reason: string; pages: number; rows: number; last_id: number; validated_pages: Array<{ rows: number; last_id: number }> }>;
  orders: Array<{ order_id: string; state_at_start: string; state_updated_at?: string; state_unchanged: boolean; result: string; matches: Record<string, number> }>;
};

function parseInput(input: unknown): ReleaseInput {
  const x = input as Partial<ReleaseInput> | null;
  if (!x || x.confirm_release !== true || typeof x.report_run_id !== "string" || !ID.test(x.report_run_id) ||
      !Array.isArray(x.order_ids) || x.order_ids.length < 1 || x.order_ids.length > 100 ||
      x.order_ids.some(id => typeof id !== "string" || !ID.test(id)) || new Set(x.order_ids).size !== x.order_ids.length) {
    throw new HttpError(422, "נדרש אישור בעלים מפורש, מזהה דוח ורשימת הזמנות מדויקת.");
  }
  return x as ReleaseInput;
}

function completeProof(report: ReviewReport): boolean {
  if (report.candidates_truncated !== false || report.page_size !== 2000 || !report.source_proof) return false;
  return ["history", "errors", "keva"].every(source => {
    const p = report.source_proof[source], pages = p?.validated_pages;
    if (p?.state !== "complete" || p.reason !== "short_final_page" || !Array.isArray(pages) ||
        pages.length !== p.pages || pages.length < 1 || pages.length > 5 || pages.at(-1)!.rows >= report.page_size) return false;
    let cursor = 0, rows = 0;
    for (const [index, page] of pages.entries()) {
      if (!Number.isSafeInteger(page.rows) || page.rows < 0 || page.rows > report.page_size ||
          index < pages.length - 1 && page.rows !== report.page_size ||
          !Number.isSafeInteger(page.last_id) || page.last_id < cursor || (page.rows > 0 ? page.last_id <= cursor : page.last_id !== cursor)) return false;
      rows += page.rows; cursor = page.last_id;
    }
    return p.last_id === cursor && p.rows === rows;
  });
}

export async function releaseAbandonedPaymentOrders(env: Env, input: unknown) {
  const approval = parseInput(input);
  const saved = await env.DB.prepare("SELECT body FROM console_records WHERE kind='payment-abandoned-report' AND id=?")
    .bind(approval.report_run_id).first<{ body: string }>();
  const now = nowIso(), cutoff = new Date(Date.parse(now) - MIN_RELEASE_AGE_MS).toISOString();
  let report: ReviewReport;
  try { report = JSON.parse(saved?.body ?? "null"); } catch { throw new HttpError(409, "לא נמצא דוח מאומת ועדכני."); }
  const age = Date.parse(now) - Date.parse(report?.started_at ?? "");
  const completedAge = Date.parse(now) - Date.parse(report?.completed_at ?? "");
  if (!report || report.run_id !== approval.report_run_id || !Number.isFinite(age) || age < 0 || age > REPORT_MAX_AGE_MS ||
      !Number.isFinite(completedAge) || completedAge < 0 || completedAge > age ||
      !completeProof(report) || !Array.isArray(report.orders)) throw new HttpError(409, "נדרש דוח שלם מחמש הדקות האחרונות לפני השחרור.");
  const results: { order_id: string; result: "released" | "not_eligible" }[] = [];
  for (const id of approval.order_ids) {
    const proof = report.orders.find(o => o.order_id === id);
    if (
      !proof || proof.result !== "absent-complete" || proof.state_at_start !== "issued" ||
      proof.state_unchanged !== true || typeof proof.state_updated_at !== "string" ||
      !["history", "errors", "keva"].every(source => proof.matches?.[source] === 0)
    ) {
      results.push({ order_id: id, result: "not_eligible" }); continue;
    }
    const releaseEvidence = JSON.stringify({ order_id: id, report_run_id: report.run_id, report_completed_at: report.completed_at, prior_updated_at: proof.state_updated_at, released_at: now });
    // No charge/retry is initiated. Compare the exact reported state and all
    // local financial evidence atomically. Current QA, recent and newer
    // payment activity, unmatched callbacks or absent hangup are excluded.
    await env.DB.batch([
      env.DB.prepare(`UPDATE payment_orders AS p SET state=?,updated_at=? WHERE p.id=? AND p.state='issued'
        AND p.updated_at=? AND p.channel='phone' AND json_extract(p.snapshot,'$.billing')='monthly'
        AND julianday(p.updated_at)<=julianday(?)
        AND EXISTS(SELECT 1 FROM customers c WHERE c.id=p.customer_id AND c.source='organic')
        AND NOT ${qaCustomerSql("p.customer_id")} AND NOT ${testPaymentOrderSql("p")}
        AND COALESCE(p.confirmation,'')='' AND p.transaction_id IS NULL AND p.receipt_id IS NULL AND p.subscription_id IS NULL AND p.entitlement_id IS NULL
        AND EXISTS(SELECT 1 FROM phone_keva_enrollments e WHERE e.order_id=p.id AND COALESCE(e.keva_id,'')='')
        AND NOT EXISTS(SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=p.id)
        AND NOT EXISTS(SELECT 1 FROM nedarim_kevas k WHERE k.groupe='dibura-'||p.id)
        AND NOT EXISTS(SELECT 1 FROM payment_issues i WHERE i.order_id=p.id AND i.kind<>'pbx_abandoned')
        AND NOT EXISTS(SELECT 1 FROM standing_orders s WHERE s.customer_id=p.customer_id)
        AND NOT EXISTS(SELECT 1 FROM subscriptions s WHERE s.customer_id=p.customer_id)
        AND NOT EXISTS(SELECT 1 FROM sales_receipts s WHERE s.customer_id=p.customer_id)
        AND NOT EXISTS(SELECT 1 FROM payment_orders o WHERE o.customer_id=p.customer_id AND o.id<>p.id AND
          (o.state='paid' OR julianday(o.created_at)>=julianday(p.created_at)))
        AND NOT EXISTS(SELECT 1 FROM console_records r WHERE r.kind='ivr-events' AND json_extract(r.body,'$.call_id')=p.call_id
          AND json_extract(r.body,'$.input.isaacPayStatus') IS NOT NULL)
        AND (EXISTS(SELECT 1 FROM console_records r WHERE r.kind='ivr-events' AND json_extract(r.body,'$.call_id')=p.call_id
          AND json_extract(r.body,'$.customer_id')=p.customer_id AND json_extract(r.body,'$.finished')=1
          AND json_extract(r.body,'$.output.type')='hangup'
          AND julianday(r.created_at)>=julianday(p.updated_at) AND julianday(r.created_at)<=julianday(?))
        OR EXISTS(SELECT 1 FROM console_audit a WHERE a.entity_id=p.id AND a.action='payment:pbx_no_result'
          AND julianday(a.created_at)>=julianday(p.updated_at) AND julianday(a.created_at)<=julianday(?)))
        AND NOT EXISTS(SELECT 1 FROM console_records r WHERE r.kind=? AND r.id=p.id)`)
        .bind(RELEASED_STATE, now, id, proof.state_updated_at, cutoff, cutoff, cutoff, RELEASE_KIND),
      env.DB.prepare(`INSERT OR IGNORE INTO console_records(kind,id,body,created_at,updated_at)
        SELECT ?,id,?,?,? FROM payment_orders WHERE id=? AND state=? AND updated_at=?`)
        .bind(RELEASE_KIND, releaseEvidence, now, now, id, RELEASED_STATE, now),
      // The verified release permits a new attempt. Retain the same customer's
      // intro seat because late provider evidence remains possible; do not
      // advertise that seat to someone else. Regular claims need no seat.
      env.DB.prepare(`UPDATE start_intro_quotes SET state=CASE intro WHEN 1 THEN 'retained' ELSE 'released' END
        WHERE order_id=? AND state='reserved' AND EXISTS (SELECT 1 FROM payment_orders p JOIN console_records r
          ON r.kind=? AND r.id=p.id AND json_extract(r.body,'$.report_run_id')=?
          WHERE p.id=start_intro_quotes.order_id AND p.state=? AND p.updated_at=?)`)
        .bind(id,RELEASE_KIND,report.run_id,RELEASED_STATE,now),
      env.DB.prepare(`INSERT INTO console_audit(action,entity_id,created_at) SELECT 'payment:abandoned_released',p.id,? FROM payment_orders p
        JOIN console_records r ON r.kind=? AND r.id=p.id AND json_extract(r.body,'$.report_run_id')=?
        WHERE p.id=? AND p.state=? AND p.updated_at=? AND NOT EXISTS(SELECT 1 FROM console_audit a WHERE a.entity_id=p.id AND a.action='payment:abandoned_released')`)
        .bind(now, RELEASE_KIND, report.run_id, id, RELEASED_STATE, now),
      // Preserve the no-result marker even for historical orders created before
      // P0; a delayed unauthenticated PBX callback cannot charge this old call.
      env.DB.prepare(`INSERT INTO console_audit(action,entity_id,created_at) SELECT 'payment:pbx_no_result',p.id,? FROM payment_orders p
        JOIN console_records r ON r.kind=? AND r.id=p.id AND json_extract(r.body,'$.report_run_id')=?
        WHERE p.id=? AND p.state=? AND p.updated_at=? AND NOT EXISTS(SELECT 1 FROM console_audit a WHERE a.entity_id=p.id AND a.action='payment:pbx_no_result')`)
        .bind(now, RELEASE_KIND, report.run_id, id, RELEASED_STATE, now),
      env.DB.prepare(`UPDATE payment_issues SET status='resolved',resolved_at=?,resolution='שוחררה אפשרות רכישה מחדש לאחר בדיקת דוחות הסולק ואישור בעלים. לא בוצע חיוב.'
        WHERE order_id=? AND kind='pbx_abandoned' AND status='open'
        AND EXISTS(SELECT 1 FROM payment_orders p JOIN console_records r ON r.kind=? AND r.id=p.id
          AND json_extract(r.body,'$.report_run_id')=? WHERE p.id=? AND p.state=? AND p.updated_at=?)`)
        .bind(now, id, RELEASE_KIND, report.run_id, id, RELEASED_STATE, now),
    ]);
    const released = await env.DB.prepare(`SELECT 1 FROM payment_orders p JOIN console_records r ON r.kind=? AND r.id=p.id
      AND json_extract(r.body,'$.report_run_id')=? WHERE p.id=? AND p.state=?`)
      .bind(RELEASE_KIND, report.run_id, id, RELEASED_STATE).first();
    results.push({ order_id: id, result: released ? "released" : "not_eligible" });
  }
  return { report_run_id: report.run_id, results, charge_initiated: false, release_is_not_payment_confirmation: true };
}
