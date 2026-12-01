import { BusinessStore } from "./business";
import { CheckoutStore } from "./checkout";
import { eraseTestCustomer, storedPhoneDigits, testCustomerPendingPayment } from "./crm-reset";
import { type Env, HttpError, nowIso, secureEqual, sha256Hex } from "./env";
import { manageKeva } from "./nedarim";
import type { IVRResponse } from "./pbx";
import { visiblePhone } from "./phone";

export const TEST_RESET_PHONE = "0527180504";
const recipient = "a0527698420@gmail.com";
const challengeKey = "ivr:test-caller-reset";
const confirmKey = "testResetConfirm";
export const TEST_RESET_CODE = "testResetCode";
const ttl = 5 * 60_000;
const nationalForms = [TEST_RESET_PHONE, "972" + TEST_RESET_PHONE.slice(1)];
const normalizedForms = [...nationalForms, "+972" + TEST_RESET_PHONE.slice(1)];
const sharedAccount = "האיפוס נעצר כי החשבון מקושר למספר נוסף או למנוי משותף.";
const kevaFailure = () => new HttpError(502, "לא הצלחנו לוודא שאין חיובים עתידיים בנדרים פלוס. האיפוס לא בוצע.");
const ends = (text: string): IVRResponse => [{ type: "simpleMessage", files: [{ text }] }, { type: "hangup" }];
const codePrompt = (): IVRResponse => ({
  type: "getDTMF", name: TEST_RESET_CODE, min: 8, max: 8, timeout: 60,
  skipKey: "#", skipValue: "CANCEL", confirmType: "no", maskLog: true, post: true,
  files: [{ text: "שלחנו קוד לכתובת המייל שלך. להזנת הקוד ואישור המחיקה הקישו את שמונה הספרות. לביטול הקישו סולמית." }],
});

async function activeTestKeva(env: Env, kevaId: string) {
  const detail = await manageKeva(env, { Action: "GetKevaId", KevaId: kevaId })
    .then(text => JSON.parse(text)).catch(() => { throw kevaFailure(); });
  if (detail?.Result === "Error" && detail.Message === "הוראה לא נמצאה") return false;
  if (String(detail?.KevaId) !== kevaId) throw kevaFailure();
  switch (String(detail.KevaStatus)) {
    case "2":
    case "3":
      return false;
    case "1":
      if (visiblePhone(String(detail.KevaPhone ?? "")) !== TEST_RESET_PHONE) throw new HttpError(409, sharedAccount);
      return true;
    default:
      throw kevaFailure();
  }
}

