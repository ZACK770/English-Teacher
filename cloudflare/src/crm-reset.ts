import { type Env, HttpError, sha256Hex } from "./env";
import { visiblePhone } from "./phone";
import { drainRecordingDeletions } from "./recordings";
import { BusinessStore } from "./business";
import { yiddishMaterialsKind, yiddishPreferencesKey } from "./yiddish-lesson";

type Row = Record<string, any>;
type Removal = { table: string; where: string; args: unknown[] };
export const storedPhoneDigits = "replace(replace(replace(replace(replace(phone,'+',''),'-',''),' ',''),'(',''),')','')";

async function requireIdleTrialCustomer(db: D1Database, id: string, calls: string) {
  const checks: [string, unknown[], string][] = [
    ["SELECT 1 FROM payment_orders WHERE customer_id=? AND state IN ('issued','awaiting_settlement') LIMIT 1", [id], "לא ניתן לאפס לקוח עם תשלום הממתין לסליקה."],
    ["SELECT 1 FROM active_calls WHERE call_id IN (SELECT value FROM json_each(?)) AND lease_expires_at>? LIMIT 1", [calls, Date.now() / 1000], "לא ניתן לאפס לקוח במהלך שיחה פעילה."],
    ["SELECT 1 FROM usage_allocations WHERE customer_id=? AND billed_seconds IS NULL LIMIT 1", [id], "לא ניתן לאפס לקוח עם שיחה פעילה או ממתינה."],
  ];
  for (const [query, args, message] of checks) if (await db.prepare(query).bind(...args).first()) throw new HttpError(409, message);
}

export const TRIAL_USAGE_FILTER = "customer_id=? AND receipt_id IS NULL AND billed_seconds IS NOT NULL AND product IN ('school-opening','school')";

export function trialResetStatements(db: D1Database, id: string, actor: string, at: string) {
  const filter = TRIAL_USAGE_FILTER;
  return [
    db.prepare(`INSERT INTO console_audit(action,entity_id,created_at) SELECT json_object('action','crm_trial_reset','actor',?,'deleted_rows',COUNT(*),'freed_seconds',COALESCE(SUM(COALESCE(billed_seconds,reserved_seconds)),0)),?,? FROM usage_allocations WHERE ${filter}`).bind(actor, id, at, id),
    db.prepare(`DELETE FROM usage_allocations WHERE ${filter} RETURNING COALESCE(billed_seconds,reserved_seconds) AS seconds`).bind(id),
  ];
}

export async function resetTrial(db: D1Database, id: string, actor: string, apply = true) {
  const exists = await db.prepare("SELECT id FROM customers WHERE id=? UNION SELECT id FROM console_records WHERE kind='customers' AND id=?").bind(id, id).first();
  if (!exists) throw new HttpError(404, "הלקוח לא נמצא");
  const queries = [
    "SELECT call_id FROM call_customers WHERE customer_id=?",
    "SELECT call_id FROM usage_allocations WHERE customer_id=?",
    "SELECT call_id FROM sessions WHERE student_id=?",
    "SELECT call_id FROM payment_orders WHERE customer_id=?",
    "SELECT call_id FROM learning_lessons WHERE customer_id=?",
    "SELECT last_call_id AS call_id FROM navigation_trips WHERE customer_id=? AND last_call_id IS NOT NULL",
    "SELECT json_extract(body,'$.call_id') AS call_id FROM console_records WHERE kind IN ('ivr-events','ad-entries','sales-followups') AND json_extract(body,'$.customer_id')=? AND json_extract(body,'$.call_id') IS NOT NULL",
  ];
  const calls = await Promise.all(queries.map(query => db.prepare(query).bind(id).all<{ call_id: string }>()));
  const ids = [...new Set(calls.flatMap(result => result.results.flatMap(r => r.call_id ? [r.call_id, r.call_id.split('~')[0]] : [])))];
  await requireIdleTrialCustomer(db, id, JSON.stringify(ids));
  if (!apply) {
    const totals = await db.prepare(`SELECT COUNT(*) AS deleted_rows, COALESCE(SUM(COALESCE(billed_seconds,reserved_seconds)),0) AS freed_seconds FROM usage_allocations WHERE ${TRIAL_USAGE_FILTER}`).bind(id).first();
    return { dry_run: true, ...totals };
  }
  const result = await db.batch<{ seconds: number }>(trialResetStatements(db, id, actor, new Date().toISOString()));
  const rows = result[1].results;
  return { deleted_rows: rows.length, freed_seconds: rows.reduce((sum, row) => sum + Number(row.seconds), 0), allowance: await new BusinessStore(db).accessSummary(id) };
}

