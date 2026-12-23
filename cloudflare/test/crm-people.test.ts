import { BasicTranslator } from "../src/basic";
import { seedApprovedBuyerAudio } from "./buyer-audio-fixture";
import { enableStartIntro } from "./start-intro-fixture";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { type Env } from "../src/env";
import { deriveStatus, INACTIVE_DAYS, SHORT_SESSION_SECONDS } from "../src/crm-people";
import worker from "../src/index";
import { BusinessStore } from "../src/business";
import { yiddishMaterialsKind, yiddishPreferencesKey } from "../src/yiddish-lesson";
import { ProgressStore } from "../src/progress";
import { startAdEntry } from "../src/ad-entry";
import { sha256Hex } from "../src/env";
import { cleanupRecordings } from "../src/recordings";
import { isQaCustomer, isQaPhone, qaCustomerIds } from "../src/qa-customers";
import { pingPirsumfonCaller } from "../src/pirsumfon";
import { callWithLessonSummary, dispatchCallbacks } from "../src/callbacks";
import { CONTACT_SUPPRESSED, isContactSuppressed } from "../src/contact-suppression";
import { adCampaignReport } from "../src/ad-entry";
import { syncCrm } from "../src/crm";
import { SubscriptionStore } from "../src/subscriptions";

let sql: DatabaseSync, env: Env;
beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  for (const file of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(f => f.endsWith(".sql")).sort()) sql.exec(readFileSync(new FileURL("../migrations/" + file, import.meta.url), "utf8"));
  enableStartIntro(sql);
  const db = {
    prepare(query: string) {
      let args: any[] = [];
      const statement = {
        bind: (...values: any[]) => { args = values; return statement; },
        first: async () => sql.prepare(query).get(...args) || null,
        all: async () => { const results = sql.prepare(query).all(...args); return { results, meta: { changes: Number((sql.prepare("SELECT changes() AS n").get() as any).n) }, success: true }; },
        run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...args).changes) }, success: true }),
      };
      return statement;
    },
    async batch(statements: any[]) {
      sql.exec("BEGIN");
      try { const result = []; for (const s of statements) result.push(await s.all()); sql.exec("COMMIT"); return result; }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
  };
  env = { DB: db, ADMIN_BEARER_SECRET: "crm-test-secret" } as unknown as Env;
});
afterEach(() => { sql.close(); vi.restoreAllMocks(); });
const now = new Date().toISOString();
function customer(id = "person1", phone = "0501234567") {
  sql.prepare("INSERT INTO customers(id,name,primary_phone,created_at,updated_at) VALUES (?,?,?,?,?)").run(id, "שם מוקלד", phone, now, now);
  sql.prepare("INSERT INTO console_records VALUES ('customers',?,?,?,?)").run(id, JSON.stringify({ name: "יעל כהן", phone, email: "yael@example.test", source: "אתר" }), now, now);
}
function event(kind: string, body: any) { sql.prepare("INSERT INTO console_records VALUES (?,?,?,?,?)").run(kind, crypto.randomUUID(), JSON.stringify({ customer_id: "person1", at: now, ...body }), now, now); }
function session(id = "call1", transcript: string | null = JSON.stringify([{ role: "learner", text: "Hello" }])) {
  sql.prepare("INSERT INTO sessions(student_id,call_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,observations_json,transcript_json,summary_he,estimated_cost_usd,cost_basis) VALUES (?,?,?,?,?,1,1,'[]',?,'תרגול היכרות',0.1,'gemini_usage_metadata')").run("person1", id, now, now, 120, transcript);
  sql.prepare("INSERT INTO call_customers VALUES (?,?,?,'phone',?)").run(id, "person1", "teacher1", now);
}
const request = (path: string, auth = true, method = "GET") => worker.fetch(new Request("https://speakcall.app/v1/admin/crm/" + path, { method, headers: auth ? { Authorization: "Bearer crm-test-secret" } : {} }), env);
const reset = (confirm: unknown = "0501234567", id = "person1", headers: Record<string, string> = { Authorization: "Bearer crm-test-secret" }) => worker.fetch(new Request("https://speakcall.app/v1/admin/crm/people/" + id, { method: "DELETE", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ confirm }) }), env);

describe("test caller full reset from IVR and CRM", () => {
  const phone = "0527180504";
  let target: string;
  let send: ReturnType<typeof vi.fn>;
  let provider: MockInstance<typeof fetch>;
  let fixedSpeech: MockInstance<BasicTranslator["speak"]>;
  const call = async (extra: Record<string, string> = {}, caller = "+972527180504", route = "options") => {
    const body = new URLSearchParams({
      callback_key: "pbx-body-secret", PBXcallId: "self-reset-call", PBXphone: caller,
      PBXnum: "0765673575", PBXextensionPath: "/2", ...extra,
    });
    const res = await worker.fetch(new Request("https://speakcall.app/v1/technoline/ivr/" + route, {
      method: "POST", body,
    }), env);
    expect(res.status).toBe(200);
    const result=await res.json() as any;
    // This fixture still exercises the authenticated HTTP boundary. Decode
    // only the synthetic, exact-text-hash Google recording for business-copy
    // assertions; require an actual fileLink, never a raw static fallback.
    const decode=async (item:any):Promise<any>=>{
      if(Array.isArray(item))return Promise.all(item.map(decode));
      if(!Array.isArray(item.files))return item;
      return {...item,files:await Promise.all(item.files.map(async(file:any)=>{
        const found=String(file.fileLink??"").match(/\/fixed-google\/([a-f0-9]{64})\/([a-f0-9]{64})\.wav$/);
        if(!found)return file;
        expect(file.text).toBeUndefined();
        for(const [text,lang,voice] of fixedSpeech.mock.calls){
          expect(lang).toBe("he-IL");expect(voice).toBe("Chirp3-HD-Charon");
          if(await sha256Hex(JSON.stringify(["he-IL-Chirp3-HD-Charon",text]))===found[1])return {...file,text};
        }
        throw new Error("Synthetic fixed link has no exact Google source");
      }))};
    };
    return decode(result);
  };
  const requestCode = { isaacOptions: "7", testResetConfirm: "1" };
  const latestCode = () => send.mock.calls.at(-1)![0].text.match(/\b\d{8}\b/)[0] as string;
  const cachedKeva = (kevaId: string, customerId: string | null) => sql.prepare(
    "INSERT INTO nedarim_kevas(keva_id,enabled,phone,customer_id,raw,synced_at) VALUES (?,1,?,?,'{}',?)",
  ).run(kevaId, "+972527180504", customerId, now);
  const ownerReset = () => worker.fetch(new Request(
    "https://speakcall.app/v1/admin/crm/people/" + target + "/reset-test-caller",
    { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer crm-test-secret" }, body: JSON.stringify({ confirm: phone }) },
  ), env);
  const kevaRequests = () => provider.mock.calls.map(([, init]) => {
    const body = new URLSearchParams(String(init?.body));
    return [body.get("Action"), body.get("KevaId")];
  });
  const order = (id: string, state: string, at = now) => sql.prepare(`INSERT INTO payment_orders
    (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at)
    VALUES (?,?,?,?,?,5900,0,?,?,?)`).run(id, id + "-call", target, "school-step", '{"billing":"one_time"}', state, at, at);
  beforeEach(async () => {
    send = vi.fn().mockResolvedValue(undefined);
    fixedSpeech=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(640).fill(7));
    provider = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("Action") === "GetKevaId") return Response.json({ KevaId: body.get("KevaId"), KevaStatus: "1", KevaPhone: phone });
      return new Response("OK");
    });
    Object.assign(env, {
      TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_BODY_SECRET: "pbx-body-secret",
      TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/", PORTAL_EMAIL: { send },
      NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test-api-key",
      NEDARIM_PHONE_ENABLED: "true", NEDARIM_PHONE_TERMINAL: "test-terminal", NEDARIM_WEBHOOK_SECRET: "test-secret",
    });
    target = await new BusinessStore(env.DB).identifyCall(phone, "old-test-call", "ivr");
    customer("other", "0507654321");
  });

  it("requires the designated caller and a single-use, call-bound code, stops renewal and starts fresh", async () => {
    expect((await call()).enabledKeys.split(",")).toContain("7");
    expect((await call(requestCode, "0507654321")).enabledKeys.split(",")).not.toContain("7");
    expect(send).not.toHaveBeenCalled();
    expect(await call({ isaacOptions: "7" })).toMatchObject({ type: "simpleMenu", name: "testResetConfirm" });
    expect(await call(requestCode)).toMatchObject({ type: "getDTMF", min: 8, max: 8, maskLog: true, post: true });
    const code = latestCode();
    expect(await call({ ...requestCode, testResetCode: code, PBXcallId: "different-call" })).toMatchObject([{ files: [{ text: expect.stringContaining("לא בוצע") }] }, { type: "hangup" }]);
    expect(provider).not.toHaveBeenCalled();

    const sub = await new SubscriptionStore(env.DB).create(target, "school-step");
    const pkg = await new BusinessStore(env.DB).record("packages", "school-step");
    order("paid-test", "paid");
    order("expired-test", "issued", "2020-01-01T00:00:00Z");
    sql.prepare("INSERT INTO phone_keva_enrollments(order_id,phone,keva_id) VALUES (?,?,?)").run("paid-test", phone, "12345");
    sql.prepare(`INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,keva_id,entitlement_id,created_at,updated_at)
      VALUES (?,?,?, ?,5900,'paid-test','active','12345',?,?,?)`).run("standing", target, "school-step", JSON.stringify(pkg), sub.id, now, now);
    sql.prepare("INSERT INTO nedarim_kevas(keva_id,enabled,customer_id,raw,synced_at) VALUES ('12345',1,?,'{}',?)").run(target, now);
    expect(await call({ ...requestCode, testResetCode: code })).toMatchObject([{ files: [{ text: expect.stringContaining("חשבון הבדיקה אופס") }] }, { type: "hangup" }]);
    expect(kevaRequests()).toEqual([["GetKevaId", "12345"], ["DeleteKeva", "12345"]]);
    expect(new URLSearchParams(String(provider.mock.calls[0][1]?.body)).get("KevaId")).toBe("12345");
    expect(sql.prepare("SELECT id FROM customers WHERE id IN (?, 'other')").all(target)).toEqual([{ id: "other" }]);
    for (const table of ["payment_orders", "phone_keva_enrollments", "standing_orders", "subscriptions", "nedarim_kevas"]) {
      expect(sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toMatchObject({ n: 0 });
    }
    expect(await call({ ...requestCode, testResetCode: code })).toMatchObject([{ files: [{ text: expect.stringContaining("לא בוצע") }] }, { type: "hangup" }]);
    expect(provider).toHaveBeenCalledTimes(2);
    const fresh = await call({ PBXcallId: "next-call", PBXextensionPath: "/2" });
    expect(fresh.name).toBe("isaacOptions");
    expect(await new BusinessStore(env.DB).record("customers", target)).toMatchObject({ phone, name: "לקוח מהטלפון" });
    await seedApprovedBuyerAudio(env);
    const sales = { PBXcallId: "next-sales-call", PBXextensionPath: "/3" };
    expect(await call(sales, phone, "sales")).toMatchObject({ name: "isaacBuyerPackage" });
    const quote = await call({ ...sales, isaacBuyerPackage: "1" }, phone, "sales");
    expect(quote).toMatchObject({name:expect.stringMatching(/^isaacBuyerQuote[a-f0-9]{16}$/),enabledKeys:"0,1"});
    expect(await call({ ...sales, [quote.name]: "1" }, phone, "sales")).toMatchObject({ type: "creditCard", paymentsMode: "kevaMonthly" });
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("lets only the CRM owner reset the designated customer, including a manually granted subscription", async () => {
    const sub = await new SubscriptionStore(env.DB).create(target, "school-step");
    event("sales-offers", { customer_id: target });
    event("sales-offers", { customer_id: "other" });
    insert("usage_allocations", { call_id: "test-trial", customer_id: target, product: "school-opening", reserved_seconds: 60, billed_seconds: 60, created_at: now });
    insert("admin_users", { id: "staff", username: "staff", display_name: "staff", role: "staff", created_at: now });
    const token = "f".repeat(64);
    insert("admin_sessions", { token_hash: await sha256Hex(token), user_id: "staff", created_at: now, expires_at: "2099-01-01" });
    const owner = { Authorization: "Bearer crm-test-secret" };
    const post = (id: string, confirm: string, headers: Record<string, string> = owner) => worker.fetch(new Request(
      "https://speakcall.app/v1/admin/crm/people/" + id + "/reset-test-caller",
      { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ confirm }) },
    ), env);
    expect((await post(target, phone, {})).status).toBe(401);
    expect((await post(target, phone, { Cookie: "admin_session=" + token, Origin: "https://speakcall.app" })).status).toBe(403);
    expect((await post(target, "0507654321")).status).toBe(400);
    expect((await post("other", phone)).status).toBe(403);
    expect(sql.prepare("SELECT id FROM subscriptions WHERE id=?").get(sub.id)).toBeDefined();
    const result = await post(target, phone);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ id: target, deleted: { customers: 1, subscriptions: 1, usage_allocations: 1 } });
    expect(sql.prepare("SELECT id FROM customers WHERE id IN (?, 'other')").all(target)).toEqual([{ id: "other" }]);
    expect(sql.prepare("SELECT json_extract(body,'$.customer_id') AS customer_id FROM console_records WHERE kind='sales-offers'").all()).toEqual([{ customer_id: "other" }]);
    expect(provider).not.toHaveBeenCalled();
  });

  it("deletes an active orphaned Keva only when verified for the test number", async () => {
    cachedKeva("12345", null);
    expect((await ownerReset()).status).toBe(200);
    expect(kevaRequests()).toEqual([["GetKevaId", "12345"], ["DeleteKeva", "12345"]]);
    expect(sql.prepare("SELECT * FROM nedarim_kevas").all()).toEqual([]);
  });

  it.each([
    { KevaId: "12345", KevaStatus: "2" },
    { KevaId: "12345", KevaStatus: "3" },
    { Result: "Error", Message: "הוראה לא נמצאה" },
  ])("clears stale enabled records after verifying an inactive or absent Keva (%j)", async detail => {
    order("paid-test", "paid");
    sql.prepare(`INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,keva_id,created_at,updated_at)
      VALUES (?,?,'school-step','{}',5900,'paid-test','active','12345',?,?)`).run("standing", target, now, now);
    cachedKeva("12345", target);
    cachedKeva("12346", "other");
    provider.mockResolvedValueOnce(Response.json(detail));
    provider.mockResolvedValueOnce(Response.json({ KevaId: "12346", KevaStatus: "3", KevaPhone: phone }));

    expect((await ownerReset()).status).toBe(200);
    expect(kevaRequests()).toEqual([["GetKevaId", "12345"], ["GetKevaId", "12346"]]);
    expect(sql.prepare("SELECT id FROM customers WHERE id IN (?, 'other')").all(target)).toEqual([{ id: "other" }]);
    expect(sql.prepare("SELECT id FROM standing_orders").all()).toEqual([]);
    expect(sql.prepare("SELECT keva_id FROM nedarim_kevas").all()).toEqual([{ keva_id: "12346" }]);
  });

  it.each([
    ["foreign cache owner", "other", phone],
    ["different provider phone", null, "0507654321"],
  ])("does not delete an active Keva with %s", async (_, customerId, providerPhone) => {
    cachedKeva("12345", customerId);
    provider.mockResolvedValueOnce(Response.json({ KevaId: "12345", KevaStatus: "1", KevaPhone: providerPhone }));
    expect((await ownerReset()).status).toBe(409);
    expect(kevaRequests()).toEqual([["GetKevaId", "12345"]]);
    expect(sql.prepare("SELECT id FROM customers WHERE id=?").get(target)).toBeDefined();
  });

  it.each([
    ["lookup", new Response("provider error"), [["GetKevaId", "12345"]]],
    ["deletion", new Response("provider error"), [["GetKevaId", "12345"], ["DeleteKeva", "12345"]]],
  ])("does not reset when provider %s fails", async (stage, failure, requests) => {
    cachedKeva("12345", null);
    if (stage === "deletion") provider.mockResolvedValueOnce(Response.json({ KevaId: "12345", KevaStatus: "1", KevaPhone: phone }));
    provider.mockResolvedValueOnce(failure);
    expect((await ownerReset()).status).toBe(502);
    expect(kevaRequests()).toEqual(requests);
    expect(sql.prepare("SELECT id FROM customers WHERE id=?").get(target)).toBeDefined();
  });

  it("does not touch the account or call Nedarim when payment is settling", async () => {
    order("unsettled", "awaiting_settlement");
    await call(requestCode);
    expect(await call({ ...requestCode, testResetCode: latestCode() })).toMatchObject([{ files: [{ text: expect.stringContaining("ממתין לאימות") }] }, { type: "hangup" }]);
    expect(sql.prepare("SELECT id FROM customers WHERE id=?").get(target)).toBeDefined();
    expect(provider).not.toHaveBeenCalled();
  });

  it("does not touch a shared account", async () => {
    const sub = await new SubscriptionStore(env.DB).create(target, "school-step");
    sql.prepare("INSERT INTO subscription_members(subscription_id,customer_id,added_at) VALUES (?,'other',?)").run(sub.id, now);
    await call(requestCode);
    expect(await call({ ...requestCode, testResetCode: latestCode() })).toMatchObject([{ files: [{ text: expect.stringContaining("מנוי משותף") }] }, { type: "hangup" }]);
    expect(sql.prepare("SELECT id FROM customers WHERE id=?").get(target)).toBeDefined();
    expect(provider).not.toHaveBeenCalled();
  });
});

