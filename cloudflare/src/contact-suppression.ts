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

/** No automatic opt-in or outbound confirmation. Both staff and caller
 * opt-out preserve incoming service/lessons and transactional payment notices. */
async function persistSuppression(env: Env, customer: string | null, phones: string[], actor: string) {
  const at = nowIso();
  await env.DB.batch([
    ...(customer ? [
      env.DB.prepare("INSERT OR IGNORE INTO contact_suppressions(kind,subject,requested_at,actor) VALUES ('customer',?,?,?)").bind(customer, at, actor),
      env.DB.prepare("UPDATE practice_reminders SET active=0,updated_at=? WHERE customer_id=? AND active=1").bind(at, customer),
    ] : []),
    ...phones.map(phone => env.DB.prepare("INSERT OR IGNORE INTO contact_suppressions(kind,subject,requested_at,actor) VALUES ('phone',?,?,?)").bind(phone, at, actor)),
    env.DB.prepare(`UPDATE callback_requests SET status='failed',last_error=?,next_attempt_at=NULL,updated_at=?
      WHERE status='queued' AND ${suppressedContactSql("callback_requests.phone")}`).bind(CONTACT_SUPPRESSED, at),
    env.DB.prepare(`UPDATE console_records AS offer SET body=json_set(body,'$.status','suppressed'),updated_at=?
      WHERE kind='sales-offers' AND json_extract(body,'$.status')='queued' AND ${suppressedContactSql("json_extract(offer.body,'$.phone')", "json_extract(offer.body,'$.customer_id')")}`).bind(at),
  ]);
  return { suppressed: true };
}


export async function suppressCustomerContact(env: Env, customer: string, actor: string) {
  return persistSuppression(env, customer, await customerPhones(env.DB, customer), actor);
}

/** Provider-authenticated, visible caller only; an unregistered number is sufficient.
 * Resolve ownership from the phone rather than trusting a previous call/customer ID. */
export async function suppressVerifiedCaller(env: Env, caller: string) {
  const phone = visiblePhone(caller);
  if (!phone) throw new Error("Visible caller required");
  const owner = await env.DB.prepare(contactOwnerSql("?1")).bind(phone).first<{id: string}>();
  const customer = owner?.id ?? null;
  const aliases = customer ? await customerPhones(env.DB, customer) : [];
  await persistSuppression(env, customer, [...new Set([phone, ...aliases])], "ivr-opt-out");
  return { customer };
}

export const CONTACT_OPTOUT_PROMPT = "להסרה משיחות וצינתוקים שיווקיים, הקישו 9.";
export const CONTACT_OPTOUT_CONFIRMATION = "המספר שלכם הוסר משיחות וצינתוקים שיווקיים. תודה ולהתראות.";
export const contactOptOutConfirmation = () => [
  { type: "simpleMessage", files: [{ text: CONTACT_OPTOUT_CONFIRMATION }] },
  { type: "hangup" },
];


// Bulk preflight uses the identical owner precedence as suppressedContactSql,
// but scans legacy JSON owner rows once per pasted list instead of per number.
export async function eligibleMarketingPhones(db: D1Database, phones: readonly string[]): Promise<string[]> {
  if (!phones.length) return [];
  const { results } = await db.prepare(`WITH candidates AS MATERIALIZED (
    SELECT value AS phone,CAST(key AS INTEGER) AS ord FROM json_each(?1)
  ), owners AS (
    SELECT cp.phone,cp.customer_id AS id,0 AS priority FROM customer_phones cp JOIN candidates c ON c.phone=cp.phone
    UNION ALL SELECT p.primary_phone,p.id,1 FROM customers p JOIN candidates c ON c.phone=p.primary_phone
    UNION ALL SELECT json_extract(r.body,'$.phone'),r.id,2 FROM console_records r JOIN candidates c ON c.phone=json_extract(r.body,'$.phone') WHERE r.kind='customers'
    UNION ALL SELECT json_extract(r.body,'$.phone'),json_extract(r.body,'$.customer_id'),3 FROM console_records r JOIN candidates c ON c.phone=json_extract(r.body,'$.phone') WHERE r.kind='learner-phone-links'
  ), ranked AS (
    SELECT phone,id,ROW_NUMBER() OVER (PARTITION BY phone ORDER BY priority,id) AS rank FROM owners
  )
  SELECT c.phone FROM candidates c
  WHERE NOT EXISTS (SELECT 1 FROM contact_suppressions opt WHERE opt.kind='phone' AND opt.subject=c.phone)
  AND NOT EXISTS (SELECT 1 FROM ranked o JOIN contact_suppressions opt
    ON opt.kind='customer' AND opt.subject=o.id WHERE o.phone=c.phone AND o.rank=1)
  ORDER BY c.ord`).bind(JSON.stringify(phones)).all<{ phone: string }>();
  return results.map(row => row.phone);
}