export async function resetCustomer(request: Request, env: Env, person: Row, actor?: { role: string; username: string }) {
  try { return await performReset(request, env, person, actor); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    console.error("crm_customer_reset_failed", error);
    throw new HttpError(500, "מחיקת הלקוח נכשלה עקב שגיאת שרת. נסו שוב או פנו לתמיכה.");
  }
}

async function performReset(request: Request, env: Env, person: Row, actor?: { role: string; username: string }) {
  if (actor?.role !== "owner") throw new HttpError(403, "רק בעל החשבון רשאי למחוק לקוח");
  const body = await request.json().catch(() => null) as { confirm?: unknown } | null;
  if (body?.confirm !== (person.phone || person.id)) throw new HttpError(400, "האישור אינו תואם. יש להקליד את הטלפון או את מזהה הלקוח כפי שמוצג בכרטיס.");
  return eraseCustomer(env, person, actor.username);
}

export function testCustomerPendingPayment(db: D1Database, id: string) {
  return db.prepare(`SELECT 1 FROM payment_orders o WHERE o.customer_id=?
    AND o.state IN ('issued','awaiting_settlement') AND NOT (
      o.state='issued' AND o.channel='phone' AND COALESCE(json_extract(o.snapshot,'$.billing'),'')='one_time'
      AND julianday(o.updated_at) < julianday('now','-24 hours')
      AND o.confirmation='' AND o.transaction_id IS NULL AND o.receipt_id IS NULL AND o.provider_ref IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_issues i WHERE i.order_id=o.id AND i.status='open')
      AND NOT EXISTS (SELECT 1 FROM phone_keva_enrollments e WHERE e.order_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=o.id)
    ) LIMIT 1`).bind(id).first();
}

export function eraseTestCustomer(env: Env, person: { id: string; phone: string }, actor: string, callId?: string) {
  return eraseCustomer(env, person, actor, { callId });
}

