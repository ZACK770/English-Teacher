import { nowIso } from "./env";

export const START_PACKAGE = "school-step";
export const START_INTRO_PRICE = 25;
export const START_RENEWAL_PRICE = 59;
export const START_MINUTES = 180;
export const START_INTRO_CAP = 50;

// Includes actual historical paid school subscriptions, but not free trials or top-ups.
const alreadyPaid = `(
  EXISTS (SELECT 1 FROM payment_orders p WHERE p.customer_id=?1 AND p.state='paid'
    AND json_extract(p.snapshot,'$.product')='school' AND (p.subscription_id IS NOT NULL OR json_extract(p.snapshot,'$.billing')='monthly' OR json_extract(p.snapshot,'$.duration_months') IN (6,12)))
  OR EXISTS (SELECT 1 FROM sales_receipts r JOIN subscriptions s ON s.id=r.subscription_id WHERE r.customer_id=?1 AND r.product='school' AND r.amount_ils>0)
)`;
const pending = `(
  EXISTS (SELECT 1 FROM start_intro_quotes WHERE customer_id=?1 AND state='reserved')
  OR EXISTS (SELECT 1 FROM standing_orders WHERE customer_id=?1 AND state IN ('pending','active','past_due'))
  OR EXISTS (SELECT 1 FROM subscriptions WHERE customer_id=?1 AND status IN ('active','paused','past_due'))
  OR EXISTS (SELECT 1 FROM payment_orders p WHERE p.customer_id=?1 AND json_extract(p.snapshot,'$.billing')='monthly'
    AND (p.state IN ('selected','issued','awaiting_settlement') OR (p.state='failed' AND (
      EXISTS(SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=p.id AND f.state<>'declined')
      OR EXISTS(SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=p.id
        AND NOT EXISTS(SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=p.id AND f.state='declined'))
      OR EXISTS(SELECT 1 FROM payment_issues i WHERE i.order_id=p.id AND i.kind='phone_keva_delete_failed' AND i.status='open')
    ))))
)`;
// A verified abandoned release permits retry, but late provider evidence is
// still possible; retain that customer's original cohort slot rather than sell
// it to a 51st person. A retry may reuse the same customer's slot.
const retained = "EXISTS(SELECT 1 FROM start_intro_quotes WHERE customer_id=?1 AND intro=1 AND state='retained')";
const used = "(SELECT COUNT(DISTINCT customer_id) FROM start_intro_quotes WHERE intro=1 AND state IN ('paid','reserved','retained'))";

/** Explicit rollback toggle. Schema installation leaves the cohort closed until deliberate activation. */
export async function startIntroEnabled(db:D1Database) {
  return !!await db.prepare("SELECT 1 FROM start_intro_policy WHERE id=1 AND enabled=1").first();
}

export async function startIntroEffectiveAt(db:D1Database) {
  return (await db.prepare("SELECT effective_at FROM start_intro_policy WHERE id=1 AND enabled=1").first<{effective_at:string}>())?.effective_at ?? null;
}

export async function startIntroAvailability(db: D1Database, customerId: string) {
  if (!await startIntroEnabled(db)) return {available:false,remaining:0};
  const row = await db.prepare(`SELECT MAX(0,${START_INTRO_CAP}-${used}) AS remaining, NOT ${alreadyPaid} AND NOT ${pending} AS eligible, ${retained} AS retained`)
    .bind(customerId).first<{remaining:number;eligible:number;retained:number}>();
  const remaining = row?.remaining ?? 0;
  return { available: !!row?.eligible && (remaining > 0 || !!row?.retained) && !customerId.startsWith("anonymous-"), remaining };
}

/** Atomically choose an intro or regular Start quote and serialize both channels.
 * A missing row means an outstanding enrollment, not permission to charge 59. */
export async function cancelExpiredStartSelections(db:D1Database) {
  // Only expired selections never issued to the provider may be released.
  await db.prepare(`UPDATE payment_orders SET state='cancelled',updated_at=? WHERE state='selected' AND channel='phone' AND created_at<=?
    AND EXISTS(SELECT 1 FROM start_intro_quotes q WHERE q.order_id=payment_orders.id AND q.state='reserved')`)
    .bind(nowIso(),new Date(Date.now()-30*60_000).toISOString().replace("Z","+00:00")).run();
}

export async function claimStartQuote(db: D1Database, customerId: string, orderId: string, packageId = START_PACKAGE) {
  await cancelExpiredStartSelections(db);
  const result = await db.prepare(`INSERT INTO start_intro_quotes(order_id,customer_id,intro,state,created_at)
    SELECT ?2,?1,CASE WHEN ?4='school-step' AND NOT ${alreadyPaid} AND (${used}<${START_INTRO_CAP} OR ${retained}) THEN 1 ELSE 0 END,'reserved',?3
    WHERE NOT ${pending} AND EXISTS(SELECT 1 FROM start_intro_policy WHERE id=1 AND enabled=1) ON CONFLICT DO NOTHING RETURNING intro`).bind(customerId,orderId,nowIso(),packageId).first<{intro:number}>();
  return result ? { intro: result.intro === 1 } : null;
}

// The caller can only invoke this before the hosted intent or phone module is
// exposed. Never release a live/uncertain order just because a TTL elapsed.
export async function releaseUnexposedStartQuote(db:D1Database, orderId:string) {
  await db.prepare("UPDATE start_intro_quotes SET state='released' WHERE order_id=? AND state='reserved' AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE id=?)")
    .bind(orderId,orderId).run();
}

export async function releaseDeclinedStartQuote(db:D1Database, orderId:string) {
  await db.prepare(`UPDATE start_intro_quotes SET state='released' WHERE order_id=? AND state='reserved'
    AND EXISTS(SELECT 1 FROM payment_orders o JOIN phone_keva_first_charges f ON f.order_id=o.id
      WHERE o.id=start_intro_quotes.order_id AND o.state='failed' AND f.state='declined')
    AND NOT EXISTS (SELECT 1 FROM payment_issues i WHERE i.order_id=start_intro_quotes.order_id AND i.kind='phone_keva_delete_failed' AND i.status='open')`)
    .bind(orderId).run();
}

export function isStartIntroOrder(order:Record<string,any> | null | undefined) {
  if (!order || order.package_id!==START_PACKAGE || order.amount_agorot!==START_INTRO_PRICE*100) return false;
  const snapshot=JSON.parse(order.snapshot??"{}");
  return snapshot.start_intro===true && snapshot.price_ils===START_RENEWAL_PRICE && snapshot.minutes===START_MINUTES && snapshot.billing==="monthly";
}