describe("QA customer exclusion", () => {
  it("keeps unlinked sessions out of product usage while retaining their overall cost", async () => {
    customer(); session("linked"); session("unlinked");
    sql.exec("DELETE FROM call_customers WHERE call_id='unlinked'");
    const business = new BusinessStore(env.DB);
    await business.putSetting("economics", { usd_ils: 4 });
    expect(await business.summary()).toMatchObject({
      ai_cost_ils: 0.8, unattributed_sessions: 1,
      products: { school: { minutes: 2, ai_cost: 0.4 }, translator: { minutes: 0, ai_cost: 0 } },
    });
    sql.exec("DELETE FROM call_customers");
    expect(await business.summary()).toMatchObject({
      ai_cost_ils: 0.8, unattributed_sessions: 2,
      products: { school: { minutes: 0, ai_cost: 0 }, translator: { minutes: 0, ai_cost: 0 } },
    });
  });
  it.each(["unlinked", "student_id", "customer_id"])("excludes QA usage identified through %s", async identity => {
    customer(); customer("real", "0507654321"); session();
    sql.exec("UPDATE customers SET source='qa-test' WHERE id='person1'");
    if (identity === "unlinked") sql.exec("DELETE FROM call_customers");
    if (identity === "student_id") sql.exec("UPDATE call_customers SET customer_id='real'");
    if (identity === "customer_id") sql.exec("UPDATE sessions SET student_id='real'");
    expect(await new BusinessStore(env.DB).summary()).toMatchObject({
      ai_cost_ils: 0, unattributed_sessions: 0,
      products: { school: { minutes: 0, ai_cost: 0 }, translator: { minutes: 0, ai_cost: 0 } },
    });
  });
  it("returns no exclusions for an empty database and propagates lookup failures", async () => {
    expect(await qaCustomerIds(env.DB)).toEqual(new Set());
    expect(await isQaPhone(env.DB, "0501234567")).toBe(false);
    const lookup = vi.spyOn(env.DB, "prepare").mockImplementation(() => { throw new Error("database unavailable"); });
    await expect(isQaCustomer(env.DB, "person1")).rejects.toThrow("database unavailable");
    await expect(pingPirsumfonCaller({ ...env, TLIVR_SYSTEM_API_KEY: "test" }, "call", "0501234567")).rejects.toThrow("database unavailable");
    lookup.mockRestore();
  });
  it.each(["typed", "legacy"])("recognizes the %s source marker, not names or notes", async storage => {
    customer();
    if (storage === "typed") sql.exec("UPDATE customers SET source='qa-test'");
    else sql.exec("UPDATE console_records SET body=json_set(body,'$.source','qa-test') WHERE kind='customers'");
    expect(await isQaCustomer(env.DB, "person1")).toBe(true);
    expect(await isQaPhone(env.DB, "0501234567")).toBe(true);
    expect(await qaCustomerIds(env.DB)).toEqual(new Set(["person1"]));
    expect(await isQaCustomer(env.DB, "missing")).toBe(false);
    expect(await isQaPhone(env.DB, "0507654321")).toBe(false);
    sql.exec("UPDATE customers SET source='organic',name='qa-test',notes='qa-test'; UPDATE console_records SET body=json_set(body,'$.source','organic') WHERE kind='customers'");
    expect(await isQaCustomer(env.DB, "person1")).toBe(false);
  });
  it("excludes QA from CRM statistics, overview and ad reports but retains its card", async () => {
    customer(); session();
    sql.exec("UPDATE customers SET source='qa-test'");
    for (const day of ["2026-01-01", "2026-01-02"]) insert("practice_days", { customer_id: "person1", day, seconds: 120, calls: 1, first_at: now, last_at: now });
    insert("sales_receipts", { id: "qa-sale", customer_id: "person1", package_id: "p", product: "school", reference: "qa", amount_ils: 100, vat_rate: 0, minutes: 60, expires_at: "2099-01-01", created_at: now });
    insert("payment_orders", { id: "qa-order", call_id: "order-call", customer_id: "person1", package_id: "p", snapshot: "{}", amount_agorot: 10000, vat_rate: 0, state: "handoff", channel: "web", created_at: now, updated_at: now });
    event("ad-entries", { campaign: "qa", new_caller: false });
    event("sales-followups", { campaign: "qa", type: "lesson", status: "pending" });
    expect(await (await request("analytics")).json()).toMatchObject({ totals: { leads: 0, calls: 0, revenue_ils: 0, card_orders: 0 }, sources: [] });
    expect(await (await request("returning")).json()).toMatchObject({ items: [], totals: { returning: 0 } });
    expect(await (await request("calls")).json()).toMatchObject({ totals: { calls: 0 } });
    expect(await new BusinessStore(env.DB).summary()).toMatchObject({ customers: 0, gross_receipts_ils: 0, paying_customers_month: 0, ai_cost_ils: 0 });
    expect(await adCampaignReport(env)).toEqual({ campaigns: [], followups: [] });
    Object.assign(env, { CRM_EVENTS_URL: "https://crm.example.test", CRM_INGEST_SECRET: "test" });
    const send = vi.spyOn(globalThis, "fetch");
    expect(await syncCrm(env)).toMatchObject({ customers: 0, calls: 0, purchases: 0 });
    expect(send).not.toHaveBeenCalled();
    expect((await request("people/person1")).status).toBe(200);
    expect(await (await request("people")).json()).toMatchObject({ items: [expect.objectContaining({ id: "person1" })] });
    customer("real", "0507654321");
    expect(await (await request("analytics")).json()).toMatchObject({ totals: { leads: 1 } });
    expect(await new BusinessStore(env.DB).summary()).toMatchObject({ customers: 1 });
  });
  it.each(["primary", "portal-linked"])("blocks QA Pirsumfon, voice summaries and queued callbacks to a %s phone without contacting a provider", async kind => {
    customer();
    sql.exec("UPDATE customers SET source='qa-test'");
    if (kind === "portal-linked") {
      sql.exec("UPDATE customers SET primary_phone='0507654321'; UPDATE console_records SET body=json_set(body,'$.phone','0507654321') WHERE kind='customers'");
      await new BusinessStore(env.DB).save("learner-phone-links", { phone: "0501234567", customer_id: "person1" }, "linked-phone");
    }
    expect(await isQaPhone(env.DB, "0501234567")).toBe(true);
    Object.assign(env, { TLIVR_SYSTEM_API_KEY: "test", TLIVR_SYSTEM_PHONE: "0765673575", GOOGLE_TTS_SERVICE_ACCOUNT_JSON: "test", TLIVR_CALLBACK_EXTENSION_ID: "123" });
    const fetcher = vi.spyOn(globalThis, "fetch");
    const audio = vi.fn();
    await pingPirsumfonCaller(env, "qa-call", "0501234567");
    expect(await callWithLessonSummary(env, "0501234567", "qa-call", audio, new Date("2026-06-15T10:00:00Z"))).toBe(false);
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date("2026-06-15T10:00:00Z"));
    try {
      insert("callback_requests", { id: "qa-callback", phone: "0501234567", name: "QA", for_whom: "self", goal: "test", timing: "scheduled", source: "landing", consent_at: now, status: "queued", attempts: 0, created_at: now, updated_at: now, next_attempt_at: "2026-06-15T09:00:00Z" });
      expect(await dispatchCallbacks(env)).toMatchObject({ sent: 0 });
      expect(sql.prepare("SELECT status,attempts FROM callback_requests").get()).toEqual({ status: "failed", attempts: 0 });
      expect(fetcher).not.toHaveBeenCalled();
      expect(audio).not.toHaveBeenCalled();
      expect(sql.prepare("SELECT COUNT(*) AS n FROM pirsumfon_pings").get()?.n).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("does not exclude portal-linked phones for real or missing customers", async () => {
    customer();
    const business = new BusinessStore(env.DB);
    await business.save("learner-phone-links", { phone: "0507654321", customer_id: "person1" }, "real-link");
    await business.save("learner-phone-links", { phone: "0501111111", customer_id: "missing" }, "missing-link");
    expect(await isQaPhone(env.DB, "0507654321")).toBe(false);
    expect(await isQaPhone(env.DB, "0501111111")).toBe(false);
  });
  it("dials a real primary owner despite an old QA phone link", async () => {
    customer("qa", "0507654321"); customer("real", "0501234567");
    sql.exec("UPDATE customers SET source='qa-test' WHERE id='qa'");
    insert("customer_phones", { phone: "0501234567", customer_id: "real" });
    const business = new BusinessStore(env.DB);
    await business.save("learner-phone-links", { phone: "0501234567", customer_id: "qa" }, (await sha256Hex("0501234567")).slice(0, 24));
    expect(await business.customerForPhone("0501234567")).toBe("real");
    expect(await isQaPhone(env.DB, "0501234567")).toBe(false);
    Object.assign(env, { TLIVR_SYSTEM_API_KEY: "test", TLIVR_CALLBACK_EXTENSION_ID: "123" });
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "OK", errorCode: 0, campaignId: "real-callback" }));
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date("2026-06-15T10:00:00Z"));
    try {
      insert("callback_requests", { id: "real-callback", phone: "0501234567", name: "Real", for_whom: "self", goal: "test", timing: "scheduled", source: "landing", consent_at: now, status: "queued", attempts: 0, created_at: now, updated_at: now, next_attempt_at: "2026-06-15T09:00:00Z" });
      expect(await dispatchCallbacks(env)).toMatchObject({ sent: 1 });
      expect(sql.prepare("SELECT status,attempts FROM callback_requests").get()).toEqual({ status: "dialed", attempts: 1 });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ action: "campaignRun", phones: ["0501234567"] });
    } finally { vi.useRealTimers(); }
  });
});