export async function resetTestCaller(env: Env, actor: string, source: { callId: string } | { customerId: string }) {
  const b = new BusinessStore(env.DB);
  const linkId = (await sha256Hex(TEST_RESET_PHONE)).slice(0, 24);
  const id = "tel-" + linkId;
  if ("customerId" in source && source.customerId !== id) throw new HttpError(403, "האיפוס זמין רק לחשבון הבדיקה.");
  const [account, phones, links, related, family] = await Promise.all([
    env.DB.prepare("SELECT primary_phone FROM customers WHERE id=?").bind(id).first<{ primary_phone: string }>(),
    env.DB.prepare("SELECT customer_id,phone FROM customer_phones WHERE customer_id=? OR phone IN (?,?,?)")
      .bind(id, ...normalizedForms).all<{ customer_id: string; phone: string }>(),
    env.DB.prepare(`SELECT 1 FROM console_records WHERE kind='learner-phone-links'
      AND (id=? OR json_extract(body,'$.customer_id')=? OR json_extract(body,'$.phone') IN (?,?,?)) LIMIT 1`)
      .bind(linkId, id, ...normalizedForms).first(),
    env.DB.prepare(`SELECT 1 FROM customers WHERE id<>? AND primary_phone IN (?,?,?) LIMIT 1`)
      .bind(id, ...normalizedForms).first(),
    env.DB.prepare(`SELECT 1 FROM subscription_members m JOIN subscriptions s ON s.id=m.subscription_id
      WHERE (s.customer_id=? AND m.customer_id<>?) OR (m.customer_id=? AND s.customer_id<>?) LIMIT 1`)
      .bind(id, id, id, id).first(),
  ]);
  if (related || links || family || phones.results.some(row => row.customer_id !== id || visiblePhone(row.phone) !== TEST_RESET_PHONE) ||
      (account && (visiblePhone(account.primary_phone ?? "") !== TEST_RESET_PHONE || await b.customerForPhone(TEST_RESET_PHONE) !== id))) {
    throw new HttpError(409, sharedAccount);
  }
  if (await env.DB.prepare(`WITH subs AS (SELECT id FROM subscriptions WHERE customer_id=?)
    SELECT 1 FROM invoices WHERE customer_id<>? AND subscription_id IN subs
    UNION ALL SELECT 1 FROM sales_receipts WHERE customer_id<>? AND subscription_id IN subs
    UNION ALL SELECT 1 FROM standing_orders WHERE customer_id<>? AND entitlement_id IN subs
    UNION ALL SELECT 1 FROM payment_orders WHERE customer_id<>? AND entitlement_id IN subs
    UNION ALL SELECT 1 FROM usage_allocations u JOIN sales_receipts r ON r.id=u.receipt_id
      WHERE (u.customer_id=? AND r.customer_id<>?) OR (r.customer_id=? AND u.customer_id<>?) LIMIT 1`)
    .bind(id, id, id, id, id, id, id, id, id).first()) throw new HttpError(409, sharedAccount);
  const payment = await testCustomerPendingPayment(env.DB, id);
  if (payment || await env.DB.prepare(`SELECT 1 FROM payment_orders o JOIN payment_issues i ON i.order_id=o.id
    WHERE o.customer_id=? AND i.status='open' AND i.kind IN ('phone_keva_delete_failed','phone_keva_charge_unknown') LIMIT 1`).bind(id).first()) {
    throw new HttpError(409, "עדיין יש תשלום שממתין לאימות. האיפוס לא בוצע.");
  }
  if (await env.DB.prepare(`SELECT 1 FROM usage_allocations WHERE customer_id=? AND billed_seconds IS NULL
    AND julianday(created_at)>julianday('now','-3 hours')
    UNION ALL SELECT 1 FROM active_calls a JOIN call_customers c USING(call_id) WHERE c.customer_id=? AND a.lease_expires_at>? LIMIT 1`)
    .bind(id, id, Date.now() / 1000).first()) {
    throw new HttpError(409, "יש שיעור פעיל. סיימו אותו ונסו שוב.");
  }
  const { results: standing } = await env.DB.prepare(`SELECT id,keva_id,entitlement_id FROM standing_orders
    WHERE customer_id=? AND state<>'cancelled' AND (state IN ('active','paused','past_due','pending') OR COALESCE(keva_id,'')<>'')`)
    .bind(id).all<{ id: string; keva_id: string | null; entitlement_id: string | null }>();
  const byKeva = new Map<string, string>();
  for (const order of standing) {
    if (!order.keva_id || await env.DB.prepare(`SELECT 1 FROM subscriptions WHERE id=? AND customer_id<>?
      LIMIT 1`).bind(order.entitlement_id, id).first()) {
      throw new HttpError(409, sharedAccount);
    }
    byKeva.set(order.keva_id, order.id);
  }
  const { results: cached } = await env.DB.prepare(`SELECT keva_id FROM nedarim_kevas WHERE enabled=1
    AND (customer_id=? OR ${storedPhoneDigits} IN (?,?))`).bind(id, ...nationalForms).all<{ keva_id: string }>();
  const activeKevas: string[] = [];
  const inactiveOrders: string[] = [];
  for (const kevaId of new Set([...byKeva.keys(), ...cached.map(row => row.keva_id)])) {
    const orderId = byKeva.get(kevaId);
    if (!/^\d{1,20}$/.test(kevaId)) throw kevaFailure();
    if (!await activeTestKeva(env, kevaId)) {
      if (orderId) inactiveOrders.push(orderId);
      continue;
    }
    if (await env.DB.prepare(`SELECT 1 FROM standing_orders WHERE keva_id=? AND customer_id<>?
      UNION ALL SELECT 1 FROM nedarim_kevas WHERE keva_id=? AND
        ((customer_id IS NOT NULL AND customer_id<>?) OR (phone<>'' AND ${storedPhoneDigits} NOT IN (?,?)))
      UNION ALL SELECT 1 FROM phone_keva_enrollments e JOIN payment_orders o ON o.id=e.order_id
        WHERE e.keva_id=? AND o.customer_id<>? LIMIT 1`)
      .bind(kevaId, id, kevaId, id, ...nationalForms, kevaId, id).first()) {
      throw new HttpError(409, sharedAccount);
    }
    activeKevas.push(kevaId);
  }
  const checkout = new CheckoutStore(b);
  for (const kevaId of activeKevas) {
    const orderId = byKeva.get(kevaId);
    try {
      if (orderId) await checkout.cancel(env, orderId, id);
      else if ((await manageKeva(env, { Action: "DeleteKeva", KevaId: kevaId })).trim() !== "OK") throw kevaFailure();
    } catch { throw kevaFailure(); }
  }
  if (inactiveOrders.length) {
    const now = nowIso();
    await env.DB.prepare(`UPDATE standing_orders SET state='cancelled',cancelled_at=?,updated_at=?
      WHERE customer_id=? AND id IN (SELECT value FROM json_each(?))`).bind(now, now, id, JSON.stringify(inactiveOrders)).run();
  }
  return eraseTestCustomer(env, { id, phone: TEST_RESET_PHONE }, actor, "callId" in source ? source.callId : undefined);
}

