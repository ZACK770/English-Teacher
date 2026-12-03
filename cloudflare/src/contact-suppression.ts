import { type Env, nowIso } from "./env";
import { visiblePhone } from "./phone";

export const CONTACT_SUPPRESSED = "Customer requested no automated contact";

// Match the existing CRM's primary-number precedence over legacy aliases.
const contactOwnerSql = (phone: string) => `SELECT id FROM (
  SELECT customer_id AS id,0 AS priority FROM customer_phones WHERE phone=${phone}
  UNION SELECT id,1 AS priority FROM customers WHERE primary_phone=${phone}
  UNION SELECT id,2 AS priority FROM console_records WHERE kind='customers' AND json_extract(body,'$.phone')=${phone}
  UNION SELECT json_extract(body,'$.customer_id') AS id,3 AS priority FROM console_records
    WHERE kind='learner-phone-links' AND json_extract(body,'$.phone')=${phone}
) ORDER BY priority,id LIMIT 1`;

/** Expressions are fixed SQL supplied only by local code, never user input. */
export function suppressedContactSql(phone: string, customer?: string): string {
  return `(EXISTS (SELECT 1 FROM contact_suppressions opt WHERE opt.kind='phone' AND opt.subject=${phone})
    ${customer ? `OR EXISTS (SELECT 1 FROM contact_suppressions opt WHERE opt.kind='customer' AND opt.subject=${customer})` : ""}
    OR (${phone}<>'' AND EXISTS (SELECT 1 FROM contact_suppressions opt WHERE opt.kind='customer'
      AND opt.subject=(${contactOwnerSql(phone)}))))`;
}

/** Read failures propagate: automated outbound must fail closed. */
export async function isContactSuppressed(db: D1Database, phone: string, customer?: string): Promise<boolean> {
  return !!await db.prepare(`SELECT 1 WHERE ${suppressedContactSql("?1", "?2")}`).bind(visiblePhone(phone) || "", customer ?? "").first();
}

async function customerPhones(db: D1Database, customer: string): Promise<string[]> {
  const { results } = await db.prepare(`SELECT phone FROM customer_phones WHERE customer_id=?1
    UNION SELECT primary_phone AS phone FROM customers WHERE id=?1
    UNION SELECT json_extract(body,'$.phone') FROM console_records WHERE kind='customers' AND id=?1
    UNION SELECT json_extract(body,'$.phone') FROM console_records WHERE kind='learner-phone-links' AND json_extract(body,'$.customer_id')=?1`)
    .bind(customer).all<{ phone: string | null }>();
  const candidates = [...new Set(results.map(r => visiblePhone(r.phone || "")).filter((p): p is string => !!p))];
  const owned: string[] = [];
  for (const phone of candidates) {
    const owner = await db.prepare(contactOwnerSql("?1")).bind(phone).first<{id:string}>();
    if (!owner || owner.id === customer) owned.push(phone);
  }
  return owned;
}

export async function customerContactSuppressed(db: D1Database, customer: string): Promise<boolean> {
  return !!await db.prepare("SELECT 1 FROM contact_suppressions WHERE kind='customer' AND subject=?").bind(customer).first();
}

/** No automatic opt-in or outbound confirmation. This is a manual recorded
 * request; incoming service/lessons and payment notices remain available. */
export async function suppressCustomerContact(env: Env, customer: string, actor: string) {
  const phones = await customerPhones(env.DB, customer);
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO contact_suppressions(kind,subject,requested_at,actor) VALUES ('customer',?,?,?)").bind(customer, at, actor),
    env.DB.prepare("UPDATE practice_reminders SET active=0,updated_at=? WHERE customer_id=? AND active=1").bind(at, customer),
    ...phones.map(phone => env.DB.prepare("INSERT OR IGNORE INTO contact_suppressions(kind,subject,requested_at,actor) VALUES ('phone',?,?,?)").bind(phone, at, actor)),
    env.DB.prepare(`UPDATE callback_requests SET status='failed',last_error=?,next_attempt_at=NULL,updated_at=?
      WHERE status='queued' AND ${suppressedContactSql("callback_requests.phone")}`).bind(CONTACT_SUPPRESSED, at),
    env.DB.prepare(`UPDATE console_records AS offer SET body=json_set(body,'$.status','suppressed'),updated_at=?
      WHERE kind='sales-offers' AND json_extract(body,'$.status')='queued' AND ${suppressedContactSql("json_extract(offer.body,'$.phone')", "json_extract(offer.body,'$.customer_id')")}`).bind(at),
  ]);
  return { suppressed: true };
}