describe("CRM receipt labels", () => {
  it("distinguishes free grants, unverified orders and verified payments", async () => {
    customer();
    for (const [id, amount] of [["grant", 0], ["unknown", 59], ["verified", 59]] as const) {
      insert("sales_receipts", { id, customer_id: "person1", package_id: "p", product: "school", reference: id === "unknown" ? "nedarim:mock:unverified" : id, amount_ils: amount, vat_rate: 0, minutes: 60, expires_at: "2099-01-01", created_at: now });
    }
    for (const [id, state, receipt, transaction] of [["handoff", "handoff", "grant", null], ["unverified-paid", "paid", "unknown", null], ["paid", "paid", "verified", "tx-1"]]) {
      insert("payment_orders", { id, call_id: id, customer_id: "person1", package_id: "p", snapshot: "{}", amount_agorot: 5900, vat_rate: 0, state, receipt_id: receipt, transaction_id: transaction, created_at: now, updated_at: now });
    }
    const card = await (await request("people/person1")).json() as any;
    expect(card.journey).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "receipt:grant", label: "הענקה ללא חיוב" }),
      expect.objectContaining({ id: "receipt:unknown", label: "תקבול לא מאומת" }),
      expect.objectContaining({ id: "receipt:verified", label: "תשלום התקבל" }),
      expect.objectContaining({ id: "order:handoff", label: "הזמנה נפתחה" }),
      expect.objectContaining({ id: "order:unverified-paid", label: "הזמנה נפתחה" }),
    ]));
    expect(card.journey.filter((e: any) => e.label === "תשלום התקבל")).toHaveLength(1);
    sql.exec("UPDATE sales_receipts SET payment_reversed_at='2026-11-20T00:00:00Z' WHERE id='verified'");
    const reversed = await (await request("people/person1")).json() as any;
    expect(reversed.journey.some((e: any) => e.label === "תשלום התקבל")).toBe(false);
  });
  it("recognizes provider-confirmed renewal receipts, not arbitrary renewal references", async () => {
    customer(); planAndSubscription();
    const start = "2026-11-01T00:00:00Z";
    insert("sales_receipts", { id: "renewal", customer_id: "person1", package_id: "p", product: "school", reference: "subscription:sub:" + start, amount_ils: 59, vat_rate: 0, minutes: 60, expires_at: "2099-01-01", created_at: now, subscription_id: "sub" });
    insert("subscription_renewals", { reference: "nedarim-keva:123:456", subscription_id: "sub", period_start: start, created_at: now });
    expect((await (await request("people/person1")).json() as any).journey).toEqual(expect.arrayContaining([expect.objectContaining({ id: "receipt:renewal", label: "תשלום התקבל" })]));
    sql.exec("UPDATE subscription_renewals SET reference='manual-renewal'");
    expect((await (await request("people/person1")).json() as any).journey).toEqual(expect.arrayContaining([expect.objectContaining({ id: "receipt:renewal", label: "תקבול לא מאומת" })]));
  });
});
describe('returning practice customers', () => {
  it('matches the card receipt priority and ignores newer top-up receipts', async () => {
    customer();
    planAndSubscription('person1', 'active');
    sql.exec("UPDATE subscriptions SET plan_id='school-step', current_period_end='2099-01-01'");
    for (const day of ['2026-01-01', '2026-01-02']) insert('practice_days', { customer_id: 'person1', day, seconds: 120, calls: 1, first_at: now, last_at: now });
    const receipt = (id: string, packageId: string, at: string) => insert('sales_receipts', { id, customer_id: 'person1', package_id: packageId, product: 'school', reference: id, amount_ils: 39, vat_rate: 0, minutes: 60, expires_at: '2099-01-01', created_at: at });
    receipt('regular', 'school-pace', '2026-01-01');
    receipt('addon', 'school-topup', '2026-01-02');
    const result = async () => (await (await request('returning')).json() as any).items[0];
    expect(await result()).toMatchObject({ package: { id: 'school-pace' }, monthly_minutes: 200 });
    sql.exec("UPDATE subscriptions SET status='cancelled'");
    expect(await result()).toMatchObject({ package: { id: 'school-pace' }, monthly_minutes: 200 });
    sql.exec("DELETE FROM sales_receipts WHERE id='regular'");
    expect(await result()).toMatchObject({ package: null, monthly_minutes: null });
    sql.exec("UPDATE subscriptions SET status='active'");
    expect(await result()).toMatchObject({ package: { id: 'school-step' }, monthly_minutes: 180 });
  });
  it('uses the same newer family receipt package as the practice card', async () => {
    customer(); customer('family-owner', '0501234568');
    planAndSubscription('person1', 'active', 'own');
    planAndSubscription('family-owner', 'active', 'family');
    sql.exec("UPDATE subscriptions SET plan_id='school-step', current_period_end='2099-01-01'");
    insert('subscription_members', { subscription_id: 'family', customer_id: 'person1', added_at: now });
    for (const day of ['2026-01-01', '2026-01-02']) insert('practice_days', { customer_id: 'person1', day, seconds: 120, calls: 1, first_at: now, last_at: now });
    for (const [id, customerId, sub, packageId, at] of [['own-receipt', 'person1', 'own', 'school-step', '2026-01-01'], ['family-receipt', 'family-owner', 'family', 'school-pace', '2026-01-02'], ['addon', 'person1', 'own', 'school-topup', '2026-01-03']]) {
      insert('sales_receipts', { id, customer_id: customerId, subscription_id: sub, package_id: packageId, product: 'school', reference: id, amount_ils: 39, vat_rate: 0, minutes: 60, expires_at: '2099-01-01', created_at: at });
    }
    const returning = (await (await request('returning')).json() as any).items.find((p: any) => p.id === 'person1');
    const card = await (await request('people/person1')).json() as any;
    expect(returning).toMatchObject({ package: { id: 'school-pace' }, monthly_minutes: 200 });
    expect(returning.package.id).toBe(card.practice.package.id);
    expect(returning.monthly_minutes).toBe(card.practice.month.minutes_quota);
  });
  it('returns an empty summary when practice tables are empty', async () => {
    const response = await request('returning');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], totals: { returning: 0, today: 0, week: 0, streaks: 0, reminder_rate: 0 } });
  });
  it('requires admin authentication', async () => {
    expect((await request('returning', false)).status).toBe(401);
    expect((await request('returning', true, 'POST')).status).toBe(405);
  });
  it('includes only customers with two qualified days and exposes sortable list metrics', async () => {
    customer();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
    for (const day of [yesterday, today]) sql.prepare('INSERT INTO practice_days(customer_id,day,seconds,calls,first_at,last_at) VALUES (?,?,120,1,?,?)').run('person1', day, now, now);
    const result = await (await request('returning')).json() as any;
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'person1', current_streak: 2, best_streak: 2, practice_days_30: 2, minutes_month: yesterday.slice(0, 7) === today.slice(0, 7) ? 4 : 2 });
    expect(result.totals).toMatchObject({ returning: 1, today: 1 });
    const list = await (await request('people?sort=current_streak')).json() as any;
    expect(list.items[0]).toMatchObject({ current_streak: 2, practice_days_30: 2 });
    sql.prepare('DELETE FROM practice_days WHERE day=?').run(yesterday);
    expect((await (await request('returning')).json() as any).items).toHaveLength(0);
  });
});
function insert(table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row);
  sql.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row) as any[]);
}
function planAndSubscription(owner = "person1", status = "cancelled", id = "sub") {
  sql.prepare("INSERT OR IGNORE INTO plans(id,name,product,billing,price_agorot,created_at,updated_at) VALUES ('plan','תכנית','school','monthly',100,?,?)").run(now, now);
  insert("subscriptions", { id, customer_id: owner, plan_id: "plan", status, price_agorot: 100, started_at: now, created_at: now, updated_at: now });
}

describe("CRM free trial reset", () => {
  const trial = (id = "person1", auth = true) => request("people/" + id + "/reset-trial", auth, "POST");
  function usage(call: string, product: string, receipt: string | null, billed: number | null = 60) {
    insert("usage_allocations", { call_id: call, customer_id: "person1", product, receipt_id: receipt, reserved_seconds: 120, billed_seconds: billed, created_at: "2020-01-01T00:00:00Z" });
  }
  it("deletes only free school usage, audits totals, refreshes allowance and preserves all paid/identity state", async () => {
    customer(); planAndSubscription();
    usage("opening", "school-opening", null, 180); usage("free", "school", null, 60);
    usage("paid", "school", "receipt"); usage("paid-opening", "school-opening", "receipt"); usage("other", "translator", null);
    const before = await new BusinessStore(env.DB).accessSummary("person1");
    const response = await trial(); expect(response.status).toBe(200);
    const result = await response.json() as any;
    expect(result).toMatchObject({ deleted_rows: 2, freed_seconds: 240 });
    expect(result.allowance).toEqual(await new BusinessStore(env.DB).accessSummary("person1"));
    expect(result.allowance.free_calls_left).toBeGreaterThanOrEqual(before.free_calls_left);
    expect(sql.prepare("SELECT call_id FROM usage_allocations ORDER BY call_id").all().map(r => r.call_id)).toEqual(["other", "paid", "paid-opening"]);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM subscriptions").get()).toMatchObject({ n: 1 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 1 });
    const audit = sql.prepare("SELECT action,entity_id FROM console_audit").get() as any;
    expect(audit.entity_id).toBe("person1");
    expect(JSON.parse(audit.action)).toMatchObject({ action: "crm_trial_reset", actor: "bearer", deleted_rows: 2, freed_seconds: 240 });
  });
  it("handles an empty trial and enforces auth, existence and method", async () => {
    customer();
    expect((await trial("person1", false)).status).toBe(401);
    expect((await trial("missing")).status).toBe(404);
    expect((await request("people/person1/reset-trial")).status).toBe(405);
    expect(await (await trial()).json()).toMatchObject({ deleted_rows: 0, freed_seconds: 0, allowance: { limited: true } });
  });
  it.each(["active", "pending", "settlement"])("refuses %s activity without changing usage or auditing", async state => {
    customer(); usage("free", "school", null);
    if (state === "active") insert("active_calls", { call_id: "free", profile_id: "teacher", owner_id: "do", acquired_at: 0, lease_expires_at: Date.now() / 1000 + 60 });
    if (state === "pending") usage("pending", "school-opening", null, null);
    if (state === "settlement") insert("payment_orders", { id: "order", call_id: "payment", customer_id: "person1", package_id: "p", snapshot: "{}", amount_agorot: 100, vat_rate: 0, state: "awaiting_settlement", created_at: now, updated_at: now });
    const response = await trial(); expect(response.status).toBe(409);
    expect((await response.json() as any).detail).toMatch(/[\u0590-\u05ff]/);
    expect(sql.prepare("SELECT call_id FROM usage_allocations WHERE call_id='free'").get()).toBeTruthy();
    expect(sql.prepare("SELECT COUNT(*) AS n FROM console_audit").get()).toMatchObject({ n: 0 });
  });
  it.each(["session", "call-customer", "ivr-events", "ad-entries"])("allows immediate repeated trial resets after recent %s activity but keeps the full-reset wait", async source => {
    customer(); usage("free", "school", null);
    const at = new Date().toISOString();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(at));
    if (source === "session") { session(); sql.prepare("DELETE FROM call_customers").run(); }
    else if (source === "call-customer") insert("call_customers", { call_id: "free", customer_id: "person1", bot_id: "teacher", channel: "phone", created_at: at });
    else event(source, { call_id: "free", route: "main", at });
    insert("active_calls", { call_id: "free", profile_id: "teacher", owner_id: "do", acquired_at: 0, lease_expires_at: Date.now() / 1000 - 1 });
    expect(await (await trial()).json()).toMatchObject({ deleted_rows: 1, freed_seconds: 60 });
    expect(await (await trial()).json()).toMatchObject({ deleted_rows: 0, freed_seconds: 0 });
    const response = await reset(); expect(response.status).toBe(409);
    expect((await response.json() as any).detail).toBe("לא ניתן למחוק לקוח שהייתה לו פעילות בעשר הדקות האחרונות. יש להמתין ולנסות שוב.");
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 1 });
  });
});

