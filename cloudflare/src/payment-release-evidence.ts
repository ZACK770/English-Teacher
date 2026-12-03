import { nowIso } from "./env";

export const RELEASE_KIND = "payment-abandoned-release";
export const RELEASED_STATE = "released_abandoned";
export const LATE_ISSUE = "pbx_released_late";

export function releasedLateHoldSql(customer: string): string {
  return `EXISTS(SELECT 1 FROM payment_orders old_release JOIN payment_issues late_issue ON late_issue.order_id=old_release.id
    WHERE old_release.customer_id=${customer} AND late_issue.kind='${LATE_ISSUE}' AND late_issue.status='open')`;
}

export type LateEvidenceSource = "history" | "errors" | "keva" | "webhook";

/** Only call for an exact local category matched by an authenticated provider
 * report/webhook. The original order is never discarded; a late provider
 * record is a reason to hold, not an authorization to collect again. */
export async function recordReleasedProviderEvidence(db: D1Database, orderId: string, source: LateEvidenceSource): Promise<boolean> {
  if (!/^[0-9a-f]{32}$/.test(orderId)) return false;
  const order = await db.prepare(`SELECT p.id FROM payment_orders p JOIN console_records r
    ON r.kind=? AND r.id=p.id WHERE p.id=? AND p.channel='phone' AND p.state<>'paid'`)
    .bind(RELEASE_KIND, orderId).first();
  if (!order) return false;
  const now = nowIso(), action = "payment:released_evidence:" + source;
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at)
      SELECT 'pbx-released-late:'||id,id,?,?,? FROM payment_orders WHERE id=? AND state<>'paid'`)
      .bind(LATE_ISSUE, "נמצאה אצל הסולק פעילות מאוחרת לאחר שחרור בקשת הרכישה. אין לגבות שוב לפני בדיקה; יש לשייך את ההיסטוריה להזמנה המקורית.", now, orderId),
    db.prepare(`INSERT INTO console_audit(action,entity_id,created_at) SELECT ?,id,? FROM payment_orders p
      WHERE p.id=? AND p.state<>'paid' AND NOT EXISTS(SELECT 1 FROM console_audit a WHERE a.action=? AND a.entity_id=p.id)`)
      .bind(action, now, orderId, action),
    // If nobody has started a newer payment, restore the original financial
    // lock so ordinary authenticated Keva history can settle that order.
    // A newer attempt or membership is a review conflict, not a competing
    // second entitlement. Its future card issuance/first charge is held.
    db.prepare(`UPDATE payment_orders AS p SET state='issued',updated_at=? WHERE p.id=? AND p.state=?
      AND EXISTS(SELECT 1 FROM payment_issues i WHERE i.order_id=p.id AND i.kind=? AND i.status='open')
      AND NOT EXISTS(SELECT 1 FROM payment_orders newer WHERE newer.customer_id=p.customer_id AND newer.id<>p.id
        AND (julianday(newer.created_at)>=julianday(p.created_at) OR
          (newer.channel='phone' AND json_extract(newer.snapshot,'$.billing')='monthly' AND newer.state IN ('selected','issued','awaiting_settlement'))))
      AND NOT EXISTS(SELECT 1 FROM standing_orders s WHERE s.customer_id=p.customer_id AND s.state IN ('pending','active','past_due'))
      AND NOT EXISTS(SELECT 1 FROM subscriptions s WHERE s.customer_id=p.customer_id AND s.status IN ('active','paused','past_due'))`)
      .bind(now, orderId, RELEASED_STATE, LATE_ISSUE),
  ]);
  return true;
}