async function eraseCustomer(env: Env, person: Row, actor: string, testReset?: { callId?: string }) {
  const id = person.id;
  const resetCallId = testReset?.callId;
  const rows = async (query: string, ...args: unknown[]) => (await env.DB.prepare(query).bind(...args).all<Row>()).results;
  const combine = async (queries: [string, ...unknown[]][]) => (await Promise.all(queries.map(([query, ...args]) => rows(query, ...args)))).flat();
  if ((await rows("SELECT 1 FROM subscription_members m JOIN subscriptions s ON s.id=m.subscription_id WHERE m.customer_id=? AND m.removed_at IS NULL AND s.customer_id<>? LIMIT 1", id, id)).length) throw new HttpError(409, "יש להסיר את הלקוח מהמנוי המשפחתי תחילה");
  if (testReset ? await testCustomerPendingPayment(env.DB, id) : (await rows("SELECT 1 FROM payment_orders WHERE customer_id=? AND state IN ('issued','awaiting_settlement') LIMIT 1", id)).length) {
    throw new HttpError(409, "לא ניתן למחוק לקוח עם תשלום הממתין לסליקה. יש להמתין להשלמת התשלום או לביטולו.");
  }
  const callRows = await combine([
    ["SELECT call_id FROM call_customers WHERE customer_id=?", id],
    ["SELECT call_id FROM sessions WHERE student_id=?", id],
    ["SELECT call_id FROM usage_allocations WHERE customer_id=?", id],
    ["SELECT call_id FROM payment_orders WHERE customer_id=?", id],
    ["SELECT call_id FROM learning_lessons WHERE customer_id=?", id],
    ["SELECT last_call_id AS call_id FROM navigation_trips WHERE customer_id=?", id],
    ["SELECT json_extract(body,'$.call_id') AS call_id FROM console_records WHERE kind IN ('ivr-events','ad-entries','sales-followups','sales-offers') AND json_extract(body,'$.customer_id')=?", id],
  ]);
  const callIds = [...new Set([...callRows.flatMap(r => r.call_id ? [r.call_id, r.call_id.split("~")[0]] : []), ...(resetCallId ? [resetCallId] : [])])];
  const calls = JSON.stringify(callIds);
  if (testReset && (await combine([
    ["SELECT 1 FROM call_customers WHERE customer_id<>? AND call_id IN (SELECT value FROM json_each(?)) LIMIT 1", id, calls],
    ["SELECT 1 FROM sessions WHERE student_id<>? AND call_id IN (SELECT value FROM json_each(?)) LIMIT 1", id, calls],
    ["SELECT 1 FROM call_recordings WHERE customer_id<>? AND call_id IN (SELECT value FROM json_each(?)) LIMIT 1", id, calls],
  ])).length) throw new HttpError(409, "האיפוס נעצר כי נמצאה שיחה המקושרת גם ללקוח נוסף.");
  const recent = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  if (!testReset && (await combine([
    ["SELECT 1 FROM sessions WHERE student_id=? AND (julianday(started_at)>=julianday(?) OR julianday(ended_at)>=julianday(?)) LIMIT 1", id, recent, recent],
    ["SELECT 1 FROM call_customers WHERE customer_id=? AND julianday(created_at)>=julianday(?) LIMIT 1", id, recent],
    ["SELECT 1 FROM console_records WHERE kind IN ('ivr-events','ad-entries') AND (json_extract(body,'$.customer_id')=? OR json_extract(body,'$.call_id') IN (SELECT value FROM json_each(?))) AND (julianday(json_extract(body,'$.at'))>=julianday(?) OR julianday(created_at)>=julianday(?)) LIMIT 1", id, calls, recent, recent],
  ])).length) throw new HttpError(409, "לא ניתן למחוק לקוח שהייתה לו פעילות בעשר הדקות האחרונות. יש להמתין ולנסות שוב.");
  if ((await rows("SELECT 1 FROM active_calls WHERE call_id IN (SELECT value FROM json_each(?)) AND lease_expires_at>? LIMIT 1", calls, Date.now() / 1000)).length) throw new HttpError(409, "לא ניתן למחוק לקוח במהלך שיחה פעילה. יש לסיים את השיחה ולנסות שוב.");
  const subs = JSON.stringify((await rows("SELECT id FROM subscriptions WHERE customer_id=?", id)).map(r => r.id));
  const inSubs = "IN (SELECT value FROM json_each(?))";
  const blockedStandingStates = testReset ? "'active','past_due','pending','paused'" : "'active','past_due'";
  if ((await rows(`SELECT 1 FROM standing_orders WHERE (customer_id=? OR entitlement_id ${inSubs}) AND state<>'cancelled' AND (state IN (${blockedStandingStates}) OR COALESCE(keva_id,'')<>'') LIMIT 1`, id, subs)).length ||
      (!testReset && (await rows("SELECT 1 FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.customer_id=? AND s.status IN ('active','paused','past_due') AND p.billing IN ('monthly','yearly') LIMIT 1", id)).length)) {
    throw new HttpError(409, "לא ניתן למחוק לקוח עם הוראת קבע או מנוי מתחדש פעיל. יש לבטל תחילה את החיוב אצל ספק התשלום.");
  }
  const phoneRows = await combine([
    ["SELECT phone FROM customer_phones WHERE customer_id=?", id],
    ["SELECT primary_phone AS phone FROM customers WHERE id=?", id],
    ["SELECT json_extract(body,'$.phone') AS phone FROM console_records WHERE (kind='customers' AND id=?) OR (kind='learner-phone-links' AND json_extract(body,'$.customer_id')=?)", id, id],
  ]);
  const otherPhones = await combine([
    ["SELECT phone FROM customer_phones WHERE customer_id<>?", id],
    ["SELECT primary_phone AS phone FROM customers WHERE id<>?", id],
  ]);
  const conflicting = new Set(otherPhones.map(r => r.phone && visiblePhone(r.phone)).filter(Boolean));
  const phones = [...new Set([...(testReset ? [] : phoneRows.map(r => r.phone)), person.phone].filter(Boolean).map(p => visiblePhone(p)).filter(p => p && !conflicting.has(p)))];
  const hashes = await Promise.all(phones.map(p => sha256Hex(p!)));
  const phoneJson = JSON.stringify([...new Set([...phoneRows.map(r => r.phone).filter(p => p && phones.includes(visiblePhone(p))), ...phones, ...phones.filter(p => p!.startsWith("0")).flatMap(p => ["+972" + p!.slice(1), "972" + p!.slice(1)])].filter(Boolean))]);
  const conflictingJson = JSON.stringify([...otherPhones.map(r => r.phone), ...conflicting, ...[...conflicting].filter(p => p!.startsWith("0")).flatMap(p => ["+972" + p!.slice(1), "972" + p!.slice(1)])].filter(Boolean));
  const hashJson = JSON.stringify(hashes), linkIds = JSON.stringify(hashes.map(h => h.slice(0, 24)));
  const orders = JSON.stringify((await rows("SELECT id FROM payment_orders WHERE customer_id=?", id)).map(r => r.id));
  const receipts = JSON.stringify((await rows("SELECT id FROM sales_receipts WHERE customer_id=?", id)).map(r => r.id));
  const callerMatch = "caller_key IN (SELECT value FROM json_each(?))";
  const voicemailFilter = `customer_id=? OR (${callerMatch}${testReset ? " AND COALESCE(customer_id,'')=''" : ""})`;
  const voicemails = await rows(`SELECT id,audio_ready FROM ivr_voicemails WHERE ${voicemailFilter}`, id, hashJson);
  const removals: Removal[] = [];
  const recordings = await rows("SELECT r2_key FROM call_recordings WHERE customer_id=? OR call_id IN (SELECT value FROM json_each(?))", id, calls);
  const remove = (table: string, where: string, ...args: unknown[]) => removals.push({ table, where, args });
  for (const table of ["learning_results", "learning_exposures", "learning_batches", "learning_lessons", "learning_targets"]) remove(table, "customer_id=?", id);
  for (const table of ["practice_reminder_events", "practice_reminders", "practice_days"]) remove(table, "customer_id=?", id);
  remove("payment_issues", "order_id IN (SELECT value FROM json_each(?))", orders);
  for (const table of ["phone_keva_first_charges", "phone_keva_enrollments"]) remove(table, "order_id IN (SELECT value FROM json_each(?))", orders);
  remove("installment_grants", "order_id IN (SELECT value FROM json_each(?)) OR receipt_id IN (SELECT value FROM json_each(?))", orders, receipts);
  for (const table of ["subscription_renewals", "subscription_billing_locks"]) remove(table, `subscription_id ${inSubs}`, subs);
  remove("subscription_members", `customer_id=? OR subscription_id ${inSubs}`, id, subs);
  remove("usage_allocations", "customer_id=? AND NOT EXISTS (SELECT 1 FROM sales_receipts r WHERE r.id=usage_allocations.receipt_id AND r.customer_id<>?)", id, id);
  for (const table of ["invoices", "standing_orders", "payment_orders", "sales_receipts", "portal_tokens", "app_login_codes", "app_sessions", "customer_settings", "navigation_assignments", "navigation_destinations", "navigation_trips"]) remove(table, "customer_id=?", id);
  if (testReset) {
    remove("nedarim_kevas", `customer_id=? OR (customer_id IS NULL AND ${storedPhoneDigits} IN (SELECT value FROM json_each(?)))`, id, phoneJson);
    remove("content_safety_strikes", "customer_id=?", id);
    remove("content_safety_holds", "subject_id=?", id);
    for (const table of ["call_reviews", "call_review_phone"]) remove(table, "call_id IN (SELECT value FROM json_each(?))", calls);
  }
  remove("subscriptions", "customer_id=?", id);
  for (const table of ["active_calls", "conversation_turns", "diagnostic_events", "latency_events", "prompt_snapshots", "navigation_usage_events", "navigation_call_costs"]) remove(table, "call_id IN (SELECT value FROM json_each(?))", calls);
  remove("sessions", "student_id=?", id);
  remove("call_recordings", "customer_id=? OR call_id IN (SELECT value FROM json_each(?))", id, calls);
  remove("call_customers", "customer_id=?", id);
  remove("console_records", "kind='crm-care' AND json_extract(body,'$.customer')=?", id);
  if (testReset) remove("callback_requests", `phone NOT IN (SELECT value FROM json_each(?)) AND ${storedPhoneDigits} IN (SELECT value FROM json_each(?))`, conflictingJson, phoneJson);
  else remove("callback_requests", "phone NOT IN (SELECT value FROM json_each(?)) AND (phone IN (SELECT value FROM json_each(?)) OR id IN (SELECT json_extract(body,'$.callback_id') FROM console_records WHERE kind='sales-followups' AND json_extract(body,'$.customer_id')=?))", conflictingJson, phoneJson, id);
  remove("ivr_voicemails", voicemailFilter, id, hashJson);
  const attribution = "reference IN (SELECT reference FROM analytics_events WHERE customer_id=? AND reference IS NOT NULL) OR reference=? OR reference IN (SELECT value FROM json_each(?))";
  if (testReset) remove("analytics_attribution", `(${attribution}) AND NOT EXISTS (SELECT 1 FROM analytics_events e WHERE e.reference=analytics_attribution.reference AND e.customer_id IS NOT ?)`, id, id, orders, id);
  else remove("analytics_attribution", attribution, id, id, orders);
  remove("analytics_events", "customer_id=?", id);
  remove("console_settings", `id IN (?,?,?) OR id IN (SELECT 'ivr:'||value FROM json_each(?)) OR id IN (SELECT 'ivr:payments:'||value FROM json_each(?))
    OR id IN (SELECT 'ivr:subscription-cancel:'||value FROM json_each(?))
    OR ((id LIKE 'portal-auth:%' OR id LIKE 'portal-email:%' OR id LIKE 'voice-ticket:%') AND
      (json_extract(body,'$.customerId')=? OR json_extract(body,'$.linkCustomer')=? OR json_extract(body,'$.phone') IN (SELECT value FROM json_each(?)) OR (?<>'' AND json_extract(body,'$.email')=?)))`, "ivr:preferences:" + id, "ivr:" + yiddishPreferencesKey(id), "ivr:english-delivery:" + id, calls, calls, calls, id, id, phoneJson, person.email || "", person.email || "");
  remove("console_records", `(kind IN ('customers','learner-phone-links') AND id=?) OR kind IN (?,?,?)
    OR (kind IN ('enrollments','ivr-events','ad-entries','sales-followups','sales-offers','learner-phone-links') AND json_extract(body,'$.customer_id')=?)
    OR (kind='learner-phone-links' AND (id IN (SELECT value FROM json_each(?)) OR json_extract(body,'$.phone') IN (SELECT value FROM json_each(?))))`, id, "learner-teachers:" + id, "learner-materials:" + id, yiddishMaterialsKind(id), id, linkIds, phoneJson);
  remove("customer_phones", "customer_id=?", id);
  remove("customers", "id=?", id);

  // Preserve financial records belonging to other customers when removing an owned family plan.
  const detach = testReset ? [] : [
    ["invoices", "subscription_id"], ["sales_receipts", "subscription_id"], ["standing_orders", "entitlement_id"], ["payment_orders", "entitlement_id"],
  ].map(([table, column]) => env.DB.prepare(`UPDATE ${table} SET ${column}=NULL WHERE customer_id<>? AND ${column} ${inSubs}`).bind(id, subs));
  let argumentIndex = 0;
  const counts = removals.map(r => `'${r.table}',(SELECT COUNT(*) FROM ${r.table} WHERE ${r.where.replace(/\?/g, () => `json_extract((SELECT body FROM reset_args),'$[${argumentIndex++}]')`)})`).join(",");
  const result = await env.DB.batch([
    env.DB.prepare(`WITH reset_args AS (SELECT ? AS body) INSERT INTO console_audit(action,entity_id,created_at) SELECT json_object('action','crm_customer_reset','actor',?,'counts',json_object(${counts})),?,?`)
      .bind(JSON.stringify(removals.flatMap(r => r.args)), actor, id, new Date().toISOString()),
    ...detach,
    ...removals.map(r => env.DB.prepare(`DELETE FROM ${r.table} WHERE ${r.where}`).bind(...r.args)),
    env.DB.prepare("INSERT OR IGNORE INTO recording_deletions(r2_key,created_at) SELECT value,? FROM json_each(?)")
      .bind(new Date().toISOString(), JSON.stringify(recordings.map(r => r.r2_key))),
  ]);
  let r2Objects = 0;
  if (voicemails.length) {
    try {
      if (!env.VOICEMAIL_AUDIO) throw new Error("R2 unavailable");
      await env.VOICEMAIL_AUDIO.delete(voicemails.map(v => `voicemails/${v.id}.mp3`));
      r2Objects = voicemails.length;
    } catch { console.warn(JSON.stringify({ event: "crm_reset_audio_cleanup_failed", customer_id: id, voicemail_ids: voicemails.map(v => v.id) })); }
  }
  if (recordings.length) {
    r2Objects += await drainRecordingDeletions(env, recordings.map(r => r.r2_key)).catch(() => {
      console.warn("Recording deletion deferred");
      return 0;
    });
  }
  const deleted: Record<string, number> = {};
  removals.forEach((r, i) => { deleted[r.table] = (deleted[r.table] || 0) + Number(result[1 + detach.length + i].meta.changes || 0); });
  return Response.json({ id, deleted, r2_objects: r2Objects }, { headers: { "Cache-Control": "no-store" } });
}