describe("CRM teacher admin routes", () => {
  it("lists bots, publishes validated settings and restores history as a new version for the next load", async () => {
    const progress = new ProgressStore(env.DB);
    const { controlsFromSettings } = await import("../src/controls");
    const original = controlsFromSettings(true);
    await progress.saveControls("teacher", original);
    const api = (path: string, method = "GET", body?: unknown) => worker.fetch(new Request("https://speakcall.app/v1/admin/" + path, { method, headers: { Authorization: "Bearer crm-test-secret", "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
    expect(await (await api("bots")).json()).toMatchObject({ bots: [{ id: "teacher", active_version: 1 }] });
    expect((await api("config/teacher", "PUT", { ...original, voice: "Kore" })).status).toBe(200);
    expect((await progress.loadControls("teacher", original)).voice).toBe("Kore");
    expect(await (await api("bots/teacher/versions")).json()).toMatchObject({ versions: [{ version: 2 }, { version: 1 }] });
    expect((await api("config/teacher", "PUT", { ...original, context_target_tokens: 20000 })).status).toBe(422);
    expect((await progress.getBot("teacher"))?.active_version).toBe(2);
    expect((await api("bots/teacher/restore/1", "POST")).status).toBe(200);
    expect((await progress.getBot("teacher"))?.active_version).toBe(3);
    expect((await progress.loadControls("teacher", original)).voice).toBe(original.voice);
  });
});

describe("CRM subscription access", () => {
  it("includes current family memberships in summaries and access filters, preferring owned subscriptions", async () => {
    customer(); customer("member", "0501234568");
    planAndSubscription("person1", "active");
    sql.exec("UPDATE subscriptions SET current_period_end='2099-01-01'");
    const card = async () => await (await request("people/member")).json() as any;
    expect((await card()).subscription.access).toBe("none");
    insert("subscription_members", { subscription_id: "sub", customer_id: "member", added_at: now });
    expect((await card()).subscription).toMatchObject({ id: "sub", access: "open" });
    const list = await (await request("people?access=open")).json() as any;
    expect(list.items.map((p: any) => p.id)).toContain("member");
    await request("subscriptions/sub/suspend", true, "POST");
    expect((await card()).subscription.access).toBe("suspended");
    sql.prepare("UPDATE subscription_members SET removed_at=?").run(now);
    expect((await card()).subscription.access).toBe("none");
    sql.exec("UPDATE subscription_members SET removed_at=NULL");
    planAndSubscription("member", "cancelled", "owned-sub");
    expect((await card()).subscription).toMatchObject({ id: "owned-sub", access: "inactive" });
  });
  it("summarizes access, payment holds and read-only standing orders on lists and cards", async () => {
    customer();
    expect((await (await request("people/person1")).json() as any).subscription.access).toBe("none");
    planAndSubscription("person1", "active");
    sql.exec("UPDATE subscriptions SET current_period_end='2099-01-01'");
    expect((await (await request("people/person1")).json() as any).subscription).toMatchObject({ id: "sub", plan_name: "תכנית", status: "active", access: "open" });
    insert("standing_orders", { id: "order", customer_id: "person1", package_id: "plan", snapshot: "{}", monthly_agorot: 100, first_order_id: "first", state: "active", entitlement_id: "sub", last_refusal_at: now, keva_id: "private-provider-id", created_at: now, updated_at: now });
    const before = sql.prepare("SELECT * FROM standing_orders").all();
    const held: any = await (await request("people?access=payment_hold")).json();
    expect(held.items[0]).toMatchObject({ subscription: { access: "payment_hold" }, nedarim: { state: "active", amount: 1, last_refusal_at: now, keva_id_present: true } });
    expect(JSON.stringify(held)).not.toContain("private-provider-id");
    await request("subscriptions/sub/suspend", true, "POST");
    expect((await (await request("people/person1")).json() as any).subscription.access).toBe("suspended");
    await request("subscriptions/sub/restore", true, "POST");
    expect((await (await request("people/person1")).json() as any).subscription.access).toBe("payment_hold");
    expect(sql.prepare("SELECT * FROM standing_orders").all()).toEqual(before);
    sql.exec("UPDATE standing_orders SET last_refusal_at=NULL,state='past_due'");
    expect((await (await request("people/person1")).json() as any).subscription.access).toBe("payment_hold");
    sql.exec("UPDATE standing_orders SET state='active'; UPDATE subscriptions SET status='cancelled'");
    expect((await (await request("people/person1")).json() as any).subscription.access).toBe("inactive");
    expect((await request("people?access=invalid")).status).toBe(422);
  });
  it("reports dated school call costs, insights, empty ranges and validation errors", async () => {
    customer(); session(); session("short"); session("translator");
    sql.exec("UPDATE sessions SET duration_seconds=30 WHERE call_id='short'; UPDATE call_customers SET bot_id='voice-navigator-live' WHERE call_id='translator'");
    const day = now.slice(0, 10);
    const report: any = await (await request(`calls?from=${day}&to=${day}`)).json();
    expect(report.items).toHaveLength(2);
    expect(report.items[0]).toMatchObject({ customer_id: "person1", customer_name: "יעל כהן", teacher: "teacher1", ai_cost_ils: 0.37 });
    expect(report.totals).toMatchObject({ calls: 2, minutes: 2.5, ai_cost_ils: 0.74 });
    expect(report.insights).toMatchObject({ short_call_share: 0.5, top_customers: [{ id: "person1", calls: 2 }], by_teacher: [{ id: "teacher1", calls: 2 }] });
    const empty: any = await (await request("calls?from=2000-01-01&to=2000-01-02")).json();
    expect(empty.items).toEqual([]); expect(empty.insights.cost_per_minute).toBe(0);
    expect((await request("calls?from=2026-02-30")).status).toBe(422);
    expect((await request("calls?from=2026-02-01&to=2026-01-01")).status).toBe(422);
    expect((await request("calls", false)).status).toBe(401);
    expect((await request("calls", true, "POST")).status).toBe(405);
  });
  it("returns recorded voice mixes and per-provider costs in both CRM call lists", async () => {
    customer();
    for (const id of ["google", "inworld", "short-cascade", "legacy", "live", "unknown"]) session(id);
    sql.exec(`UPDATE sessions SET model='google/gemini-2.5-flash',
      cost_basis='cascade_llm_reported_audio_estimated', estimated_cost_usd=0.009
      WHERE call_id IN ('google','inworld','short-cascade','legacy');
      UPDATE sessions SET input_text_tokens=10 WHERE call_id='inworld';
      UPDATE sessions SET model='models/gemini-3.8-live', cost_basis='audio_duration_estimate' WHERE call_id='live';
      UPDATE sessions SET cost_basis='none', estimated_cost_usd=0 WHERE call_id='unknown'`);
    const progress = new ProgressStore(env.DB);
    await progress.logLatency("teacher1", "google", "session_started", 0, 0, {});
    await progress.logLatency("teacher1", "google", "school_voice_selected", 1, 1, { speech: "Google Standard" });
    await progress.logLatency("teacher1", "google", "pilot_usage", 2, 1, { stt_estimated_usd: 0.001 });
    await progress.logLatency("teacher1", "google", "cascade_usage", 3, 1, { stt_estimated_usd: 0.003, llm_reported_usd: 0.002, tts_estimated_usd: 0.004 });
    await progress.logLatency("teacher1", "inworld", "session_started", 0, 0, { speech: "Inworld" });
    await progress.logLatency("teacher1", "inworld", "cascade_usage", 2, 2, { llm_reported_usd: 0, tts_estimated_usd: "missing" });
    await progress.logLatency("teacher1", "short-cascade", "school_voice_selected", 1, 1, { speech:"BlueV3" });
    await progress.logLatency("teacher1", "short-cascade", "cascade_connect_started", 1, 1, { llm_provider:"gemini_direct",llm_model:"gemini-3.5-flash" });
    await progress.logLatency("teacher1", "short-cascade", "cascade_usage", 2, 2, { stt_estimated_usd: 0.009, llm_reported_usd: 0, tts_estimated_usd: 0 });
    const day = now.slice(0, 10);
    const report = await (await request(`calls?from=${day}&to=${day}`)).json() as any;
    const person = await (await request("people/person1")).json() as any;
    for (const calls of [report.items, person.calls]) {
      expect(Object.fromEntries(calls.map((call: any) => [call.call_id, call]))).toMatchObject({
        google: { engine: "cascade", tts_provider: "google_standard", ai_cost_usd: 0.009,
          ai_cost_breakdown_usd: { stt_estimated_usd: 0.003, llm_reported_usd: 0.002, tts_estimated_usd: 0.004 } },
        inworld: { engine: "cascade", tts_provider: "inworld",
          ai_cost_breakdown_usd: { stt_estimated_usd: null, llm_reported_usd: 0, tts_estimated_usd: null } },
        "short-cascade": { engine: "cascade", tts_provider:"blue", llm_provider:"gemini_direct",llm_model:"gemini-3.5-flash", ai_cost_usd: 0.009,
          ai_cost_breakdown_usd: { stt_estimated_usd: 0.009, llm_reported_usd: null, tts_estimated_usd: 0 } },
        legacy: { engine: "cascade", tts_provider: null, ai_cost_breakdown_usd: null },
        live: { engine: "gemini_live", tts_provider: null, ai_cost_breakdown_usd: null },
        unknown: { engine: "unknown", tts_provider: null, ai_cost_breakdown_usd: null },
      });
    }
    expect(person.total_cost_ils).toBe(report.totals.total_cost_ils);
  });
  it("requires an owner and keeps the billing status and minutes unchanged when suspending or restoring", async () => {
    customer();
    customer("member", "0501234568");
    planAndSubscription("person1", "active");
    insert("subscription_members", { subscription_id: "sub", customer_id: "member", added_at: now });
    const end = "2099-01-01T00:00:00+00:00";
    sql.prepare("UPDATE subscriptions SET current_period_end=? WHERE id='sub'").run(end);
    insert("sales_receipts", { id: "r", customer_id: "person1", package_id: "plan", product: "school", reference: "receipt", amount_ils: 100, vat_rate: 0, minutes: 20, expires_at: end, created_at: now, subscription_id: "sub" });
    const stampBefore = sql.prepare("SELECT status,current_period_end,updated_at FROM subscriptions").get();
    const receiptsBefore = sql.prepare("SELECT * FROM sales_receipts").all();
    const store = new BusinessStore(env.DB);
    await store.save("policies", { product: "school", enabled: true, opening_seconds: 420, free_calls_month: 2 }, "teacher1");
    expect(await store.hasPaidAccess("member")).toBe(true);
    expect((await request("subscriptions/sub/suspend", false, "POST")).status).toBe(401);
    expect((await request("subscriptions/sub/suspend")).status).toBe(405);
    insert("admin_users", { id: "staff", username: "staff", display_name: "staff", role: "staff", created_at: now });
    insert("admin_sessions", { token_hash: await sha256Hex("a".repeat(64)), user_id: "staff", created_at: now, expires_at: "2099-01-01" });
    const asStaff = new Request("https://speakcall.app/v1/admin/crm/subscriptions/sub/suspend", {
      method: "POST", headers: { Cookie: "admin_session=" + "a".repeat(64), Origin: "https://speakcall.app" },
    });
    expect((await worker.fetch(asStaff, env)).status).toBe(403);
    expect((await request("subscriptions/not-found/suspend", true, "POST")).status).toBe(404);
    const stopped = await (await request("subscriptions/sub/suspend", true, "POST")).json();
    expect(stopped).toMatchObject({ id: "sub", access_suspended_at: expect.any(String) });
    expect(await (await request("subscriptions/sub/suspend", true, "POST")).json()).toEqual(stopped);
    expect(await store.hasPaidAccess("person1")).toBe(false);
    expect(await store.hasPaidAccess("member")).toBe(false);
    expect(await store.hasSchoolCallbackMinutes("member")).toBe(false);
    expect(await store.reserveCall("person1", "teacher1", "phone", 60)).toMatchObject({ seconds: 0, mode: "blocked" });
    expect(await store.reserveCall("member", "teacher1", "web", 60, "text")).toMatchObject({ seconds: 0, mode: "blocked" });
    expect(await store.reserveCall("member", "translator1", "translator", 60)).toMatchObject({ seconds: 60, mode: "unrestricted" });
    expect(await (await request("subscriptions/sub/restore", true, "POST")).json()).toEqual({ id: "sub", access_suspended_at: null });
    expect(await store.hasPaidAccess("person1")).toBe(true);
    expect(await store.hasPaidAccess("member")).toBe(true);
    expect(await store.reserveCall("person1", "teacher1", "restored", 60)).toMatchObject({ seconds: 60, mode: "paid" });
    expect(sql.prepare("SELECT status,current_period_end,updated_at FROM subscriptions").get()).toEqual(stampBefore);
    expect(sql.prepare("SELECT * FROM sales_receipts").all()).toEqual(receiptsBefore);
    expect(sql.prepare("SELECT actor,path,status FROM admin_audit_log WHERE path LIKE '%/restore'").get())
      .toMatchObject({ actor: "bearer", path: "/v1/admin/crm/subscriptions/sub/restore", status: 200 });
  });
});

describe("CRM voicemail inbox", () => {
  it("lists transcripts for admins only and filters precisely by customer", async () => {
    customer();
    customer("other", "0501234568");
    for (const [index, customerId] of ["person1", "other", "unknown"].entries()) {
      insert("ivr_voicemails", { id: String(index).repeat(64), system_phone: "system", file_id: "file" + index, customer_id: customerId,
        caller_key: "hash", created_at: now, intake_day: now.slice(0, 10), status: "ready", transcript: "test message " + index, audio_ready: 1 });
    }
    const path = "voicemails?customer_id=person1";
    expect((await request(path, false)).status).toBe(401);
    expect((await request("voicemails/" + "0".repeat(64) + "/audio", false)).status).toBe(401);
    const result = await request(path);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    const { items, next } = await result.json() as { items: unknown[]; next: string | null };
    expect(items).toEqual([expect.objectContaining({ customer_id: "person1", transcript: "test message 0", audio_ready: 1 })]);
    expect(next).toBeNull();
    expect(await (await request("voicemails")).json()).toMatchObject({ items: [
      { customer_id: null }, { customer_id: "other" }, { customer_id: "person1" },
    ] });
  });
});

describe("CRM customer reset", () => {
  it("deletes the customer's practice history and reminders while preserving other customers", async () => {
    customer(); customer("other", "0507654321");
    for (const id of ["person1", "other"]) {
      insert("practice_days", { customer_id: id, day: "2026-06-14", seconds: 120, calls: 1, first_at: now, last_at: now });
      insert("practice_reminders", { customer_id: id, time_local: "20:00", source: "lesson", created_at: now, updated_at: now });
      insert("practice_reminder_events", { id, customer_id: id, day: "2026-06-14", scheduled_for: now, status: "dry_run" });
    }
    const response = await reset();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: { practice_days: 1, practice_reminders: 1, practice_reminder_events: 1 } });
    for (const table of ["practice_days", "practice_reminders", "practice_reminder_events"]) expect(sql.prepare(`SELECT customer_id FROM ${table}`).all()).toEqual([{ customer_id: "other" }]);
  });
  it.each([false, true])("prepares no compound SQL during reset with linked history %s", async history => {
    customer();
    if (history) {
      session(); planAndSubscription();
      event("ivr-events", { call_id: "call1" });
      insert("customer_phones", { phone: "0501234567", customer_id: "person1" });
    }
    const prepare = env.DB.prepare.bind(env.DB);
    const prepared = vi.spyOn(env.DB, "prepare").mockImplementation(query => {
      expect(query).not.toMatch(/\b(?:UNION|INTERSECT|EXCEPT)\b/i);
      return prepare(query);
    });
    expect((await reset()).status).toBe(200);
    expect(prepared.mock.calls.length).toBeGreaterThan(40);
    for (const [query] of prepared.mock.calls) expect(query).not.toMatch(/\b(?:UNION|INTERSECT|EXCEPT)\b/i);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 0 });
  });
  it("keeps every prepared statement within the D1 binding limit", async () => {
    customer(); session();
    const prepare = env.DB.prepare.bind(env.DB);
    const bindings: { query: string; count: number }[] = [];
    vi.spyOn(env.DB, "prepare").mockImplementation(query => {
      const statement = prepare(query), bind = statement.bind.bind(statement);
      vi.spyOn(statement, "bind").mockImplementation((...args) => {
        bindings.push({ query, count: args.length });
        expect(args.length, query).toBeLessThanOrEqual(100);
        return bind(...args);
      });
      return statement;
    });
    expect((await reset()).status).toBe(200);
    expect(bindings.length).toBeGreaterThan(40);
    expect(bindings.find(b => b.query.includes("INSERT INTO console_audit"))?.count).toBe(4);
    const audit = sql.prepare("SELECT action FROM console_audit").get() as any;
    expect(JSON.parse(audit.action).counts).toMatchObject({ customers: 1, sessions: 1 });
  });
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse(now) + 11 * 60 * 1000); });
  it.each(["session", "ivr-events", "ad-entries", "menu", "call_customers"].flatMap(source => [1, 9, 11].map(minutes => ({ source, minutes }))))("handles $source activity $minutes minutes ago", async ({ source, minutes }) => {
    customer();
    const at = new Date(Date.now() - minutes * 60 * 1000).toISOString();
    if (source === "session") {
      session(); sql.prepare("UPDATE sessions SET ended_at=?").run(at);
    } else if (source === "call_customers" || source === "menu") {
      insert("call_customers", { call_id: "menu-call", customer_id: "person1", bot_id: "ivr", channel: "phone", created_at: source === "call_customers" ? at : now });
      if (source === "menu") event("ivr-events", { call_id: "menu-call", route: "main", at });
    } else event(source, { at });
    expect((await reset()).status).toBe(minutes < 10 ? 409 : 200);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM console_audit").get()).toMatchObject({ n: minutes < 10 ? 0 : 1 });
  });
  it.each(["primary_phone", "customer_phones"])("preserves phone-matched data when %s assigns the number to another customer", async source => {
    customer(); customer("other", source === "primary_phone" ? "+972501234567" : "0507654321");
    if (source === "customer_phones") insert("customer_phones", { phone: "0501234567", customer_id: "other" });
    const hash = await sha256Hex("0501234567");
    insert("console_records", { kind: "learner-phone-links", id: hash.slice(0, 24), body: JSON.stringify({ customer_id: "other", phone: "0501234567" }), created_at: now, updated_at: now });
    insert("ivr_voicemails", { id: "other-vm", system_phone: "system", file_id: "file", customer_id: "other", caller_key: hash, created_at: now, intake_day: "2026-11-19", audio_ready: 1 });
    insert("callback_requests", { id: "other-callback", phone: "0501234567", name: "שם", for_whom: "self", goal: "lesson", timing: "now", source: "test", consent_at: now, created_at: now, updated_at: now });
    event("sales-followups", { callback_id: "other-callback" });
    const b = new BusinessStore(env.DB);
    await b.putSetting("portal-auth:other", { phone: "0501234567" });
    const deleteAudio = vi.fn(); env.VOICEMAIL_AUDIO = { delete: deleteAudio } as any;
    expect((await reset()).status).toBe(200);
    expect(sql.prepare("SELECT id FROM ivr_voicemails").get()).toMatchObject({ id: "other-vm" });
    expect(sql.prepare("SELECT id FROM callback_requests").get()).toMatchObject({ id: "other-callback" });
    expect(await b.setting("portal-auth:other")).toEqual({ phone: "0501234567" });
    expect(sql.prepare("SELECT id FROM console_records WHERE kind='learner-phone-links'").get()).toMatchObject({ id: hash.slice(0, 24) });
    expect(deleteAudio).not.toHaveBeenCalled();
  });
  it.each(["issued", "awaiting_settlement", "selected", "paid"])("handles %s payment orders before reset", async state => {
    customer();
    insert("payment_orders", { id: "order", call_id: "payment-call", customer_id: "person1", package_id: "p", snapshot: "{}", amount_agorot: 100, vat_rate: 0, state, created_at: now, updated_at: now });
    const blocked = ["issued", "awaiting_settlement"].includes(state);
    const response = await reset(); expect(response.status).toBe(blocked ? 409 : 200);
    if (blocked) expect((await response.json() as any).detail).toBe("לא ניתן למחוק לקוח עם תשלום הממתין לסליקה. יש להמתין להשלמת התשלום או לביטולו.");
    expect(sql.prepare("SELECT COUNT(*) AS n FROM payment_orders").get()).toMatchObject({ n: blocked ? 1 : 0 });
  });
  it("requires admin, owner role, exact confirmation, and returns 404 after reset", async () => {
    customer();
    expect((await reset("0501234567", "person1", {})).status).toBe(401);
    insert("admin_users", { id: "staff", username: "staff", display_name: "staff", role: "staff", created_at: now });
    insert("admin_sessions", { token_hash: await sha256Hex("a".repeat(64)), user_id: "staff", created_at: now, expires_at: "2099-01-01" });
    expect((await reset("0501234567", "person1", { Cookie: "admin_session=" + "a".repeat(64), Origin: "https://speakcall.app" })).status).toBe(403);
    for (const value of ["wrong", null, 501234567]) expect((await reset(value)).status).toBe(400);
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(404);
  });
  it.each(["call_customers", "sessions"])("blocks a live call linked through %s", async (source) => {
    customer(); session();
    if (source === "sessions") sql.prepare("DELETE FROM call_customers").run();
    insert("active_calls", { call_id: "call1", profile_id: "teacher1", owner_id: "do", acquired_at: 0, lease_expires_at: Date.now() / 1000 + 60 });
    const response = await reset(); expect(response.status).toBe(409);
    expect((await response.json() as any).detail).toBe("לא ניתן למחוק לקוח במהלך שיחה פעילה. יש לסיים את השיחה ולנסות שוב.");
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 1 });
  });
  it.each(["active", "past_due", "pending", "failed"])("blocks a provider-backed %s standing order", async (state) => {
    customer();
    insert("standing_orders", { id: "standing", customer_id: "person1", package_id: "p", snapshot: "{}", monthly_agorot: 100, first_order_id: "o", state, keva_id: "provider-standing-order", created_at: now, updated_at: now });
    expect((await reset()).status).toBe(409);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM standing_orders").get()).toMatchObject({ n: 1 });
  });
  it.each(["active", "past_due", "pending", "failed"])("handles %s standing orders without a provider id", async state => {
    customer();
    insert("standing_orders", { id: "standing", customer_id: "person1", package_id: "p", snapshot: "{}", monthly_agorot: 100, first_order_id: "o", state, provider_ref: "checkout-reference", created_at: now, updated_at: now });
    expect((await reset()).status).toBe(["active", "past_due"].includes(state) ? 409 : 200);
  });
  it.each(["active", "paused", "past_due"])("blocks a %s owned recurring subscription", async (status) => {
    customer(); planAndSubscription("person1", status);
    expect((await reset()).status).toBe(409);
  });
  it("blocks reset until another owner's family membership is removed", async () => {
    customer(); customer("owner", "0507654321"); planAndSubscription("owner", "active");
    insert("subscription_members", { subscription_id: "sub", customer_id: "person1", added_at: now });
    const response = await reset();
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("יש להסיר את הלקוח מהמנוי המשפחתי תחילה");
    expect(sql.prepare("SELECT * FROM subscriptions").get()).toMatchObject({ id: "sub", customer_id: "owner", status: "active" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM subscription_members").get()).toMatchObject({ n: 1 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 2 });
  });
  it("preserves usage charged to another customer's receipt after family membership removal", async () => {
    customer(); customer("owner", "0507654321");
    insert("sales_receipts", { id: "family-receipt", customer_id: "owner", package_id: "p", product: "school", reference: "family-ref", amount_ils: 100, vat_rate: 0, minutes: 60, expires_at: now, created_at: now });
    insert("usage_allocations", { call_id: "family-call", customer_id: "person1", product: "school", receipt_id: "family-receipt", reserved_seconds: 120, billed_seconds: 120, created_at: now });
    expect((await reset()).status).toBe(200);
    expect(sql.prepare("SELECT billed_seconds FROM usage_allocations").get()).toMatchObject({ billed_seconds: 120 });
    expect(sql.prepare("SELECT customer_id FROM sales_receipts").get()).toMatchObject({ customer_id: "owner" });
  });
  it("allows an active prepaid entitlement that has no recurring billing", async () => {
    customer(); planAndSubscription("person1", "active");
    sql.prepare("UPDATE plans SET billing='prepaid'").run();
    expect((await reset()).status).toBe(200);
  });
  it("supports id confirmation for a customer without a phone", async () => {
    insert("customers", { id: "email-only", name: "שם", created_at: now, updated_at: now });
    expect((await reset("email-only", "email-only")).status).toBe(200);
  });
  it("clears old preferences and sessions even when the recreated phone gets the same deterministic id", async () => {
    const b = new BusinessStore(env.DB);
    const oldId = await b.identifyCall("0501234567", "old-call", "ivr");
    await b.savePreference(oldId, { plan: { level: "beginner" }, intro_school_seen: true });
    session();
    sql.prepare("UPDATE sessions SET student_id=?").run(oldId);
    sql.prepare("UPDATE call_customers SET customer_id=? WHERE call_id='call1'").run(oldId);
    expect((await reset("0501234567", oldId)).status).toBe(200);
    const freshId = await b.identifyCall("0501234567", "fresh-call", "ivr");
    expect(freshId).toBe(oldId);
    expect(await b.loadContext("preferences:" + freshId)).toEqual({ last_verified_caller: "0501234567" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE student_id=?").get(freshId)).toMatchObject({ n: 0 });
    await startAdEntry(b, new ProgressStore(env.DB), {} as any, "fresh-call", freshId, "test");
    expect(await b.loadContext("fresh-call")).toMatchObject({ ad_new_caller: true });
  });
  it("rolls back all D1 deletions and audit if a later deletion fails", async () => {
    customer(); session();
    insert("ivr_voicemails", { id: "vm", system_phone: "system", file_id: "file", customer_id: "person1", caller_key: "hash", created_at: now, intake_day: "2026-11-19", audio_ready: 1 });
    const deleteAudio = vi.fn(); env.VOICEMAIL_AUDIO = { delete: deleteAudio } as any;
    sql.exec("CREATE TRIGGER prevent_delete BEFORE DELETE ON customers BEGIN SELECT RAISE(ABORT,'test failure'); END");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await reset();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ detail: "מחיקת הלקוח נכשלה עקב שגיאת שרת. נסו שוב או פנו לתמיכה." });
    expect(log).toHaveBeenCalledWith("crm_customer_reset_failed", expect.objectContaining({ message: "test failure" }));
    expect(sql.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toMatchObject({ n: 1 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM console_audit").get()).toMatchObject({ n: 0 });
    expect(deleteAudio).not.toHaveBeenCalled();
  });
  it("persists recording deletion after a failed reset cleanup and cron retries without playback access", async () => {
    customer(); session();
    sql.exec("UPDATE sessions SET started_at='2000-01-01',ended_at='2000-01-01'; UPDATE call_customers SET created_at='2000-01-01'");
    insert("call_recordings", { call_id: "call1", profile_id: "teacher1", customer_id: "person1", r2_key: "recordings/call1.ulaw", bytes: 8000, duration_ms: 1000, created_at: now });
    const deleteAudio = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    env.VOICEMAIL_AUDIO = { delete: deleteAudio } as any;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await reset()).status).toBe(200);
    expect(sql.prepare("SELECT * FROM call_recordings").all()).toHaveLength(0);
    expect(sql.prepare("SELECT r2_key FROM recording_deletions").all()).toEqual([{ r2_key: "recordings/call1.ulaw" }]);
    expect((await request("recordings/call1/audio")).status).toBe(404);
    await cleanupRecordings(env);
    expect(deleteAudio).toHaveBeenCalledTimes(2);
    expect(sql.prepare("SELECT * FROM recording_deletions").all()).toHaveLength(0);
  });
  it("rolls back queued recording deletions with a failed reset transaction", async () => {
    customer();
    insert("call_recordings", { call_id: "old", profile_id: "teacher1", customer_id: "person1", r2_key: "recordings/old.ulaw", bytes: 8000, duration_ms: 1000, created_at: now });
    sql.exec("CREATE TRIGGER prevent_queue BEFORE INSERT ON recording_deletions BEGIN SELECT RAISE(ABORT,'queue failure'); END");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await reset()).status).toBe(500);
    expect(sql.prepare("SELECT * FROM call_recordings").all()).toHaveLength(1);
    expect(sql.prepare("SELECT * FROM customers").all()).toHaveLength(1);
  });
  it("retention atomically revokes expired recordings and retains failed R2 deletions for cron retry", async () => {
    insert("call_recordings", { call_id: "old", profile_id: "t", customer_id: "c", r2_key: "recordings/old.ulaw", bytes: 8000, duration_ms: 1000, created_at: "2000-01-01" });
    const deleteAudio = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    env.VOICEMAIL_AUDIO = { delete: deleteAudio } as any;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await cleanupRecordings(env);
    expect(sql.prepare("SELECT * FROM call_recordings").all()).toHaveLength(0);
    expect(sql.prepare("SELECT * FROM recording_deletions").all()).toHaveLength(1);
    expect((await request("recordings/old/audio")).status).toBe(404);
    await cleanupRecordings(env);
    expect(deleteAudio).toHaveBeenCalledWith("recordings/old.ulaw");
    expect(sql.prepare("SELECT * FROM recording_deletions").all()).toHaveLength(0);
  });
  it("retains reset deletion targets when R2 is not bound until a later cleanup", async () => {
    customer();
    insert("call_recordings", { call_id: "old", profile_id: "t", customer_id: "person1", r2_key: "recordings/old.ulaw", bytes: 8000, duration_ms: 1000, created_at: now });
    expect((await reset()).status).toBe(200);
    expect((await request("recordings/old/audio")).status).toBe(404);
    expect(sql.prepare("SELECT * FROM recording_deletions").all()).toHaveLength(1);
    const deleteAudio = vi.fn().mockResolvedValue(undefined);
    env.VOICEMAIL_AUDIO = { delete: deleteAudio } as any;
    await cleanupRecordings(env);
    expect(deleteAudio).toHaveBeenCalledWith("recordings/old.ulaw");
    expect(sql.prepare("SELECT * FROM recording_deletions").all()).toHaveLength(0);
  });
  it.each([true, false])("succeeds and logs best-effort audio cleanup failure with R2 binding %s", async binding => {
    customer();
    insert("ivr_voicemails", { id: "vm", system_phone: "system", file_id: "file", customer_id: "person1", caller_key: "hash", created_at: now, intake_day: "2026-11-19", audio_ready: 1 });
    if (binding) env.VOICEMAIL_AUDIO = { delete: vi.fn().mockImplementation(async () => {
      expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 0 });
      throw new Error("unavailable");
    }) } as any;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await reset();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ r2_objects: 0 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM customers").get()).toMatchObject({ n: 0 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM console_audit").get()).toMatchObject({ n: 1 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("crm_reset_audio_cleanup_failed"));
  });
  it("deletes the full linked history in FK-safe order and makes the phone a fresh caller", async () => {
    customer("other", "0507654321");
    const b = new BusinessStore(env.DB);
    insert("console_records", { kind: yiddishMaterialsKind("other"), id: "other-list", body: '{"name":"other"}', created_at: now, updated_at: now });
    await b.saveContext(yiddishPreferencesKey("other"), { material_id: "other-list" });
    const baseline = Object.fromEntries((sql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(({ name }) => [name, (sql.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as any).n]));
    customer(); session(); planAndSubscription();
    insert("console_records", { kind: yiddishMaterialsKind("person1"), id: "old-list", body: "{}", created_at: now, updated_at: now });
    await b.saveContext(yiddishPreferencesKey("person1"), { material_id: "old-list" });
    await b.savePreference("person1", { plan: { level: "beginner" }, intro_school_seen: true, email: "yael@example.test" });
    await b.savePreference("other", { intro_school_seen: true });
    const phoneHash = await sha256Hex("0501234567");
    for (const id of ["person1", phoneHash.slice(0, 24)]) insert("console_records", { kind: "learner-phone-links", id, body: "{}", created_at: now, updated_at: now });
    insert("customer_phones", { phone: "0501234567", customer_id: "person1" });
    for (const kind of ["enrollments", "ivr-events", "ad-entries", "sales-followups", "learner-phone-links"]) event(kind, { call_id: "call1", phone: "0501234567", callback_id: "cb" });
    for (const kind of ["learner-teachers:person1", "learner-materials:person1"]) event(kind, {});
    await b.saveContext("call1", { plan: "old" }); await b.saveContext("payments:call1", { value: "old" });
    await b.putSetting("portal-auth:challenge", { phone: "0501234567", linkCustomer: "person1" });
    await b.putSetting("portal-email:challenge", { email: "yael@example.test" });
    await b.putSetting("voice-ticket:ticket", { customerId: "person1" });
    await b.putSetting("economics", { usd_ils: 4 });
    insert("api_quota", { month: "2026-11", api: "global", used: 10 });
    insert("sales_receipts", { id: "receipt", customer_id: "person1", package_id: "p", product: "school", reference: "ref", amount_ils: 100, vat_rate: 0, minutes: 60, expires_at: now, created_at: now, subscription_id: "sub" });
    insert("payment_orders", { id: "order", call_id: "call1", customer_id: "person1", package_id: "p", snapshot: "{}", amount_agorot: 100, vat_rate: 0, state: "paid", receipt_id: "receipt", entitlement_id: "sub", created_at: now, updated_at: now });
    insert("payment_issues", { id: "issue", order_id: "order", kind: "test", message: "test", created_at: now });
    insert("installment_grants", { order_id: "order", month_index: 1, due_at: now, receipt_id: "receipt" });
    insert("standing_orders", { id: "standing", customer_id: "person1", package_id: "p", snapshot: "{}", monthly_agorot: 100, first_order_id: "order", state: "cancelled", entitlement_id: "sub", created_at: now, updated_at: now });
    insert("invoices", { id: "invoice", customer_id: "person1", subscription_id: "sub", amount_agorot: 100, status: "paid", issued_at: now, created_at: now });
    insert("subscription_members", { subscription_id: "sub", customer_id: "other", added_at: now });
    insert("subscription_renewals", { reference: "renewal", subscription_id: "sub", period_start: now, created_at: now });
    insert("subscription_billing_locks", { subscription_id: "sub", token: "token", created_at: now });
    insert("usage_allocations", { call_id: "call1", customer_id: "person1", product: "school-opening", receipt_id: "receipt", reserved_seconds: 120, billed_seconds: 120, created_at: now });
    insert("portal_tokens", { token_hash: "portal", customer_id: "person1", expires_at: now });
    insert("app_login_codes", { customer_id: "person1", code_hash: "code", expires_at_ms: 1, created_at: now });
    insert("app_sessions", { token_hash: "app", customer_id: "person1", expires_at_ms: 1, created_at: now });
    insert("customer_settings", { customer_id: "person1", body: "{}", updated_at: now });
    insert("learning_lessons", { customer_id: "person1", call_id: "call1", plan_json: "{}", created_at: now });
    insert("learning_targets", { customer_id: "person1", kind: "vocabulary", target_id: "word", body: "{}" });
    insert("learning_batches", { customer_id: "person1", call_id: "call1", activity_id: "activity", created_at: now });
    insert("learning_results", { customer_id: "person1", call_id: "call1", activity_id: "activity", kind: "vocabulary", target_id: "word", score: 100 });
    insert("learning_exposures", { customer_id: "person1", call_id: "call1", target_id: "word", count: 1 });
    insert("callback_requests", { id: "cb", phone: "+972501234567", name: "שם", for_whom: "self", goal: "lesson", timing: "now", source: "test", consent_at: now, created_at: now, updated_at: now });
    insert("ivr_voicemails", { id: "vm", system_phone: "system", file_id: "file", customer_id: "person1", caller_key: phoneHash, created_at: now, intake_day: "2026-11-19", audio_ready: 1 });
    const r2Delete = vi.fn().mockResolvedValue(undefined); env.VOICEMAIL_AUDIO = { delete: r2Delete } as any;
    insert("analytics_events", { id: "analytics", event: "sign_up", ts: now, origin: "server", visitor_id: "v", session_id: "s", path: "/", referrer: "", first_touch: "{}", last_touch: "{}", meta: "{}", customer_id: "person1", reference: "person1" });
    insert("analytics_attribution", { kind: "sign_up", reference: "person1", attribution: "{}" });
    insert("active_calls", { call_id: "call1", profile_id: "teacher1", owner_id: "expired", acquired_at: 0, lease_expires_at: 1 });
    insert("conversation_turns", { call_id: "call1", profile_id: "teacher1", created_at: now, direction: "learner", text: "hello" });
    insert("diagnostic_events", { call_id: "call1", profile_id: "teacher1", created_at: now, event_type: "test", details_json: "{}" });
    insert("latency_events", { call_id: "call1", profile_id: "teacher1", created_at: now, event_name: "test", since_call_start_ms: 0, since_previous_ms: 0 });
    insert("prompt_snapshots", { call_id: "call1", profile_id: "teacher1", created_at: now, fingerprint: "test", system_instruction: "old", opening_message: "old", history_context: "old", setup_json: "{}" });
    insert("navigation_usage_events", { call_id: "call1", profile_id: "teacher1", channel: "phone", model: "test", reported_at: now, usage_json: "{}" });
    insert("navigation_call_costs", { call_id: "call1", profile_id: "teacher1", computed_at: now, summary_json: "{}" });
    insert("navigation_devices", { device_id: "device", traccar_device_id: 1, label: "device", created_at: now });
    insert("navigation_assignments", { customer_id: "person1", device_id: "device", updated_at: now });
    insert("navigation_destinations", { id: "destination", customer_id: "person1", label: "home", address: "test", created_at: now, updated_at: now });
    insert("navigation_trips", { id: "trip", customer_id: "person1", device_id: "device", destination_label: "home", destination_address: "test", created_at_ms: 1, updated_at_ms: 1 });
    const response = await reset();
    expect(response.status).toBe(200);
    const result = await response.json() as any;
    expect(result.deleted).toMatchObject({ customers: 1, customer_phones: 1, sessions: 1, installment_grants: 1, subscriptions: 1, callback_requests: 1, learning_results: 1 });
    for (const table of Object.keys(result.deleted).filter(t => t !== "console_settings")) expect(sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toMatchObject({ n: baseline[table] });
    expect(r2Delete).toHaveBeenCalledWith(["voicemails/vm.mp3"]);
    const audit = sql.prepare("SELECT action,entity_id FROM console_audit").get() as any;
    expect(audit.entity_id).toBe("person1"); expect(JSON.parse(audit.action)).toMatchObject({ action: "crm_customer_reset", actor: "bearer", counts: result.deleted });
    expect(audit.action).not.toContain("0501234567");
    expect(await b.setting("economics")).toEqual({ usd_ils: 4 });
    expect(await b.list(yiddishMaterialsKind("person1"))).toEqual([]);
    expect(await b.loadContext(yiddishPreferencesKey("person1"))).toEqual({});
    expect(await b.record(yiddishMaterialsKind("other"), "other-list")).toEqual({ name: "other" });
    expect(await b.loadContext(yiddishPreferencesKey("other"))).toEqual({ material_id: "other-list" });
    expect(await b.loadContext("preferences:other")).toEqual({ intro_school_seen: true });
    expect(sql.prepare("SELECT used FROM api_quota").get()).toMatchObject({ used: 10 });
    const freshId = await b.identifyCall("+972501234567", "fresh-call", "ivr");
    expect(await b.loadContext("preferences:" + freshId)).toEqual({ last_verified_caller: "0501234567" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE student_id=?").get(freshId)).toMatchObject({ n: 0 });
    await startAdEntry(b, new ProgressStore(env.DB), {} as any, "fresh-call", freshId, "test");
    expect(await b.loadContext("fresh-call")).toMatchObject({ ad_new_caller: true });
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

describe("CRM status priority", () => {
  const base = { paid: false, callback: false, offered: false, activity: false, longest: 120, last: now, sessions: 0 };
  it("handles new, trial, short and inactive sessions and priority", () => {
    expect(deriveStatus(base)).toBe("new");
    expect(deriveStatus({ ...base, sessions: 1, activity: true })).toBe("trial");
    expect(deriveStatus({ ...base, sessions: 1, activity: true, longest: SHORT_SESSION_SECONDS })).toBe("dropped");
    expect(deriveStatus({ ...base, sessions: 1, activity: true, last: new Date(Date.now() - (INACTIVE_DAYS + 1) * 86400000).toISOString() })).toBe("dropped");
    expect(deriveStatus({ ...base, offered: true, activity: true })).toBe("offer_no_buy");
    expect(deriveStatus({ ...base, offered: true, callback: true })).toBe("callback_pending");
    expect(deriveStatus({ ...base, paid: true, callback: true, offered: true })).toBe("paying");
  });
});
describe("CRM read-only endpoints", () => {
  it("counts returning customers once on every day they were active", async () => {
    customer(); session();
    const earlier = new Date(Date.parse(now) - 2 * 86400000).toISOString();
    event("ivr-events", { route: "main", at: earlier });
    event("ivr-events", { route: "school", at: earlier });
    const { days } = await (await request("analytics")).json() as any;
    expect(days).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: earlier.slice(0, 10), active: 1, calls: 0 }),
      expect.objectContaining({ date: now.slice(0, 10), active: 1, calls: 1 }),
    ]));
  });
  it("requires admin and handles empty/not found/invalid filters/methods", async () => {
    expect((await request("people", false)).status).toBe(401);
    expect(await (await request("people")).json()).toMatchObject({ items: [], total: 0, cursor: null, counts: { paying: 0 } });
    for (const path of ["people/missing", "calls/missing/transcript"]) expect((await request(path)).status).toBe(404);
    for (const query of ["limit=0", "limit=201", "limit=no", "status=invalid", "cursor=missing"]) expect((await request("people?" + query)).status).toBe(422);
    expect((await request("people", true, "POST")).status).toBe(405);
  });
  it("serves both unified CRM routes without external fonts and preserves legacy HTML", async () => {
    env.ASSETS = { fetch: async () => new Response('<html><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Heebo"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><div>שלום</div></html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher;
    const crm = await worker.fetch(new Request('https://speakcall.app/dashboard/crm'), env);
    expect(await crm.text()).not.toContain('fonts.google');
    const old = await worker.fetch(new Request('https://speakcall.app/dashboard'), env);
    expect(await old.text()).not.toContain('fonts.googleapis.com');
    const legacy = await worker.fetch(new Request('https://speakcall.app/dashboard/legacy'), env);
    expect(await legacy.text()).toContain('fonts.googleapis.com');
  });
  it("matches scheduled callbacks by normalized phone and includes typed-only/JSON-only people", async () => {
    customer();
    sql.prepare("INSERT INTO customers(id,name,created_at,updated_at) VALUES ('typed','לקוח מטבלה',?,?)").run(now, now);
    sql.prepare("INSERT INTO console_records VALUES ('customers','json',?,?,?)").run(JSON.stringify({ name: "לקוח ממסמך", phone: "0502222222" }), now, now);
    sql.prepare("INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,source,consent_at,status,created_at,updated_at) VALUES ('cb','+972501234567','בדיקה','self','תרגול','now','אתר',?,'queued',?,?)").run(now, now, now);
    const result = await (await request('people')).json() as any;
    expect(result.total).toBe(3);
    expect(result.items.find((p: any) => p.id === 'person1').status).toBe('callback_pending');
    const card = await (await request('people/person1')).json() as any;
    expect(card.journey).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'callback', label: 'בקשה לשיחה חוזרת' })]));
  });
  it("merges typed+JSON once, aggregates costs, supports filters/counts and stable pagination", async () => {
    customer(); customer("person2", "0507654321"); session();
    event("ad-entries", { call_id: "call1", campaign: "pirsumofon-news" });
    sql.prepare("INSERT INTO console_settings VALUES ('economics',?)").run(JSON.stringify({ usd_ils: 4, forecast_cost_per_minute: 0.2 }));
    const result = await (await request("people?limit=1")).json() as any;
    expect(result).toMatchObject({ total: 2, cursor: "person1", counts: { trial: 1, new: 1 } });
    expect(result.items[0]).toMatchObject({ name: "יעל כהן", phone: "0501234567", calls_count: 1, minutes_used: 2, total_cost_ils: 0.8, ad_source: "pirsumofon-news", channels: ["phone", "web"] });
    expect((await (await request("people?limit=1&cursor=person1")).json() as any).items[0].id).toBe("person2");
    expect((await (await request("people?q=yael&source=pirsumofon-news&status=trial")).json() as any).items).toHaveLength(1);
    expect((await (await request("people?q=missing")).json() as any).items).toEqual([]);
  });
  it("shows the latest voice estimate on admin lists, keeping teacher choices on the card", async () => {
    customer(); customer("person2", "0500000002");
    const save = (body: unknown) => sql.prepare("INSERT OR REPLACE INTO console_settings VALUES ('ivr:preferences:person1',?)").run(JSON.stringify(body));
    const card = async (id = "person1") => await (await request("people/" + id)).json() as any;
    save({ voice_estimate: "male", teacher_voices: { private_profile: "daniel", other: "noa", third: "daniel", unknown: "invalid" }, secret: "never-display" });
    const first = await card();
    expect(first).toMatchObject({ voice_estimate: "male", teacher_voices: ["noa", "daniel"] });
    expect(JSON.stringify(first)).not.toMatch(/private_profile|never-display/);
    expect(await card("person2")).toMatchObject({ voice_estimate: null, teacher_voices: [] });
    const list = (await (await request("people")).json() as any).items;
    expect(list).toEqual(expect.arrayContaining([expect.objectContaining({id:"person1",voice_estimate:"male"}),expect.objectContaining({id:"person2",voice_estimate:null})]));
    expect(JSON.stringify(list)).not.toMatch(/teacher_voices|private_profile|never-display/);
    expect((await request("active-calls")).ok).toBe(true);
    expect((await request("people/person1", false)).ok).toBe(false);
    save({ voice_estimate: "female", teacher_voices: { basic: "daniel" } });
    expect(await card()).toMatchObject({ voice_estimate: "female", teacher_voices: ["daniel"] });
    save({ voice_estimate: "female", teacher_voices: { basic:"ariel", advanced:"adam", duplicate:"adam",
      a:"jonathan", b:"ethan", c:"michael", d:"david", unknown:"constructor" } });
    expect(await card()).toMatchObject({ voice_estimate: "female",
      teacher_voices: ["adam", "david", "jonathan", "ethan", "michael", "ariel"] });
    save({ voice_estimate: "noa", teacher_voices: ["daniel"] });
    expect(await card()).toMatchObject({ voice_estimate: null, teacher_voices: [] });
  });
  it("falls back to saved preference email for cards and search without replacing profile email", async () => {
    customer();
    sql.prepare("INSERT INTO console_settings VALUES ('ivr:preferences:person1',?)").run(JSON.stringify({ email: "phone@example.test" }));
    expect((await (await request("people/person1")).json() as any).email).toBe("yael@example.test");
    sql.prepare("UPDATE console_records SET body=? WHERE kind='customers' AND id='person1'").run(JSON.stringify({ name: "יעל", phone: "0501234567" }));
    expect((await (await request("people/person1")).json() as any).email).toBe("phone@example.test");
    expect((await (await request("people?q=PHONE%40example.test")).json() as any).items).toHaveLength(1);
    sql.prepare("UPDATE console_settings SET body='not-json' WHERE id='ivr:preferences:person1'").run();
    expect((await (await request("people/person1")).json() as any).email).toBe("");
    expect((await (await request("people?q=phone%40example.test")).json() as any).items).toEqual([]);
  });
  it("derives callback/offer/payer from persisted records and preserves precedence", async () => {
    customer(); event("ivr-events", { route: "sales" });
    expect((await (await request("people")).json() as any).items[0].status).toBe("offer_no_buy");
    event("sales-followups", { type: "lesson", status: "pending" });
    expect((await (await request("people")).json() as any).items[0].status).toBe("callback_pending");
    sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('r1','person1','p1','school','test',59,0.18,100,?,?)").run(now, now);
    expect((await (await request("people")).json() as any).items[0]).toMatchObject({ status: "paying", revenue_ils: 59 });
    expect(await (await request("analytics")).json()).toMatchObject({ totals: { callbacks_waiting: 1 }, statuses: { paying: 1, callback_pending: 0 } });
  });
  it.each(["queued", "dialing", "done", "dialed", "failed"])("uses the matching callback's %s state instead of a stale lesson followup", async (status) => {
    customer();
    event("sales-followups", { type: "lesson", status: "pending", callback_id: "lesson-cb" });
    sql.prepare("INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,source,consent_at,status,created_at,updated_at) VALUES ('lesson-cb','+972501234567','בדיקה','self','תרגול','now','אתר',?,?,?,?)").run(now, status, now, now);
    const expected = ["queued", "dialing"].includes(status) ? "callback_pending" : "offer_no_buy";
    expect((await (await request("people")).json() as any).items[0].status).toBe(expected);
    expect((await (await request("people/person1")).json() as any).status).toBe(expected);
  });
  it("charges estimated telephony only for phone sessions, not web or unclassified sessions", async () => {
    customer(); session("phone"); session("web"); session("unknown");
    sql.prepare("UPDATE call_customers SET channel='web' WHERE call_id='web'").run();
    sql.prepare("DELETE FROM call_customers WHERE call_id='unknown'").run();
    sql.prepare("INSERT INTO console_settings VALUES ('economics',?)").run(JSON.stringify({ usd_ils: 4, forecast_cost_per_minute: 0.2 }));
    const card = await (await request("people/person1")).json() as any;
    expect(card.calls.find((c: any) => c.call_id === "phone")).toMatchObject({ telephony_cost_ils: 0.4, total_cost_ils: 0.8 });
    for (const id of ["web", "unknown"]) expect(card.calls.find((c: any) => c.call_id === id)).toMatchObject({ telephony_cost_ils: 0, telephony_rate_ils: 0, total_cost_ils: 0.4 });
    expect(card.total_cost_ils).toBe(1.6);
    expect((await (await request("people")).json() as any).items[0].total_cost_ils).toBe(1.6);
  });
  it("lists only this customer's service recordings separately from lessons and plays the encoded id as authenticated WAV", async () => {
    customer();
    const recording = (id: string, owner = "person1", profile = "service-faq") =>
      insert("call_recordings", { call_id: id, profile_id: profile, customer_id: owner, r2_key: id + ".ulaw", bytes: 8000, duration_ms: 1000, created_at: now });
    recording("service-faq:1:call1"); recording("service-faq:2:call1");
    recording("service-faq:1:other", "person2"); recording("call1", "person1", "teacher1");
    const card = await (await request("people/person1")).json() as any;
    expect(card.service_recordings).toEqual([2,1].map(run => ({ call_id: "service-faq:" + run + ":call1", created_at: now, duration_ms: 1000 })));
    expect(card.calls).toEqual([]);
    expect(card.calls_count).toBe(0);
    expect(card.minutes_used).toBe(0);
    expect(await (await request("people")).text()).not.toContain("service_recordings");
    const path = "recordings/" + encodeURIComponent(card.service_recordings[0].call_id) + "/audio";
    expect((await request(path, false)).status).toBe(401);
    const get = vi.fn(async () => ({body: new Response(new Uint8Array(8000)).body}));
    env.VOICEMAIL_AUDIO = { get } as unknown as R2Bucket;
    vi.stubGlobal("FixedLengthStream", class extends TransformStream { constructor() { super(); } });
    try {
      const audio = await request(path);
      expect(audio.status).toBe(200);
      expect(audio.headers.get("Content-Type")).toBe("audio/wav");
      expect(audio.headers.get("Cache-Control")).toBe("no-store");
      expect((await audio.arrayBuffer()).byteLength).toBe(16044);
      expect(get).toHaveBeenCalledWith("service-faq:2:call1.ulaw", { range: { offset: 0, length: 8000 } });
    } finally { vi.unstubAllGlobals(); }
  });
  it("exposes saved recordings in the calls list and requires admin playback authentication", async () => {
    customer(); session();
    insert("call_recordings", { call_id: "call1", profile_id: "teacher1", customer_id: "person1", r2_key: "recordings/call1.ulaw", bytes: 8000, duration_ms: 1000, created_at: now });
    const card = await (await request("people/person1")).json() as any;
    expect(card.calls[0].recording).toBe(true);
    expect((await request("recordings/call1/audio", false)).status).toBe(401);
    expect((await request("recordings/missing/audio")).status).toBe(404);
  });
  it("returns chronological journey/calls, lazy transcript, null recording and empty transcript", async () => {
    customer(); session(); session("empty", null);
    event("ivr-events", { call_id: "call1", route: "main", input: { isaacMain: "2" }, output: { goTo: "/99/2" } });
    const result = await (await request("people/person1")).json() as any;
    expect(result.calls).toHaveLength(2);
    expect(result.calls.find((c: any) => c.call_id === "call1")).toMatchObject({ has_transcript: true, recording: null, ai_cost_usd: 0.1 });
    expect(result.calls[0]).not.toHaveProperty("transcript_json");
    expect(result.journey).toEqual(expect.arrayContaining([expect.objectContaining({ label: "תפריט ראשי", input: { isaacMain: "2" }, destination: "/99/2", call_id: "call1" })]));
    expect(await (await request("calls/call1/transcript")).json()).toMatchObject({ turns: [{ role: "learner", text: "Hello" }], recording: null });
    expect(await (await request("calls/empty/transcript")).json()).toMatchObject({ turns: [] });
  });
  it("provides real analytics, smart multi-term search and sortable customer columns", async () => {
    customer(); customer("person2", "0507654321"); session();
    sql.prepare("UPDATE console_records SET body=? WHERE kind='customers' AND id='person1'").run(JSON.stringify({ name: "יעל כהן", phone: "0501234567", source: "קמפיין נובמבר", notes: "מבקשת שיעור ערב" }));
    const analytics = await (await request("analytics")).json() as any;
    expect(analytics).toMatchObject({ totals: { leads: 2, customers_with_calls: 1, calls: 1, minutes: 2 }, statuses: { trial: 1, new: 1 } });
    expect(analytics.sources).toEqual(expect.arrayContaining([expect.objectContaining({ source: "קמפיין נובמבר", leads: 1, trials: 1 })]));
    expect(analytics.days).toHaveLength(30);
    expect((await (await request("people?q=יעל%20ערב")).json() as any).items).toHaveLength(1);
    const sorted = await (await request("people?sort=name&direction=desc")).json() as any;
    expect(sorted.items.map((p: any) => p.id)).toEqual(["person1", "person2"]);
    expect((await request("people?sort=not-a-column")).status).toBe(422);
  });
  it("excludes translator and navigation activity from the English-school CRM", async () => {
    customer(); session("english"); session("translate"); session("navigate");
    sql.prepare("INSERT INTO bots(id,label,role,created_at,updated_at) VALUES ('translator-bot','תרגומון','translator',?,?),('voice-navigator-live','ניווט','custom',?,?)").run(now, now, now, now);
    sql.prepare("UPDATE call_customers SET bot_id='translator-bot' WHERE call_id='translate'").run();
    sql.prepare("UPDATE call_customers SET bot_id='voice-navigator-live' WHERE call_id='navigate'").run();
    event("ivr-events", { call_id: "translate", route: "translator" });
    const card = await (await request("people/person1")).json() as any;
    expect(card.calls.map((c: any) => c.call_id)).toEqual(["english"]);
    expect(card).toMatchObject({ calls_count: 1, minutes_used: 2, card_payment: { available: false } });
    expect(card.journey.some((step: any) => step.call_id === "translate" || step.call_id === "navigate")).toBe(false);
  });
});

