import { type Env, nowIso } from "./env";
import { visiblePhone } from "./phone";
import { qaCustomerSql } from "./qa-customers";

const kind = "phone-payment-refusal-voice";
const serviceText = "כדי להזין את הכרטיס מחדש, חייגו לקו ספיקול: אפס שבע שש, חמש שש שבע, שלוש חמש שבע חמש. בתפריט הראשי הקישו שלוש, לחבילות ומנויים.";

export async function notifyPhonePaymentRefusal(env: Env, orderId: string, wrongNumber = false) {
  if (!env.TLIVR_SYSTEM_API_KEY) return;
  const at = nowIso();
  const caller = "coalesce(json_extract(ctx.body,'$.card_entry_caller'),e.phone,p.phone,c.primary_phone)";
  const recipient = await env.DB.prepare(`INSERT OR IGNORE INTO console_records(kind,id,body,created_at,updated_at)
    SELECT ?1,o.id,json_object('status','dispatching','phone',${caller}),?3,?3
    FROM payment_orders o
    JOIN customers c ON c.id=o.customer_id
    LEFT JOIN phone_keva_enrollments e ON e.order_id=o.id
    LEFT JOIN customer_phones p ON p.customer_id=o.customer_id
    LEFT JOIN console_settings ctx ON ctx.id='ivr:payments:'||o.call_id
    WHERE o.id=?2 AND o.channel='phone' AND o.state='failed'
      AND o.transaction_id IS NULL AND o.receipt_id IS NULL AND o.created_at>=?4
      AND c.status NOT IN ('closed','suspended') AND NOT ${qaCustomerSql("o.customer_id")}
      AND ${caller} GLOB '0[2345789][0-9]*'
      AND ${caller}<>?5
      AND NOT EXISTS (SELECT 1 FROM standing_orders s WHERE s.first_order_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=o.id
        AND (f.state<>'declined' OR f.transaction_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM payment_issues i WHERE i.order_id=o.id AND i.kind='phone_keva_delete_failed')
      AND NOT (EXISTS (SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=o.id)
        AND NOT EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=o.id AND f.state='declined'))
      AND NOT EXISTS (SELECT 1 FROM payment_orders later WHERE later.customer_id=o.customer_id
        AND later.id<>o.id AND later.created_at>=o.created_at AND later.state<>'cancelled')
      AND NOT EXISTS (SELECT 1 FROM sales_receipts r WHERE r.customer_id=o.customer_id
        AND r.created_at>=o.created_at AND r.product='school' AND r.amount_ils>0)
    RETURNING json_extract(body,'$.phone') AS phone`)
    .bind(kind, orderId, at, new Date(Date.now() - 60 * 60 * 1000).toISOString(), env.QA_PHONE_TRIAL_CALLER ?? "")
    .first<{ phone: string }>();
  if (!recipient) return;
  const phone = visiblePhone(recipient.phone);
  const result = { status: "unconfirmed", campaign_id: null as string | null };
  if (phone && /^(?:0[57][0-9]{8}|0[23489][0-9]{7})$/.test(phone) && phone !== "0765673575") {
    try {
      const response = await fetch("https://api.tlivr.com/campaignApi.php", {
        method: "POST",
        headers: { "User-Agent": "speakcall-callbacks/1.0", "Content-Type": "application/json", Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          action: "campaignRun", apiKey: env.TLIVR_SYSTEM_API_KEY, phones: [phone], title: "ספיקול – הודעת שירות",
          externalID: "payment-refusal-" + orderId, dialRetries: 1, betweenRetries: 5, reasonableHours: "no",
          audioText: "שלום, כאן ספיקול. " + (wrongNumber ? "מספר כרטיס האשראי שהוקש לא היה תקין" : "התשלום בכרטיס לא אושר")
            + ", ולא בוצע חיוב. " + serviceText,
        }),
      });
      const data = await response.json() as Record<string, unknown> | null;
      if (response.ok && data?.status === "OK" && String(data.errorCode) === "0" && /^[0-9]+$/.test(String(data.campaignId))) {
        result.status = "submitted";
        result.campaign_id = String(data.campaignId);
      } else result.status = "rejected";
    } catch {
      // Acceptance is unknown on a timeout; never submit this call again.
    }
  } else result.status = "invalid_phone";
  await env.DB.prepare("UPDATE console_records SET body=?,updated_at=? WHERE kind=? AND id=?")
    .bind(JSON.stringify(result), nowIso(), kind, orderId).run();
}