export async function testCallerResetResponse(p: Record<string, string>, env: Env, callId: string): Promise<IVRResponse> {
  if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
  const db = env.DB;
  const back = { type: "goTo", goTo: "/2", removeParams: ["isaacOptions", confirmKey, TEST_RESET_CODE] };
  const action = p[confirmKey];
  const code = p[TEST_RESET_CODE];
  if (["0", "ERROR"].includes(action) || code === "CANCEL") {
    await db.prepare("DELETE FROM console_settings WHERE id=? AND json_extract(body,'$.callId')=? AND json_extract(body,'$.used')=0")
      .bind(challengeKey, callId).run();
    return back;
  }
  if (action !== "1") return {
    type: "simpleMenu", name: confirmKey, enabledKeys: "0,1", times: 1, timeout: 15, errorReturn: "ERROR", post: true,
    files: [{ text: "איפוס זה יבטל חיובים עתידיים של מנויי הבדיקה וימחק את החשבון, הגישה והיסטוריית הלימוד שלך בספיקול. לא יינתן החזר. לקבלת קוד אישור במייל הקישו 1, לחזרה הקישו 0." }],
  };
  if (code === undefined) {
    const now = Date.now();
    const current = await db.prepare("SELECT body FROM console_settings WHERE id=? AND json_extract(body,'$.expires')>?")
      .bind(challengeKey, now).first<{ body: string }>();
    if (current) {
      const state = JSON.parse(current.body);
      return state.callId === callId && !state.used ? codePrompt() : ends("כבר ביקשת קוד לאחרונה. נסו שוב בעוד חמש דקות.");
    }
    if (!env.PORTAL_EMAIL) return ends("שליחת קוד האישור אינה זמינה כרגע. האיפוס לא בוצע.");
    const hour = nowIso().slice(0, 13);
    if (!await new BusinessStore(db).consumeMonthlyQuota("portal-email:test-caller-reset:" + hour, 4)) {
      return ends("נשלחו יותר מדי קודים בשעה זו. נסו שוב מאוחר יותר.");
    }
    const value = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000).padStart(8, "0");
    const body = JSON.stringify({ callId, hash: await sha256Hex(callId + ":" + value), attempts: 0, used: 0, expires: now + ttl });
    const saved = await db.prepare(`INSERT INTO console_settings(id,body) VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET body=excluded.body
      WHERE json_extract(console_settings.body,'$.expires')<=? RETURNING id`)
      .bind(challengeKey, body, now).first();
    if (!saved) return ends("כבר ביקשת קוד לאחרונה. נסו שוב בעוד חמש דקות.");
    try {
      await env.PORTAL_EMAIL.send({
        from: "noreply@speakcall.app", to: recipient, subject: "קוד לאיפוס חשבון הבדיקה בספיקול",
        text: `הקוד לאישור מחיקת החשבון וביטול הוראות הקבע הוא ${value}. הקוד תקף לחמש דקות ולשיחה שבה התבקש בלבד. אין להעביר אותו לאחרים.`,
      });
    } catch {
      await db.prepare("DELETE FROM console_settings WHERE id=? AND body=?").bind(challengeKey, body).run();
      return ends("לא הצלחנו לשלוח את הקוד. האיפוס לא בוצע.");
    }
    return codePrompt();
  }
  if (!/^\d{8}$/.test(code)) return ends("לא התקבל קוד תקין. האיפוס לא בוצע.");
  const now = Date.now();
  const challenge = await db.prepare(`UPDATE console_settings SET body=json_set(body,'$.attempts',json_extract(body,'$.attempts')+1)
    WHERE id=? AND json_extract(body,'$.callId')=? AND json_extract(body,'$.expires')>?
    AND json_extract(body,'$.used')=0 AND json_extract(body,'$.attempts')<3 RETURNING body`)
    .bind(challengeKey, callId, now).first<{ body: string }>();
  if (!challenge) return ends("הקוד פג או שכבר שימש. האיפוס לא בוצע.");
  const state = JSON.parse(challenge.body);
  if (!secureEqual(await sha256Hex(callId + ":" + code), state.hash)) {
    if (state.attempts >= 3) return ends("נוצלו כל ניסיונות האימות. האיפוס לא בוצע.");
    return { ...codePrompt(), files: [{ text: "הקוד אינו נכון. נסו שוב, או הקישו סולמית לביטול." }] };
  }
  const used = await db.prepare(`UPDATE console_settings SET body=json_set(body,'$.used',1,'$.hash',NULL)
    WHERE id=? AND json_extract(body,'$.callId')=? AND json_extract(body,'$.expires')>?
    AND json_extract(body,'$.used')=0 AND json_extract(body,'$.hash')=? RETURNING id`)
    .bind(challengeKey, callId, now, state.hash).first();
  if (!used) return ends("הקוד פג או שכבר שימש. האיפוס לא בוצע.");
  try {
    await resetTestCaller(env, "test-caller-self-reset", { callId });
    return ends("חשבון הבדיקה אופס. בחיוג הבא המערכת תזהה אותך כלקוח חדש.");
  } catch (error) {
    const reason = error instanceof HttpError ? error.message : "האיפוס לא הושלם. אם ניסית לבטל הוראת קבע, כדאי לבדוק את מצבה לפני ניסיון נוסף.";
    return ends(reason);
  }
}