describe("CRM customer editing", () => {
  it("preserves the saved teacher when the profile form omits it", async () => {
    await new BusinessStore(env.DB).save("customers", { name: "לקוח", phone: "0501234567", preferred_bot: "teacher1" }, "person1");
    const update = (extra: Record<string, string>) => worker.fetch(new Request("https://speakcall.app/v1/admin/business/customers/person1", {
      method: "PUT", headers: { Authorization: "Bearer crm-test-secret", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "לקוח", phone: "0501234567", notes: "הערה", ...extra }),
    }), env);
    expect(await (await update({})).json()).toMatchObject({ notes: "הערה", preferred_bot: "teacher1" });
    expect(await (await update({ preferred_bot: "" })).json()).toMatchObject({ preferred_bot: "" });
  });
});
describe("customer requests to stop automated calls", () => {
  const path = "people/person1/contact-suppression";
  const write = (body: object, auth = true) => worker.fetch(new Request("https://speakcall.app/v1/admin/crm/" + path, {
    method: "POST", headers: { ...(auth ? { Authorization: "Bearer crm-test-secret" } : {}), "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), env);
  const queued = (id: string, phone: string, state = "queued") => insert("callback_requests", {
    id, phone, name: "Caller", for_whom: "self", goal: "test", timing: "scheduled", source: "landing", consent_at: now, status: state,
    attempts: 0, created_at: now, updated_at: now, next_attempt_at: "2026-06-15T09:00:00Z",
  });
  it("requires authenticated explicit confirmation, records a durable idempotent block and cancels queued jobs only", async () => {
    customer();
    const b = new BusinessStore(env.DB);
    await b.save("learner-phone-links", { customer_id: "person1", phone: "0507654321" }, "alias");
    customer("other","0501111111");
    insert("customer_phones", {phone:"0501111111",customer_id:"other"});
    await b.save("learner-phone-links", {customer_id:"person1",phone:"0501111111"}, "stale-other-alias");
    queued("old", "0501234567");
    queued("alias", "0507654321");
    queued("other", "0501111111");
    queued("history", "0501234567", "dialed");
    await b.save("sales-offers", {customer_id:"person1",phone:"0501234567",status:"queued"},"offer");
    await b.save("sales-offers", {customer_id:"other",phone:"0501111111",status:"queued"},"other-offer");
    insert("practice_reminders", { customer_id: "person1", time_local: "12:00", active: 1, source: "lesson", created_at: now, updated_at: now });
    expect((await write({confirm:true},false)).status).toBe(401);
    expect((await write({confirm:false})).status).toBe(400);
    expect(await (await request(path)).json()).toEqual({suppressed:false});
    expect((await write({confirm:true})).status).toBe(200);
    expect(await (await request(path)).json()).toEqual({suppressed:true});
    expect(await isContactSuppressed(env.DB, "+972501234567")).toBe(true);
    expect(await isContactSuppressed(env.DB, "0507654321")).toBe(true);
    expect(await isContactSuppressed(env.DB, "0501111111")).toBe(false);
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:3});
    expect(sql.prepare("SELECT id,status,last_error FROM callback_requests ORDER BY id").all()).toEqual([
      {id:"alias",status:"failed",last_error:CONTACT_SUPPRESSED}, {id:"history",status:"dialed",last_error:null},
      {id:"old",status:"failed",last_error:CONTACT_SUPPRESSED}, {id:"other",status:"queued",last_error:null},
    ]);
    expect(sql.prepare("SELECT active FROM practice_reminders").get()).toEqual({active:0});
    expect((await b.record("sales-offers","offer"))?.status).toBe("suppressed");
    expect((await b.record("sales-offers","other-offer"))?.status).toBe("queued");
    expect((await write({confirm:true})).status).toBe(200);
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:3});
    await b.save("learner-phone-links", { customer_id: "person1", phone: "0509999999" }, "future-alias");
    expect(await isContactSuppressed(env.DB, "0509999999")).toBe(true);
  });
  it("never calls a suppressed number, including future queued jobs and Pirsumfon/summary", async () => {
    customer();
    expect((await write({confirm:true})).status).toBe(200);
    Object.assign(env, { TLIVR_SYSTEM_API_KEY:"test", TLIVR_CALLBACK_EXTENSION_ID:"123", TLIVR_SYSTEM_PHONE:"0765673575", GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"{}" });
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const audio = vi.fn().mockResolvedValue(new Uint8Array(100000));
    vi.useFakeTimers({toFake:["Date"]}).setSystemTime(new Date("2026-06-15T10:00:00Z"));
    try {
      queued("future", "0501234567");
      expect(await dispatchCallbacks(env)).toMatchObject({sent:0});
      expect(sql.prepare("SELECT status,last_error FROM callback_requests WHERE id='future'").get()).toEqual({status:"failed",last_error:CONTACT_SUPPRESSED});
      await pingPirsumfonCaller(env,"never-ping","0501234567");
      expect(await callWithLessonSummary(env,"0501234567","never-summary",audio,new Date())).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
      expect(audio).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
});

it("surfaces non-silent voicemail as a distinct stable service task and retains explicit completion", async () => {
  customer();
  const id = "a".repeat(64);
  for (const [vm,status] of [[id,"ready"],["b".repeat(64),"no_speech"],["c".repeat(64),"transcription_failed"]]) {
    insert("ivr_voicemails", { id:vm, system_phone:"system", file_id:vm, customer_id:"person1", caller_key:"hash", created_at:"2025-01-01T10:00:00Z", intake_day:"2025-01-01", status });
  }
  const list = await (await request("care")).json() as any[];
  expect(list.map(item=>item.id).sort()).toEqual(["voicemail:"+id,"voicemail:"+"c".repeat(64)].sort());
  expect(await (await request("care/person1")).json()).toHaveLength(2);
  expect(sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind='crm-care'").get()).toEqual({n:0});
  const completion = await worker.fetch(new Request("https://speakcall.app/v1/admin/crm/care/person1", {
    method:"POST",headers:{Authorization:"Bearer crm-test-secret","Content-Type":"application/json"},
    body:JSON.stringify({action:"close",id:"voicemail:"+id,title:"טופל"})
  }),env);
  expect(completion.status).toBe(200);
  expect(await (await request("care")).json()).toHaveLength(1);
  expect(await (await request("care/person1")).json()).toEqual(expect.arrayContaining([expect.objectContaining({id:"voicemail:"+id,closed:expect.any(String),outcome:"טופל"})]));
  expect(await (await request("voicemails?customer_id=person1")).json()).toMatchObject({items:expect.arrayContaining([expect.objectContaining({id,status:"ready",care_closed_at:expect.any(String)})])});
});

it("keeps internal notes off the queue and records completion without dispatching calls", async () => {
  customer();
  const path = "care/person1";
  const write = (body: object) => worker.fetch(new Request("https://speakcall.app/v1/admin/crm/" + path, {
    method: "POST", headers: { Authorization: "Bearer crm-test-secret", "Content-Type":"application/json" },
    body: JSON.stringify(body),
  }), env);
  const created = await write({action:"task", due:"2025-01-01",title:"בדיקת רמה"});
  expect(created.status).toBe(200);
  const task = await created.json() as {id:string};
  expect((await write({action:"note",title:"הערה פנימית"})).status).toBe(200);
  expect(await (await request("care")).json()).toHaveLength(1);
  expect((await write({id:task.id,action:"postpone",due:"2099-01-01"})).status).toBe(200);
  expect(await (await request("care")).json()).toHaveLength(0);
  expect((await write({id:task.id,action:"close",title:"הרמה מתאימה"})).status).toBe(200);
  expect(await (await request(path)).json()).toEqual(expect.arrayContaining([expect.objectContaining({id:task.id, closed:expect.any(String), by:expect.any(String),outcome:"הרמה מתאימה"})]));
  expect((await write({id:task.id,action:"close",title:"שוב"})).status).toBe(409);
  expect(sql.prepare("SELECT COUNT(*) AS n FROM callback_requests").get()?.n).toBe(0);
});

describe('canonical CRM payment records', () => {
  function receipt(id: string, customerId = 'person1') {
    sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES (?,?, 'p1','school',?,59,.18,100,?,?)").run(id,customerId,'ref-'+id,now,now);
  }
  it('requires authentication and distinguishes recorded entitlement, confirmed payment, and reversal', async () => {
    customer(); receipt('recorded'); receipt('paid'); receipt('reversed');
    sql.prepare("INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,transaction_id,receipt_id,created_at,updated_at) VALUES ('p','call','person1','p1','{}',5900,.18,'paid','tx','paid',?,?)").run(now,now);
    sql.prepare("UPDATE sales_receipts SET payment_reversed_at=? WHERE id='reversed'").run(now);
    expect((await request('payments',false)).status).toBe(401);
    const response = await request('payments'); expect(response.status).toBe(200);
    const {items} = await response.json() as any;
    expect(items.map((row: any)=>[row.id,row.state])).toEqual([['paid','verified'],['recorded','recorded'],['reversed','reversed']]);
    expect(items[0]).toMatchObject({customer_id:'person1',customer_name:'יעל כהן',phone:'0501234567',amount_ils:59});
    const person = await (await request('people/person1')).json();
    expect(person).toMatchObject({verified_revenue_ils:59, latest_payment:{id:'paid',amount_ils:59}});
  });
  it('scopes records by customer and id and returns recurring amounts in shekels', async () => {
    customer(); customer('person2','0509999999'); receipt('one'); receipt('two','person2');
    const data = await (await request('payments?customer=person1&id=two')).json() as any;
    expect(data.items).toEqual([]);
    sql.prepare("INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,created_at,updated_at) VALUES ('standing','person1','p1','{}',5900,'initial','active',?,?)").run(now,now);
    const recurring = await (await request('payments?kind=standing&customer=person1')).json() as any;
    expect(recurring.items).toHaveLength(1);
    expect(recurring.items[0]).toMatchObject({id:'standing',amount_ils:59,state:'active',customer_name:'יעל כהן'});
    expect((await request('payments',true,'POST')).status).toBe(405);
  });
});

describe("marketing campaign recipient preflight", () => {
  const owner = { Authorization: "Bearer crm-test-secret" };
  const post = (text: unknown, auth: Record<string, string> = owner) => worker.fetch(new Request("https://speakcall.app/v1/admin/crm/campaign-preflight", {
    method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify({ text }),
  }), env);
  const suppress = (kind: string, subject: string) => sql.prepare("INSERT INTO contact_suppressions(kind,subject,requested_at,actor) VALUES (?,?,?,'staff')").run(kind, subject, now);
  it("returns normalized unsuppressed candidates only, deduplicates, and respects current owner precedence", async () => {
    customer("opted-out","0501234567");
    customer("allowed","0501111111");
    customer("other-unlisted","0503333333");
    insert("customer_phones", {phone:"0501111111",customer_id:"allowed"});
    const b = new BusinessStore(env.DB);
    await b.save("learner-phone-links", {customer_id:"opted-out",phone:"0501111111"}, "stale-alias");
    await b.save("learner-phone-links", {customer_id:"opted-out",phone:"0509999999"}, "new-alias");
    suppress("customer", "opted-out");
    suppress("phone", "0502222222");
    suppress("customer", "other-unlisted");
    const input = "+972501234567\n050-1234567,0501111111;0502222222\t0509999999\ninvalid\n0504444444";
    const response = await post(input);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = await response.json() as { phones: string[] };
    expect(result).toEqual({
      checked_at: expect.any(String), input: 7, invalid: 1, duplicates: 1, suppressed: 3, eligible: 2, phones: ["0501111111","0504444444"],
    });
    expect(JSON.stringify(result)).not.toContain("0503333333");
    for (const phone of ["0501234567","0502222222","0509999999","0501111111","0504444444"]) {
      expect(await isContactSuppressed(env.DB, phone)).toBe(!result.phones.includes(phone));
    }
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:3});
    expect(sql.prepare("SELECT COUNT(*) n FROM callback_requests").get()).toEqual({n:0});
    suppress("phone", "0504444444");
    expect(await (await post(input)).json()).toMatchObject({ eligible: 1, suppressed: 4, phones: ["0501111111"] });
  });
  it("restricts the list to the account owner and disallows other methods", async () => {
    insert("admin_users", { id: "staff", username: "staff", display_name: "staff", role: "staff", created_at: now });
    insert("admin_sessions", { token_hash: await sha256Hex("a".repeat(64)), user_id: "staff", created_at: now, expires_at: "2099-01-01" });
    expect((await post("0501234567", {})).status).toBe(401);
    expect((await post("0501234567", { Cookie: "admin_session=" + "a".repeat(64), Origin: "https://speakcall.app" })).status).toBe(403);
    expect((await request("campaign-preflight")).status).toBe(405);
    expect((await post("  ")).status).toBe(400);
    expect((await post(123)).status).toBe(400);
    expect((await post("0501234567\n".repeat(10_001))).status).toBe(400);
  });
  it("filters a 10,000-recipient batch without per-recipient calls", async () => {
    const phones = Array.from({length:10_000}, (_, i) => "050" + String(i).padStart(7, "0"));
    suppress("phone", phones[5000]);
    const response = await post(phones.join("\n"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({input:10_000, eligible:9999, suppressed:1, phones:phones.filter(p => p !== phones[5000])});
  });
  it("returns a failure rather than an unfiltered list if database access fails", async () => {
    sql.exec("DROP TABLE contact_suppressions");
    const response = await post("0501234567");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("0501234567");
  });
});

describe("durable conversational phone service intake",()=>{
  const call="service-call";
  function caller() {
    customer();
    sql.prepare("INSERT INTO call_customers VALUES (?,?,?,'phone',?)").run(call,"person1","service-bot",now);
  }
  const records=()=>sql.prepare("SELECT body FROM console_records WHERE kind='crm-care' ORDER BY id").all().map(r=>JSON.parse(String(r.body)));
  it("records explicit cancellation before optional reason, remains open on interruption, and never cancels or charges automatically",async()=>{
    const {recordServiceIntake}=await import("../src/service-intake");
    caller();
    await new SubscriptionStore(env.DB).create("person1","school-step");
    const initial=await recordServiceIntake(env.DB,{customerId:"person1",callId:call,kind:"cancel_request"});
    expect(initial).toMatchObject({state:"open",callbackQueued:false});
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({service_kind:"cancel_request",details:""});
    expect(records()[0].title).toContain("טרם בוצע ביטול");
    expect((await (await request("care")).json() as any[]).map(i=>i.id)).toContain(initial.id);
    const details=await recordServiceIntake(env.DB,{customerId:"person1",callId:call,kind:"cancel_request",details:"הלקוח ביקש להפסיק בסוף החודש"});
    expect(details.id).toBe(initial.id);
    await recordServiceIntake(env.DB,{customerId:"person1",callId:call,kind:"cancel_request"});
    expect(records()).toHaveLength(1);
    expect(records()[0].details).toContain("בסוף החודש");
    expect(sql.prepare("SELECT status FROM subscriptions").get()?.status).toBe("active");
    expect(sql.prepare("SELECT COUNT(*) n FROM payment_orders").get()?.n).toBe(0);
    expect(sql.prepare("SELECT COUNT(*) n FROM callback_requests").get()?.n).toBe(0);
  });
  it("creates one manual, exact-number callback only after explicit confirmation; never opens auto-dial",async()=>{
    const {recordServiceIntake}=await import("../src/service-intake");caller();
    const base={customerId:"person1",callId:call,kind:"complaint" as const};
    const first=await recordServiceIntake(env.DB,{...base,callbackPhone:"0500000002"});
    expect(first.callbackQueued).toBe(false);
    expect((await recordServiceIntake(env.DB,{...base,callback:true})).callbackQueued).toBe(false);
    const confirmed={...base,callback:true,callbackPhone:"+972500000002"};
    expect((await recordServiceIntake(env.DB,confirmed)).callbackQueued).toBe(true);
    expect((await recordServiceIntake(env.DB,confirmed)).callbackQueued).toBe(true);
    expect((await recordServiceIntake(env.DB,{...confirmed,callbackPhone:"0500000003"})).callbackQueued).toBe(false);
    expect(records()).toHaveLength(2);
    const item=records().find(i=>i.kind==="callback");
    expect(item).toMatchObject({callback_phone:"0500000002",source:"service-intake"});
    const today=await (await request("care")).json() as any[];
    expect(today.find(i=>i.id===item.id)).toMatchObject({kind:"callback",title:expect.stringContaining("0500000002")});
    expect(sql.prepare("SELECT COUNT(*) n FROM callback_requests").get()?.n).toBe(0);
  });
  it("rejects caller mismatch, never reopens staff-closed task, and redacts volunteered card sequence",async()=>{
    const {recordServiceIntake}=await import("../src/service-intake");caller();customer("second","0500000004");
    const base={customerId:"person1",callId:call,kind:"service" as const};
    await expect(recordServiceIntake(env.DB,{...base,customerId:"second"})).rejects.toThrow("not verified");
    expect(records()).toHaveLength(0);
    const result=await recordServiceIntake(env.DB,{...base,details:"הוזנו 1234 5678 9012 3456"});
    expect(records()[0].details).not.toContain("1234");
    sql.prepare("UPDATE console_records SET body=json_set(body,'$.closed',?) WHERE kind='crm-care' AND id=?").run(now,result.id);
    const again=await recordServiceIntake(env.DB,{...base,details:"new detail",callback:true,callbackPhone:"0500000005"});
    expect(again).toEqual({id:result.id,state:"closed",callbackQueued:false});
    expect(records()).toHaveLength(1);
    expect(records()[0].details).not.toBe("new detail");
  });
});

it("withdraws only the explicitly requested manual callback on the same authenticated call, idempotently",async()=>{
  const {recordServiceIntake,withdrawServiceCallback}=await import("../src/service-intake");
  customer();customer("other","0500000005");
  const callId="withdraw-call",customerId="person1";
  sql.prepare("INSERT INTO call_customers VALUES (?,?,?,'phone',?)").run(callId,customerId,"service-bot",now);
  const input={customerId,callId,kind:"cancel_request" as const,callback:true,callbackPhone:"0500000002"};
  const caseResult=await recordServiceIntake(env.DB,input);
  expect(caseResult.callbackQueued).toBe(true);
  await expect(withdrawServiceCallback(env.DB,{customerId:"other",callId})).rejects.toThrow("not verified");
  expect(await withdrawServiceCallback(env.DB,{customerId,callId})).toEqual({withdrawn:true});
  expect(await withdrawServiceCallback(env.DB,{customerId,callId})).toEqual({withdrawn:true});
  expect((await recordServiceIntake(env.DB,input)).callbackQueued).toBe(false);
  const items=await (await request("care")).json() as any[];
  expect(items.map(i=>i.id)).toEqual([caseResult.id]);
  expect(sql.prepare("SELECT json_extract(body,'$.closed') closed FROM console_records WHERE id=?").get(caseResult.id)?.closed).toBeNull();
  expect(sql.prepare("SELECT COUNT(*) n FROM callback_requests").get()?.n).toBe(0);
});
