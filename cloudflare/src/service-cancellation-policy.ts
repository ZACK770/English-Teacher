import { sha256Hex } from "./env";

/** Exact standing-order candidates as of the customer's initial explicit
 * request. The case is not itself an instruction to mutate the provider.
 * Multiple or absent candidates require scope/identity review by staff. */
export async function serviceCancellationSnapshot(db:D1Database,customerId:string,requestedAt:string) {
  const rows=await db.prepare(`SELECT o.id AS standing_id,o.next_date,s.current_period_end,s.id AS subscription_id
    FROM standing_orders o JOIN subscriptions s ON s.id=o.entitlement_id JOIN plans p ON p.id=s.plan_id
    WHERE o.customer_id=? AND s.customer_id=? AND p.product='school' AND p.billing='monthly'
      AND s.term_months IS NULL AND s.status IN ('active','paused','past_due') AND o.state IN ('active','pending','past_due')
    ORDER BY o.id`).bind(customerId,customerId).all<{standing_id:string;next_date:string|null;current_period_end:string|null;subscription_id:string}>();
  return {cancellation_requested_at:requestedAt,cancellation_scope:rows.results.length===1?"single_candidate":"review_required",
    cancellation_candidates:rows.results,billing_status:"pending_provider_confirmation"};
}

/** Same predicate is checked inside the atomic renewal transaction to
 * prevent a just-recorded request winning the read/settlement race. */
export function serviceCancellationHoldSql(customer:string,standing:string,at:string) {
  return `EXISTS(SELECT 1 FROM console_records r JOIN json_each(json_extract(r.body,'$.cancellation_candidates')) c
    WHERE r.kind='crm-care' AND json_extract(r.body,'$.service_kind')='cancel_request'
      AND json_extract(r.body,'$.customer')=${customer} AND json_extract(c.value,'$.standing_id')=${standing}
      AND julianday(json_extract(r.body,'$.cancellation_requested_at'))<=julianday(${at}))`;
}

/** A successful authenticated transaction observed after a timely cancellation
 * request is evidence requiring reconciliation, not authority to silently
 * re-enroll, refund or charge. A missing timestamp is explicitly uncertain. */
export async function cancellationChargeConflict(db:D1Database, input:{customerId:string;standingId:string;firstOrderId:string;
  transactionId:string;amountAgorot:number;chargedAt:string;confirmedAt:string;now:string}) {
  const row=await db.prepare(`SELECT r.id FROM console_records r
    JOIN json_each(json_extract(r.body,'$.cancellation_candidates')) c
    WHERE r.kind='crm-care' AND json_extract(r.body,'$.service_kind')='cancel_request'
      AND json_extract(r.body,'$.customer')=? AND json_extract(c.value,'$.standing_id')=?
      AND julianday(json_extract(r.body,'$.cancellation_requested_at'))<=julianday(?)
    ORDER BY r.created_at LIMIT 1`).bind(input.customerId,input.standingId,input.chargedAt).first<{id:string}>();
  if(!row)return false;
  const id=(await sha256Hex("cancellation_charge_review:"+input.standingId+":"+input.transactionId)).slice(0,32);
  const msg=`נמצא חיוב ${input.amountAgorot/100} ש״ח (עסקה ${input.transactionId}) ${input.confirmedAt?"אחרי":"ללא מועד עסקה מאומת, ייתכן אחרי"} בקשת ביטול. יש לאמת מועד, היקף וסטטוס ההוראה מול הסולק ולטפל בזיכוי אם נדרש. אין לבצע חיוב נוסף.`;
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)").bind(id,input.firstOrderId,"service_cancellation_charge_review",msg,input.now),
    db.prepare(`UPDATE console_records SET body=json_set(body,'$.billing_status','charge_reconciliation_required'),updated_at=?
      WHERE kind='crm-care' AND id=?`).bind(input.now,row.id)
  ]);
  return true;
}

/** Record the existing cancellation endpoint's acknowledged provider result.
 * Never marks a request processed merely because a human closed a task. */
export async function acknowledgeServiceCancellation(db:D1Database,customerId:string,standingId:string,at:string) {
  await db.prepare(`UPDATE console_records AS r SET body=json_set(body,'$.billing_status','provider_cancellation_acknowledged','$.provider_cancelled_at',?),updated_at=?
    WHERE kind='crm-care' AND json_extract(body,'$.service_kind')='cancel_request' AND json_extract(body,'$.customer')=?
      AND json_extract(body,'$.billing_status')='pending_provider_confirmation'
      AND EXISTS(SELECT 1 FROM json_each(json_extract(r.body,'$.cancellation_candidates')) c WHERE json_extract(c.value,'$.standing_id')=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(json_extract(r.body,'$.cancellation_candidates')) c
        WHERE NOT EXISTS(SELECT 1 FROM standing_orders o WHERE o.id=json_extract(c.value,'$.standing_id') AND o.customer_id=? AND o.state='cancelled'))`)
  .bind(at,at,customerId,standingId,customerId).run();
}
