import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { BusinessStore } from "../src/business";
import { type Env, settings } from "../src/env";
import { handleCallback } from "../src/pbx";
import { seedApprovedBuyerAudio } from "./buyer-audio-fixture";
import { PaymentStore, paymentResponse, handleWebhook, SALES_MENU_TEXT, SCHOOL_SALES_PACKAGE_IDS, TERMS_STEP_TEXT, TERMS_TEXT, SALES_SINGLE_TEXT, SALES_SERVICE_TEXT, SINGLE_TERMS_STEP_TEXT, SINGLE_TERMS_TEXT } from "../src/payments";
import worker from "../src/index";
import { phoneRenewalSchedule, reconcilePhoneKeva, syncKevas } from "../src/keva-sync";
import { masteryDomainGuidance, saveMasteryDomain } from "../src/mastery-domain";
import { TutorSession } from "../src/session";
import { ProgressStore } from "../src/progress";
import { controlsFromSettings } from "../src/controls";
import { buildSetupPayload } from "../src/prompt";
import { salesOfferResponse } from "../src/sales-offer";
import { SALES_OFFER_BUYERS_SQL, SALES_OFFER_PACKAGE, SALES_OFFER_TERMS_TEXT, SALES_OFFER_TEXT } from "../src/sales-offer-product";
import { CheckoutStore } from "../src/checkout";
import { HANUKKAH_PACKAGE } from "../src/phone-promotion-copy";
import { abandonedPaymentReport } from "../src/payment-abandoned-report";
import { releaseAbandonedPaymentOrders } from "../src/payment-abandoned-release";
import { RELEASED_STATE, LATE_ISSUE } from "../src/payment-release-evidence";
import { claimPhoneKevaFirstCharge, completePhoneKevaFirstCharge } from "../src/phone-keva-charge";

const recordedFaqKey = {
  fileLink: "https://example.test/brand/phone/faq-sales-prompt-847e94c65405.wav",
  fileName: "faq-sales-prompt-847e94c65405",
};

class SqlD1 {
  sql = new DatabaseSync(":memory:");
  constructor() {
    for (const name of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(n => n.endsWith(".sql")).sort()) {
      this.sql.exec(readFileSync(new FileURL("../migrations/" + name, import.meta.url), "utf8"));
    }
  }
  prepare(query: string) {
    let args: any[] = [];
    const statement = {
      bind: (...values: any[]) => { args = values; return statement; },
      first: async () => this.sql.prepare(query).get(...args) ?? null,
      all: async () => ({ results: this.sql.prepare(query).all(...args), success: true }),
      run: async () => ({ success: true, meta: { changes: Number(this.sql.prepare(query).run(...args).changes) } }),
    };
    return statement;
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      this.sql.exec("COMMIT");
      return results;
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }
}

let db: SqlD1, b: BusinessStore, env: Env, store: PaymentStore;
let rows: Record<string, any>[], detail: Record<string, any>;
const ids = [...SCHOOL_SALES_PACKAGE_IDS];
const respond = (params: Record<string, string> = {}, callId = "phone-hk") => paymentResponse(store, env, "/", { PBXcallId: callId, ...params }, "c1", ids);
async function issue(choice = "1") {
  expect(await respond({ isaacPackage: choice })).toMatchObject({ name: "isaacPayConfirm" });
  return respond({ isaacPayConfirm: "1" });
}
async function purchaseMaster() {
  const module = await issue("5");
  await hook({ MosadNumber: "7019554", Groupe: module.category, Amount: "1490", Currency: "1", TransactionId: "987654", Confirmation: "approved" });
}
function provider(category: string, amount = "59") {
  rows = [{ KevaId: "54321", Groupe: category, Phone: "0500000001", Amount: amount, Currency: "1", Enabled: "1", Success: "1", ErrorText: "", CreationDate: "22/11/2026" }];
  detail = { KevaId: "54321", KevaGroupe: category, KevaPhone: "0500000001", KevaAmount: amount,
    KevaCurrency: "1", KevaStatus: "1", KevaFrequency: "1", KevaNextDate: "22/12/2026",
    HistoryData: [{ ID: "1", Amount: amount, Date: "22/11/2026", TransactionId: "987654" }] };
}
async function hook(data: Record<string, unknown>, signed = true) {
  const raw = JSON.stringify(data), timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hex = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + raw)))].map(x => x.toString(16).padStart(2, "0")).join("");
  return handleWebhook(new Request("https://example.test/v1/payments/nedarim/webhook", { method: "POST", body: raw,
    headers: signed ? { "X-Nedarim-Timestamp": timestamp, "X-Nedarim-Signature": "v1=" + hex } : {} }), env);
}
const counts = () => ["subscriptions", "sales_receipts", "standing_orders"].map(table => db.sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
const providerForms = () => vi.mocked(fetch).mock.calls.map(([, init]) => new URLSearchParams(String(init!.body)));
function mockRefusalVoice() {
  env.TLIVR_SYSTEM_API_KEY = "test-pbx-key";
  const provider = fetch;
  const dial = vi.fn(async (_body: unknown) => Response.json({ status: "OK", errorCode: 0, campaignId: "1234" }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => String(url) === "https://api.tlivr.com/campaignApi.php"
    ? dial(JSON.parse(String(init.body))) : provider(url, init));
  return dial;
}
function immediateProvider(category: string, amount = "59", options: { charge?: unknown; update?: unknown; deletion?: string; network?: string; applyDate?: boolean; onCharge?: () => void; onUpdate?: (form: URLSearchParams) => Promise<void> | void; afterChargeReadFails?: boolean } = {}) {
  provider(category, amount);
  rows[0].Success = "0";
  Object.assign(detail, { CreatedDate: "22/11/2026", KevaSuccess: "0", KevaNextDate: "22/11/2026", HistoryData: [] });
  let chargeCompleted = false;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const form = new URLSearchParams(String(init.body)), action = form.get("Action");
    expect(form.get("MosadId")).toBe("7019554");
    expect(form.get("ApiPassword")).toBe("test-key");
    if (action === "UpdateKevaNew") {
      expect(form.get("MosadNumber")).toBe("7019554");
      await options.onUpdate?.(form);
      if (options.applyDate ?? (options.update === undefined && options.network !== action)) detail.KevaNextDate = form.get("NextDate");
      if (form.get("Amount") && options.update === undefined && options.network !== action) detail.KevaAmount = form.get("Amount");
    }
    if (chargeCompleted && options.afterChargeReadFails && action === "GetKevaId") throw new Error("Post-charge detail unavailable");
    if (options.network === action) throw new Error("Provider unavailable");
    if (action === "GetKevaJson") return Response.json(rows);
    if (action === "GetKevaId") return Response.json(detail);
    if (action === "TashlumBodedNew") {
      chargeCompleted = true;
      options.onCharge?.();
      return Response.json(options.charge ?? { Status: "OK", TransactionId: "987654", ID: "987654", Confirmation: "0012345", Amount: amount, Currency: "1", KevaId: "54321" });
    }
    if (action === "UpdateKevaNew") return Response.json(options.update ?? { Result: "OK" });
    if (action === "DeleteKeva") return new Response(options.deletion ?? "OK");
    throw new Error("Unexpected provider operation");
  }));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-22T13:00:00Z"));
  db = new SqlD1();
  // Historical baseline for prior payment/entitlement regression cases.
  db.sql.exec("UPDATE start_intro_policy SET enabled=0; UPDATE plans SET included_minutes=60 WHERE id='school-step'; UPDATE console_records SET body=json_remove(json_set(body,'$.minutes',60,'$.monthly_minutes',60),'$.first_month_price_ils') WHERE kind='packages' AND id='school-step';");
  env = { DB: db, NEDARIM_PHONE_ENABLED: "true", NEDARIM_PHONE_TERMINAL: "test-terminal", NEDARIM_MOSAD_ID: "7019554",
    NEDARIM_API_KEY: "test-key", NEDARIM_WEBHOOK_SECRET: "test-secret" } as unknown as Env;
  b = new BusinessStore(env.DB); store = new PaymentStore(b);
  await b.save("customers", { name: "לקוח בדיקה", phone: "0500000001" }, "c1");
  for (const id of ids) await b.save("packages", { ...await b.record("packages", id), phone_enabled: true }, id);
  rows = []; detail = {};
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const form = new URLSearchParams(String(init.body));
    expect(form.get("MosadId")).toBe("7019554");
    expect(form.get("ApiPassword")).toBe("test-key");
    if (form.get("Action") === "GetKevaJson") return Response.json(rows);
    if (form.get("Action") === "GetKevaId") return Response.json(detail);
    throw new Error("Unexpected provider operation");
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); db.sql.close(); });

describe("voice callback for a confirmed phone card refusal", () => {
  it("dials the linked phone that entered the card for a one-time purchase", async () => {
    await respond({ isaacPackage: "4" });
    db.sql.exec("UPDATE customers SET primary_phone=NULL WHERE id='c1'");
    const { category } = await respond({ isaacPayConfirm: "1", PBXphone: "0500000002" });
    const dial = mockRefusalVoice();
    await hook({ MosadNumber: "7019554", Groupe: category, Status: "Error" });
    expect(dial).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phones: ["0500000002"] }));
  });
  it("ignores ambiguous PBX errors and dials once when a verified refusal is delivered twice", async () => {
    const { category } = await issue();
    const dial = mockRefusalVoice();
    await respond({ isaacPayStatus: "ERROR" });
    expect(dial).not.toHaveBeenCalled();
    const event = { MosadNumber: "7019554", Groupe: category, Status: "Error", KevaId: "54321", Message: "מספר כרטיס אשראי שגוי (125)" };
    await expect(hook(event, false)).rejects.toThrow();
    await Promise.all([hook(event), hook(event)]);
    expect(dial).toHaveBeenCalledTimes(1);
    expect(dial).toHaveBeenCalledWith(expect.objectContaining({
      action: "campaignRun", phones: ["0500000001"], dialRetries: 1, externalID: expect.stringMatching(/^payment-refusal-/),
      audioText: expect.stringContaining("מספר כרטיס האשראי שהוקש לא היה תקין"),
    }));
    expect(dial.mock.calls[0][0]).toMatchObject({ audioText: expect.stringContaining("בתפריט הראשי הקישו שלוש") });
    expect(db.sql.prepare("SELECT json_extract(body,'$.campaign_id') AS campaign FROM console_records WHERE kind='phone-payment-refusal-voice'").get())
      .toMatchObject({ campaign: "1234" });
  });

  it.each(["paid", "charged", "unknown", "old", "qa"] as const)("does not call when the order is %s", async (mode) => {
    const { category } = await issue();
    const { id } = (await store.orderForCall("phone-hk"))!;
    if (mode === "charged" || mode === "unknown") {
      const transaction = mode === "charged" ? "987654" : null;
      db.sql.prepare("INSERT INTO phone_keva_first_charges(order_id,keva_id,state,created_at,transaction_id) VALUES (?,?,'unknown',?,?)")
        .run(id, "54321", new Date().toISOString(), transaction);
      await store.issueForData({ Groupe: category }, "phone_keva_charge_unknown", "Unknown outcome");
    }
    if (mode === "old") vi.setSystemTime(new Date(Date.now() + 2 * 60 * 60 * 1000));
    if (mode === "qa") db.sql.exec("UPDATE customers SET source='qa-test'");
    if (mode === "paid") db.sql.prepare("UPDATE payment_orders SET state='paid',transaction_id='987654' WHERE id=?").run(id);
    const dial = mockRefusalVoice();
    await hook({ MosadNumber: "7019554", Groupe: category, Status: "Error", Message: "מספר כרטיס אשראי שגוי (125)" });
    expect(dial).not.toHaveBeenCalled();
    if (mode === "unknown") {
      expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
      await expect(store.create("duplicate", "c1", "school-step")).rejects.toThrow();
    }
  });

  it("recovers a missed refusal from the authenticated error report without redialing on a later webhook", async () => {
    const { category } = await issue();
    const event = { ID: "42", Groupe: category, KevaId: "54321", Error: "הכרטיס לא אושר" };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as URLSearchParams;
      expect(form.get("ApiPassword")).toBe("test-key");
      return Response.json(form.get("Action") === "GetErrorLogsJson" ? [event] : []);
    }));
    const dial = mockRefusalVoice();
    expect(await store.reconcile(env)).toMatchObject({ GetErrorLogsJson: { received: 1, matched: 1 } });
    await hook({ MosadNumber: "7019554", Groupe: category, KevaId: "54321", Status: "Error", Message: event.Error });
    expect(dial).toHaveBeenCalledTimes(1);
    expect(dial.mock.calls[0][0]).toMatchObject({ audioText: expect.stringContaining("התשלום בכרטיס לא אושר") });
  });

  it.each([true, false])("calls after a direct decline only when failed enrollment cleanup succeeds (%s)", async (deleted) => {
    const { category } = await issue();
    immediateProvider(String(category), "59", { charge: { Status: "Error", ErrorCode: "125" }, deletion: deleted ? "OK" : "ERROR" });
    const dial = mockRefusalVoice();
    await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" });
    expect(dial).toHaveBeenCalledTimes(deleted ? 1 : 0);
  });
});

async function selectOffer(expires = "2026-11-22T21:59:59Z") {
  env.SALES_OFFER_MODE = "allowlist";
  env.SALES_OFFER_ALLOWLIST = "+972500000001";
  await b.save("sales-offers", { customer_id: "c1", phone: "0500000001", call_id: "phone-hk", status: "answered", expires_at: expires }, "offer");
  await b.saveContext("phone-hk", { offer_call: "offer" });
  return salesOfferResponse(b, env, "/", { PBXcallId: "phone-hk", isaacOffer: "1" }, "c1");
}
async function issueOffer() {
  expect(await selectOffer())
    .toMatchObject({ name: "isaacPayConfirm", enabledKeys: "0,1", files: [{ text: SALES_OFFER_TERMS_TEXT }] });
  return respond({ isaacPayConfirm: "1" });
}
async function activateOffer() {
  const module = await issueOffer();
  immediateProvider(String(module.category), "59", { charge: { Status: "OK", TransactionId: "987654", Confirmation: "0012345", Amount: "20", Currency: "1", KevaId: "54321" } });
  await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" });
  expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
  return module;
}

describe("dedicated phone promotions", () => {
  const callback = (route: string, params: Record<string, string> = {}) => handleCallback(
    new Request("https://example.test/v1/technoline/ivr/" + route + "?key=cb&" + new URLSearchParams({
      PBXnum: "0765673575", PBXextensionPath: "/", PBXphone: "0500000001", PBXcallId: "phone-hk", ...params,
    })), env, settings(env), route,
  );

  beforeEach(() => Object.assign(env, {
    TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/",
    SALES_OFFER_MODE: "off", SALES_OFFER_AUDIENCE: "rolling",
  }));

  it("keeps the full 30 days when the first eligible renewal date crosses Israel's spring clock change", () => {
    const firstCharge = "2026-02-24T20:30:00Z";
    const renewal = phoneRenewalSchedule(firstCharge, true);
    expect(renewal).toEqual({ end: "2026-03-26T22:00:00.000+00:00", nextDate: "27/03/2026" });
    expect(Date.parse(renewal.end) - Date.parse(firstCharge)).toBeGreaterThanOrEqual(30 * 86400_000);
  });

  it("leaves offers off and has no public Waze key before an explicitly enabled Yiddish notice", async () => {
    for (const route of ["offer-hanukkah", "offer-month"]) expect(await callback(route)).toEqual({ type: "hangup" });
    expect(await callback("main", { isaacMain: "5" })).toMatchObject({ type: "simpleMenu",enabledKeys:"1,2,3,4" });
    env.PHONE_YIDDISH_NOTICE = "on";
    expect((await callback("main")).files.at(-1)).toMatchObject({ fileName: expect.stringMatching(/^call-yiddish-notice-/) });
    expect(await callback("main", { isaacMain: "5" })).toMatchObject({ type: "goTo", goTo: "/5" });
  });

  it("removes the paused Yiddish key and ignores an older enabled announcement", async () => {
    env.PHONE_YIDDISH_PAUSED = "on";
    env.PHONE_YIDDISH_NOTICE = "on";
    const main = await callback("main");
    expect(main.enabledKeys.split(",")).not.toContain("5");
    expect(JSON.stringify(main.files)).not.toContain("yiddish");
    expect(await callback("main", { isaacMain: "5" })).toMatchObject({ type: "goTo", goTo: "/" });
  });

  it.each(["6", "5"])("plays Hanukkah ad and details, then settles a provider charge with %s installments safely", async installments => {
    env.PHONE_PROMOTIONS = "on";
    await expect(store.create("unbound", "c1", HANUKKAH_PACKAGE, false, env)).rejects.toThrow("dedicated call");
    expect(await callback("offer-hanukkah")).toMatchObject({ name: "isaacHanukkah", files: [{ fileName: expect.stringMatching(/^call-hanukkah-ad-/) }] });
    expect(await callback("offer-hanukkah", { isaacHanukkah: "1", isaacPayConfirm: "1" })).toMatchObject({
      name: "isaacPayConfirm", files: [{ fileName: expect.stringMatching(/^call-hanukkah-details-/) }],
    });
    expect((await store.orderForCall("phone-hk"))?.state).toBe("selected");
    const handoff = await callback("offer-hanukkah", { isaacHanukkah: "1", isaacPayConfirm: "1" });
    expect(handoff).toMatchObject([
      { type: "simpleMessage", files: [{ fileName: expect.stringMatching(/^call-hanukkah-installments-/) }] },
      { type: "creditCard", sum: 120, paymentsMode: "regular", payments: 6 },
    ]);
    const event = { MosadNumber: "7019554", Groupe: handoff[1].category, Amount: "120", Currency: "1",
      TransactionId: "987654", Confirmation: "ok", Tashloumim: installments };
    if (installments === "6") {
      await expect(hook({ ...event, Tashloumim: undefined })).resolves.toEqual({ review: true });
      expect(counts()).toEqual([0, 0, 0]);
      expect(await hook(event)).toMatchObject({ paid: true });
      expect(await hook(event)).toMatchObject({ paid: true, duplicate: true });
      expect(db.sql.prepare("SELECT term_months, monthly_minutes, guarantee_status FROM subscriptions").get())
        .toEqual({ term_months: 6, monthly_minutes: 60, guarantee_status: null });
    } else {
      await expect(hook(event)).resolves.toEqual({ review: true });
      await expect(hook({ ...event, Tashloumim: "6" })).resolves.toEqual({ review: true });
      expect(counts()).toEqual([0, 0, 0]);
      expect(db.sql.prepare("SELECT kind FROM payment_issues WHERE status='open'").get()).toEqual({ kind: "hanukkah_installments" });
    }
    const outcome = await callback("offer-hanukkah", { isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "ok" });
    expect(outcome.files[0]).toMatchObject(installments === "6" ? { fileName: expect.stringMatching(/^call-promotion-success-/) }
      : { text: expect.stringContaining("אל תשלמו שוב") });
  });

  it("releases an abandoned Hanukkah card attempt after 30 minutes but still settles a late signed charge", async () => {
    env.PHONE_PROMOTIONS = "on";
    await callback("offer-hanukkah");
    await callback("offer-hanukkah", { isaacHanukkah: "1" });
    const handoff = await callback("offer-hanukkah", { isaacPayConfirm: "1" });
    await callback("offer-hanukkah", { PBXcallStatus: "HANGUP" });
    await b.saveContext("next-call", { hanukkah_offer: "c1" });
    await expect(store.create("next-call", "c1", HANUKKAH_PACKAGE, false, env)).rejects.toThrow();
    expect((await store.orderForCall("phone-hk"))?.state).toBe("issued");
    vi.setSystemTime(new Date("2026-11-22T13:31:00Z"));
    await expect(store.create("next-call", "c1", HANUKKAH_PACKAGE, false, env)).resolves.toMatchObject({ state: "selected" });
    expect((await store.orderForCall("phone-hk"))?.state).toBe("failed");
    await expect(hook({ MosadNumber: "7019554", Groupe: handoff[1].category, Amount: "120", Currency: "1",
      TransactionId: "987654", Confirmation: "ok", Tashloumim: "6" })).resolves.toMatchObject({ paid: true });
    expect((await store.orderForCall("phone-hk"))?.state).toBe("paid");
  });

  it.each([["0", "/"], ["9", "/4"]])("charges the monthly offer, preserves the 30-day window, and exits via key %s", async (key, target) => {
    env.PHONE_PROMOTIONS = "on";
    await expect(store.create("unbound", "c1", SALES_OFFER_PACKAGE, false, env, true)).rejects.toThrow("dedicated call");
    expect(await callback("offer-month")).toMatchObject({ name: "isaacOffer", files: [{ fileName: expect.stringMatching(/^call-month-ad-/) }] });
    expect(await callback("offer-month", { isaacOffer: "1", isaacPayConfirm: "1" })).toMatchObject({
      name: "isaacPayConfirm", files: [{ fileName: expect.stringMatching(/^call-month-details-/) }],
    });
    expect(await callback("sales", { isaacPayConfirm: "1" })).toMatchObject({ name: "isaacPayExit" });
    expect((await store.orderForCall("phone-hk"))?.state).toBe("selected");
    const module = await callback("offer-month", { isaacPayConfirm: "1" });
    expect(module).toMatchObject({ type: "creditCard", sum: 20, paymentsMode: "kevaMonthly" });
    immediateProvider(String(module.category), "20");
    const mock = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const form = new URLSearchParams(String(init.body));
      if (form.get("Action") === "UpdateKevaNew") detail.KevaAmount = form.get("Amount");
      return mock(url, init);
    });
    expect(await callback("offer-month", { isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" })).toMatchObject({
      files: [{ fileName: expect.stringMatching(/^call-promotion-success-/) }, { text: expect.any(String) }],
    });
    expect(db.sql.prepare("SELECT next_date, monthly_agorot FROM standing_orders").get()).toEqual({ next_date: "23/12/2026", monthly_agorot: 5900 });
    expect(db.sql.prepare("SELECT amount_ils FROM sales_receipts").get()).toEqual({ amount_ils: 20 });
    expect(db.sql.prepare(SALES_OFFER_BUYERS_SQL).all()).toEqual([]);
    expect(await callback("offer-month", { isaacPayExit: key })).toMatchObject({ type: "goTo", goTo: target });
    expect(await b.loadContext("phone-hk")).toMatchObject({ month_offer: null });
    const feb = "2026-02-20T22:30:00Z";
    expect(Date.parse(phoneRenewalSchedule(feb, true).end) - Date.parse(feb)).toBeGreaterThanOrEqual(30 * 86400000);
  });

  it("can back out and reselect the dedicated monthly offer without touching the legacy campaign", async () => {
    env.PHONE_PROMOTIONS = "on";
    await callback("offer-month");
    await callback("offer-month", { isaacOffer: "1" });
    expect(await callback("offer-month", { isaacPayConfirm: "0" })).toMatchObject({
      name: "isaacOffer", files: [{ fileName: expect.stringMatching(/^call-month-ad-/) }],
    });
    expect(await callback("offer-month", { isaacOffer: "1" })).toMatchObject({ name: "isaacPayConfirm" });
    const order = await store.orderForCall("phone-hk");
    expect(order?.state).toBe("selected");
    expect(JSON.parse(order!.snapshot)).toMatchObject({ promotion_month: true });
    expect(await b.list("sales-offers")).toEqual([]);
  });

  it("returns an existing subscriber to the main menu despite the retained offer selection", async () => {
    env.PHONE_PROMOTIONS = "on";
    db.sql.prepare(`INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,created_at,updated_at)
      VALUES ('existing','c1','school-step','{}',5900,'first','active','2026-11-22','2026-11-22')`).run();
    await callback("offer-month");
    expect(await callback("offer-month", { isaacOffer: "1" })).toMatchObject({
      name: "isaacOfferUnavailable", enabledKeys: "0", files: [{ text: expect.stringContaining("כבר קיים מנוי פעיל") }],
    });
    expect(await callback("offer-month", { isaacOffer: "1", isaacOfferUnavailable: "0" })).toMatchObject({
      type: "goTo", goTo: "/", removeParams: ["isaacOffer", "isaacOfferUnavailable"],
    });
    expect(await b.loadContext("phone-hk")).toMatchObject({ month_offer: null });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });
});

describe("bound monthly sales offer billing", () => {
  it.each(["dialed", "offered", "accepted"])("simulates POST offer1 → terms1 → card after %s, including a return within two hours", async status => {
    Object.assign(env, {
      PHONE_PROMOTIONS: "on", SALES_OFFER_MODE: "on", SALES_OFFER_SKIP_PRACTICE: "1", SALES_OFFER_AUDIENCE: "rolling",
      SALES_OFFER_ROLLING_START_AT: "2026-11-22T10:00:00.000Z",
      TLIVR_CALLBACK_BODY_SECRET: "cb", TLIVR_PROJECT_ENABLED: "true", TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_PHONE: "0765673575",
    });
    const offerId = "simulation-offer";
    const callId = status === "dialed" ? "outbound" : "returning";
    await b.save("sales-offers", { customer_id: "c1", phone: "0500000001", call_id: "previous", status,
      rolling: true, expires_at: "2026-11-22T21:59:59Z" }, offerId);
    await b.saveContext("previous", { offer_call: offerId });
    if (status === "accepted") await store.create("previous", "c1", SALES_OFFER_PACKAGE, false, env);
    db.sql.prepare(`INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,consent_at,source,status,attempts,created_at,updated_at)
      VALUES (?,'0500000001','','self','offer','now','','sales_offer','dialed',1,?,?)`)
      .run(offerId, "2026-11-22T11:01:00Z", "2026-11-22T11:01:00Z");
    const request = (params: Record<string, string>) => new Request("https://example.test/v1/technoline/ivr/main", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ callback_key: "cb", PBXnum: "0765673575", PBXextensionPath: "/", PBXphone: "0500000001", PBXcallId: callId, ...params }),
    });
    expect(await handleCallback(request({}), env, settings(env), "main")).toMatchObject({
      name: "isaacOffer", enabledKeys: "1,9", files: [{ text: SALES_OFFER_TEXT }, { text: expect.stringContaining("הקישו 9") }],
    });
    expect(await handleCallback(request({ isaacOffer: "1" }), env, settings(env), "main"))
      .toMatchObject({ name: "isaacPayConfirm", files: [{ text: SALES_OFFER_TERMS_TEXT }] });
    expect(await handleCallback(request({ isaacOffer: "1", isaacPayConfirm: "1" }), env, settings(env), "main"))
      .toMatchObject({ type: "creditCard", name: "isaacPayStatus", sum: 20, paymentsMode: "kevaMonthly" });
    expect((await store.orderForCall(callId))!.amount_agorot).toBe(2000);
    expect(JSON.parse((await store.orderForCall(callId))!.snapshot)).not.toHaveProperty("promotion_month");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["main", "school"])("returns a paid direct offer on %s to main without reopening confirmation", async route => {
    await activateOffer();
    Object.assign(env, {
      SALES_OFFER_SKIP_PRACTICE: "1", TLIVR_CALLBACK_SECRET: "cb", TLIVR_PROJECT_ENABLED: "true",
      TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_PHONE: "0765673575",
    });
    const url = "https://example.test/v1/technoline/ivr/" + route + "?key=cb&PBXnum=0765673575&PBXextensionPath=/&PBXphone=0500000001&PBXcallId=phone-hk";
    expect(await handleCallback(new Request(url + "&isaacPayExit=0"), env, settings(env), route))
      .toMatchObject({ type: "goTo", goTo: "/" });
    expect(await b.loadContext("phone-hk")).toMatchObject({ offer_call: null });
    expect(await handleCallback(new Request(url), env, settings(env), "main"))
      .toMatchObject({ name: "isaacMain" });
  });
  it.each(["0", "ERROR", "HANGUP"])("releases an abandoned offer on %s for a later regular monthly purchase", async key => {
    await selectOffer();
    await salesOfferResponse(b, env, "/", {
      PBXcallId: "phone-hk", ...(key === "HANGUP" ? { PBXcallStatus: key } : { isaacPayConfirm: key }),
    }, "c1");
    expect((await store.orderForCall("phone-hk"))!.state).toBe("cancelled");
    expect(await store.create("regular-next-call", "c1", "school-step", false, env)).toMatchObject({ state: "selected", package_id: "school-step" });
  });

  it("can select the offer again after backing out without issuing a card", async () => {
    await selectOffer();
    await salesOfferResponse(b, env, "/", { PBXcallId: "phone-hk", isaacPayConfirm: "0" }, "c1");
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "phone-hk", isaacOffer: "1" }, "c1"))
      .toMatchObject({ name: "isaacPayConfirm" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("selected");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("creates a 59 monthly keva, charges 20 now, and grants only the first calendar month", async () => {
    const module = await activateOffer();
    expect(module).toMatchObject({ type: "creditCard", paymentsMode: "kevaMonthly", sum: 20 });
    expect(Object.fromEntries(providerForms().find(f => f.get("Action") === "TashlumBodedNew")!)).toMatchObject({ Amount: "20", KevaId: "54321" });
    expect(await store.orderForCall("phone-hk")).toMatchObject({ amount_agorot: 2000, package_id: SALES_OFFER_PACKAGE });
    expect(db.sql.prepare("SELECT monthly_agorot,package_id FROM standing_orders").get()).toMatchObject({ monthly_agorot: 5900, package_id: "school-step" });
    expect(db.sql.prepare("SELECT price_agorot,monthly_minutes,plan_id FROM subscriptions").get()).toMatchObject({ price_agorot: 5900, monthly_minutes: 60, plan_id: "school-step" });
    expect(db.sql.prepare("SELECT amount_ils,minutes,package_id,expires_at FROM sales_receipts").get()).toMatchObject({ amount_ils: 20, minutes: 30, package_id: SALES_OFFER_PACKAGE, expires_at: "2026-12-22T13:00:00.000+00:00" });
  });
  it("starts Dec 3 at 20, keeps Jan 3 renewal at 59, and never charges twice even if the provider resets the mandate", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    expect(await selectOffer("2026-12-03T21:59:59Z")).toMatchObject({ name: "isaacPayConfirm" });
    const module = await respond({ isaacPayConfirm: "1" });
    expect(module).toMatchObject({ type: "creditCard", paymentsMode: "kevaMonthly", sum: 20, kevaDay: 3 });
    immediateProvider(String(module.category), "20", {
      onCharge: () => { detail.KevaNextDate = "03/12/2026"; detail.KevaAmount = "20"; },
    });
    Object.assign(detail, { CreatedDate: "03/12/2026", KevaNextDate: "03/12/2026" });
    rows[0].CreationDate = "03/12/2026";
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "20", Currency: "1", NextDate: "03/12/2026" });
    expect(detail).toMatchObject({ KevaNextDate: "03/01/2027", KevaAmount: "20" });
    expect(providerForms().filter(form => form.get("Action") === "TashlumBodedNew")).toHaveLength(0);
    await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" });
    await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" });
    const charges = providerForms().filter(form => form.get("Action") === "TashlumBodedNew");
    expect(charges).toHaveLength(1);
    expect(charges[0].get("Amount")).toBe("20");
    expect(detail).toMatchObject({ KevaNextDate: "03/01/2027", KevaAmount: "59.00" });
    expect(db.sql.prepare("SELECT monthly_agorot,next_date FROM standing_orders").get()).toEqual({ monthly_agorot: 5900, next_date: "03/01/2027" });
    expect(db.sql.prepare("SELECT amount_ils FROM sales_receipts").all()).toEqual([{ amount_ils: 20 }]);
    expect(counts()).toEqual([1, 1, 1]);
  });

  it("acknowledges duplicate creation webhooks for a paid offer without changing billing", async () => {
    const module = await activateOffer();
    vi.mocked(fetch).mockClear();
    const issues = db.sql.prepare("SELECT COUNT(*) AS n FROM payment_issues");
    const before = issues.get();
    const event = { MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "20.00", Currency: "1", NextDate: "22/11/2026" };
    await expect(hook(event)).resolves.toEqual({ recorded: true });
    await expect(hook(event)).resolves.toEqual({ recorded: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(counts()).toEqual([1, 1, 1]);
    expect(await store.orderForCall("phone-hk")).toMatchObject({ state: "paid", transaction_id: "987654" });
    expect(db.sql.prepare("SELECT state,monthly_agorot,next_date FROM standing_orders").get()).toEqual({ state: "active", monthly_agorot: 5900, next_date: "22/12/2026" });
    expect(issues.get()).toEqual(before);
  });
  it("flags a creation webhook with a different Keva ID for a paid offer", async () => {
    const module = await activateOffer();
    const event = { MosadNumber: "7019554", Groupe: module.category, KevaId: "54322", Amount: "20.00", Currency: "1", NextDate: "22/11/2026" };
    await expect(hook(event)).rejects.toMatchObject({ status: 400 });
    expect(db.sql.prepare("SELECT keva_id FROM standing_orders").get()).toEqual({ keva_id: "54321" });
    expect(db.sql.prepare("SELECT kind FROM payment_issues WHERE status='open'").all()).toEqual([{ kind: "settlement_review" }]);
  });
  it("still records a refusal webhook for a paid offer", async () => {
    const module = await activateOffer();
    vi.setSystemTime(new Date("2026-12-22T13:00:00Z"));
    await expect(hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Status: "Error", ErrorTime: "22/12/2026 15:00" })).resolves.toEqual({ recorded: true });
    expect(await store.orderForCall("phone-hk")).toMatchObject({ state: "paid" });
    expect(db.sql.prepare("SELECT state FROM standing_orders").get()).toEqual({ state: "past_due" });
    expect(db.sql.prepare("SELECT kind FROM payment_issues WHERE status='open'").all()).toEqual([{ kind: "keva_refusal" }]);
  });
  it.each([600, 15])("caps the first month at three practices, even with %s seconds used per call", async billed => {
    await activateOffer();
    await b.save("policies", { product: "school", enabled: false }, "isaac-basic");
    for (let i = 0; i < 3; i++) {
      expect(await b.reserveCall("c1", "isaac-basic", "practice-" + i, 1200)).toMatchObject({ mode: "paid", seconds: 600 });
      await b.settleCall("practice-" + i, billed);
    }
    expect(await b.reserveCall("c1", "isaac-basic", "fourth", 1200)).toMatchObject({ seconds: 0, mode: "blocked" });
  });
  it("does not bypass a concurrent call or a payment hold", async () => {
    await activateOffer();
    expect(await b.reserveCall("c1", "isaac-basic", "practice", 1200)).toMatchObject({ seconds: 600 });
    expect(await b.reserveCall("c1", "isaac-basic", "busy", 1200)).toMatchObject({ seconds: 0, mode: "busy" });
    await b.settleCall("practice", 10);
    db.sql.prepare("UPDATE standing_orders SET state='past_due'").run();
    expect(await b.reserveCall("c1", "isaac-basic", "held", 1200)).toMatchObject({ seconds: 0 });
    expect(await b.reserveCall("c1", "isaac-basic", "held-qa", 1200, "voice", true)).toMatchObject({ seconds: 0, mode: "blocked" });
  });
  it("reserves only two short, receipt-free QA trials after the practice cap", async () => {
    await activateOffer();
    for (let i = 0; i < 3; i++) {
      await b.reserveCall("c1", "isaac-basic", "practice-" + i, 1200);
      await b.settleCall("practice-" + i, 15);
    }
    const reserve = (id: string, channel: "voice" | "text" = "voice", qa = true) =>
      b.reserveCall("c1", "isaac-basic", id, 1200, channel, qa);
    expect(await reserve("normal-voice", "voice", false)).toMatchObject({ seconds: 0, mode: "blocked" });
    expect(await reserve("text", "text")).toMatchObject({ seconds: 0, mode: "blocked" });
    expect(await reserve("qa-first")).toEqual({ seconds: 200, mode: "free" });
    expect(await reserve("qa-concurrent")).toMatchObject({ seconds: 0, mode: "busy" });
    await b.settleCall("qa-first", 180);
    expect(await reserve("qa-second")).toEqual({ seconds: 200, mode: "free" });
    await b.settleCall("qa-second", 180);
    expect(await reserve("qa-third")).toMatchObject({ seconds: 0, mode: "blocked" });
    expect(db.sql.prepare("SELECT receipt_id, billed_seconds FROM usage_allocations WHERE product='school-qa-trial'").all())
      .toEqual([{ receipt_id: null, billed_seconds: 180 }, { receipt_id: null, billed_seconds: 180 }]);
  });
  it("passes QA eligibility only for the configured caller with a verified school callback", async () => {
    Object.assign(env, {
      TLIVR_PROJECT_ENABLED: "true", TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_PHONE: "0765673575",
      TLIVR_CALLBACK_SECRET: "cb", TLIVR_ROUTER_CHANNEL: "qa-router", QA_PHONE_TRIAL_CALLER: "0500000001",
    });
    await new ProgressStore(env.DB).createBot({
      id: "isaac-basic", label: "Teacher", role: "teacher", description: "", audience: "general",
      channel_id: "teacher-channel", enabled: true, phone_enabled: true, web_enabled: true,
    }, controlsFromSettings(false));
    const callback = (id: string, phone: string) => handleCallback(new Request(
      "https://example.test/v1/technoline/ivr/school?key=cb&PBXnum=0765673575&PBXextensionPath=/1&PBXphone=" + phone + "&PBXcallId=" + id,
    ), env, settings(env), "school");
    const reserve = vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ mode: "blocked", seconds: 0 });
    const stream = async (callId: string, caller: string) => {
      reserve.mockClear();
      const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), callId);
      await session.run(JSON.stringify({ type: "start", token: "qa-router", callId, caller, format: "pcm16;rate=8000;ch=1" }), null, true);
      return reserve.mock.lastCall?.[5];
    };
    try {
      expect(await callback("qa-verified", "0500000001")).toMatchObject({ goTo: "/7" });
      expect(await stream("qa-verified", "+972500000001")).toBe(true);
      await callback("qa-other", "0500000002");
      expect(await stream("qa-other", "0500000001")).toBe(false);
      await callback("qa-mismatch", "0500000001");
      expect(await stream("qa-mismatch", "0500000002")).toBe(false);
      await callback("qa-disabled", "0500000001");
      delete env.QA_PHONE_TRIAL_CALLER;
      expect(await stream("qa-disabled", "0500000001")).toBe(false);
    } finally {
      reserve.mockRestore();
    }
  });
  it.each([true, false])("allows separate top-up receipts after three offer practices with policy enabled=%s", async enabled => {
    await activateOffer();
    await b.save("policies", { product: "school", enabled }, "isaac-basic");
    for (let i = 0; i < 3; i++) {
      await b.reserveCall("c1", "isaac-basic", "short-" + i, 1200);
      await b.settleCall("short-" + i, 15);
    }
    db.sql.prepare(`INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at)
      VALUES ('topup','c1','school-topup','school','topup',29,0,30,'2026-12-22T13:00:00Z',?)`).run(new Date().toISOString());
    expect(await b.reserveCall("c1", "isaac-basic", "topup-call", 600)).toMatchObject({ seconds: 600, mode: "paid" });
    expect(db.sql.prepare("SELECT receipt_id FROM usage_allocations WHERE call_id='topup-call'").get()).toMatchObject({ receipt_id: "topup" });
    expect(await b.reserveCall("c1", "isaac-basic", "overlap", 600)).toMatchObject({ seconds: 0, mode: "busy" });
    await b.settleCall("topup-call", 600);
    db.sql.prepare("UPDATE sales_receipts SET expires_at='2026-11-01T00:00:00Z' WHERE id='topup'").run();
    expect(await b.reserveCall("c1", "isaac-basic", "expired-topup", 600)).toMatchObject({ seconds: 0, mode: "blocked" });
  });
  it("renews at 59 into normal Start minutes and removes the three-practice cap", async () => {
    const module = await activateOffer();
    await b.save("policies", { product: "school", enabled: true, opening_seconds: 0, free_calls_month: 0, basic_enabled: false }, "isaac-basic");
    vi.setSystemTime(new Date("2026-12-22T13:00:00Z"));
    expect(await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", TransactionId: "987655", Confirmation: "approval", Amount: "59", Currency: "1", TransactionTime: "22/12/2026 15:00" })).toMatchObject({ paid: true });
    expect(db.sql.prepare("SELECT period_number,monthly_minutes FROM subscriptions").get()).toMatchObject({ period_number: 2, monthly_minutes: 60 });
    expect(db.sql.prepare("SELECT package_id,minutes,amount_ils FROM sales_receipts WHERE package_id='school-step'").get()).toMatchObject({ package_id: "school-step", minutes: 60, amount_ils: 59 });
    for (let i = 0; i < 4; i++) {
      expect(await b.reserveCall("c1", "isaac-basic", "renewed-" + i, 600)).toMatchObject({ mode: "paid", seconds: 600 });
      await b.settleCall("renewed-" + i, 600);
    }
  });
  it("recovers a verified first 20 charge from history without charging again", async () => {
    const module = await issueOffer();
    provider(String(module.category), "59");
    detail.CreatedDate = "22/11/2026";
    detail.HistoryData[0].Amount = "20";
    await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
    expect(providerForms().some(f => f.get("Action") === "TashlumBodedNew")).toBe(false);
    expect(db.sql.prepare("SELECT minutes,amount_ils FROM sales_receipts").get()).toMatchObject({ minutes: 30, amount_ils: 20 });
  });
  it("rejects public, unbound, expired and mode-off purchases", async () => {
    await expect(store.create("other", "c1", SALES_OFFER_PACKAGE)).rejects.toThrow("bound call");
    await issueOffer();
    await expect(store.create("other", "c1", SALES_OFFER_PACKAGE, false, env)).rejects.toThrow("bound call");
    env.SALES_OFFER_MODE = "off";
    await expect(store.create("phone-hk", "c1", SALES_OFFER_PACKAGE, false, env)).rejects.toThrow("bound call");
    env.SALES_OFFER_MODE = "on";
    vi.setSystemTime(new Date("2026-11-23T13:00:00Z"));
    await expect(store.create("phone-hk", "c1", SALES_OFFER_PACKAGE, false, env)).rejects.toThrow("bound call");
    const webEnv = { ...env, NEDARIM_API_VALID: "test" };
    await expect(new CheckoutStore(b).start(webEnv, "c1", SALES_OFFER_PACKAGE)).rejects.toThrow("לא פתוח");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["full", "single"])("requires the exact offer renewal disclosure before card in %s mode", async mode => {
    env.SALES_MENU_MODE = mode;
    env.SALES_OFFER_MODE = "on";
    await b.save("sales-offers", { customer_id: "c1", phone: "0500000001", call_id: "phone-hk", status: "answered", expires_at: "2026-11-22T21:59:59Z" }, "offer");
    await b.saveContext("phone-hk", { offer_call: "offer" });
    const terms = await salesOfferResponse(b, env, "/", { PBXcallId: "phone-hk", isaacOffer: "1" }, "c1");
    const text = "החודש הראשון רק 20 שקלים. לאחר מכן המנוי מתחדש אוטומטית במחיר 59 שקלים לחודש באשראי. אפשר לבטל בשלוחה 3 בתוך שלושים הימים הראשונים כדי שלא להתחייב לחודש נוסף. לאישור והמשך לתשלום הקישו 1. לחזרה הקישו 0.";
    expect(terms).toMatchObject({ type: "simpleMenu", name: "isaacPayConfirm", enabledKeys: "0,1", files: [{ text }] });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("selected");
    for (const key of [undefined, "2", "9"]) {
      expect(await respond(key ? { isaacPayConfirm: key } : {})).toMatchObject({ name: "isaacPayConfirm", files: [{ text }] });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(await respond({ isaacPayConfirm: "1" })).toMatchObject({ type: "creditCard", sum: 20, paymentsMode: "kevaMonthly" });
  });
  it.each(["0", "ERROR"])("backs out of offer renewal terms on %s without issuing a card request", async key => {
    await selectOffer();
    expect(await respond({ isaacPayConfirm: key })).toMatchObject({ type: "simpleMenu", name: "isaacOffer" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("cancelled");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("hides the offer from public and regular phone menus, including fallback catalogues", async () => {
    const response = await worker.fetch(new Request("https://example.test/v1/public/packages"), env);
    expect(JSON.stringify(await response.json())).not.toContain(SALES_OFFER_PACKAGE);
    const catalog = await b.record("packages", "school-step");
    await b.save("packages", { ...catalog, active: false }, "school-step");
    const menu = await respond();
    expect(JSON.stringify(menu)).not.toContain("חודש היכרות");
    expect(SCHOOL_SALES_PACKAGE_IDS).not.toContain(SALES_OFFER_PACKAGE);
    env = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_PROJECT_PATH: "/", TLIVR_CALLBACK_SECRET: "cb" };
    await handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?key=cb&PBXnum=0765673575&PBXextensionPath=/3&PBXphone=0500000001&PBXcallId=fallback"), env, settings(env), "sales");
    expect((await b.loadContext("payments:fallback")).package_ids).not.toContain(SALES_OFFER_PACKAGE);
  });
});

describe("in-call first monthly charge", () => {
  const result = { isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" };
  const actions = () => providerForms().map(form => form.get("Action"));

  it.each([["1", "59", 60], ["2", "119", 200], ["3", "199", 300]])("charges and activates plan %s during the same callback", async (choice, amount, minutes) => {
    const module = await issue(String(choice));
    immediateProvider(String(module.category), String(amount));
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר והחבילה נפתחה");
    expect(actions()).toEqual(["GetKevaId", "UpdateKevaNew", "GetKevaId", "TashlumBodedNew", "GetKevaId"]);
    const order = (await store.orderForCall("phone-hk"))!;
    expect(Object.fromEntries(providerForms()[3])).toMatchObject({ Action: "TashlumBodedNew", MosadNumber: "7019554", MosadId: "7019554", ApiPassword: "test-key",
      KevaId: "54321", Amount: String(amount), Currency: "1", Tashloumim: "1", Tashlumim: "1", JoinToKevaId: "Join", Groupe: "dibura-" + order.id, AjaxId: "dibura-first-" + order.id });
    expect(Object.fromEntries(providerForms()[1])).toMatchObject({ Action: "UpdateKevaNew", KevaId: "54321", NextDate: "22/12/2026" });
    expect(order).toMatchObject({ state: "paid", transaction_id: "987654", confirmation: "0012345", amount_agorot: Number(amount) * 100 });
    expect(counts()).toEqual([1, 1, 1]);
    expect(db.sql.prepare("SELECT monthly_minutes,current_period_end FROM subscriptions").get()).toEqual({ monthly_minutes: minutes, current_period_end: "2026-12-22T13:00:00.000+00:00" });
    expect(db.sql.prepare("SELECT keva_id,next_date FROM standing_orders").get()).toEqual({ keva_id: "54321", next_date: "22/12/2026" });
    expect(db.sql.prepare("SELECT keva_id FROM phone_keva_enrollments").get()).toEqual({ keva_id: "54321" });
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM payment_issues WHERE status='open'").get()!.n).toBe(0);
    expect(await b.hasPaidAccess("c1")).toBe(true);
  });

  it("verifies the precise Dec 3 → Jan 3 renewal after a same-day reset during charge", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    const module = await issue();
    immediateProvider(String(module.category), "59", { onCharge: () => { detail.KevaNextDate = "03/12/2026"; } });
    Object.assign(detail, { CreatedDate: "03/12/2026", KevaNextDate: "03/12/2026" });
    rows[0].CreationDate = "03/12/2026";
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר והחבילה נפתחה");
    await respond(result);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(providerForms().filter(form => form.get("Action") === "UpdateKevaNew").map(form => form.get("NextDate"))).toEqual(["03/01/2027", "03/01/2027"]);
    expect(detail.KevaNextDate).toBe("03/01/2027");
    expect(db.sql.prepare("SELECT next_date FROM standing_orders").get()).toEqual({ next_date: "03/01/2027" });
    expect(counts()).toEqual([1, 1, 1]);
  });

  it("retains a confirmed charge without retry or entitlement when post-charge readback is down", async () => {
    const module = await issue();
    const options = { afterChargeReadFails: true };
    immediateProvider(String(module.category), "59", options);
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר, אך פתיחת המנוי עדיין בטיפול");
    const order = (await store.orderForCall("phone-hk"))!;
    expect(order.state).toBe("awaiting_settlement");
    expect(db.sql.prepare("SELECT state,transaction_id FROM phone_keva_first_charges").get()).toEqual({ state: "charged", transaction_id: "987654" });
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE kind='phone_keva_postcharge_date'").get()).toEqual({ status: "open" });
    await respond(result);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(counts()).toEqual([0, 0, 0]);
    // Subsequent matching, dated provider history may settle the original
    // payment and resolve the review, never send another charge.
    options.afterChargeReadFails = false;
    provider(String(module.category));
    await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE kind='phone_keva_postcharge_date'").get()).toEqual({ status: "resolved" });
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
  });

  it("guards a signed fresh creation before a PBX hangup without making a charge", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    const module = await issue();
    immediateProvider(String(module.category));
    Object.assign(detail, { CreatedDate: "03/12/2026", KevaNextDate: "03/12/2026" });
    rows[0].CreationDate = "03/12/2026";
    const event = { MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", NextDate: "03/12/2026", Amount: "59", Currency: "1" };
    await expect(hook(event, false)).rejects.toMatchObject({ status: 401 });
    expect(fetch).not.toHaveBeenCalled();
    await respond({ PBXcallStatus: "HANGUP" });
    await hook(event);
    await hook(event);
    expect(detail.KevaNextDate).toBe("03/01/2027");
    expect(providerForms().filter(form => form.get("Action") === "UpdateKevaNew").map(form => form.get("NextDate"))).toEqual(["03/01/2027"]);
    expect(actions()).not.toContain("TashlumBodedNew");
    expect(db.sql.prepare("SELECT keva_id FROM phone_keva_enrollments").get()).toEqual({ keva_id: "54321" });
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE kind='phone_keva_creation_pending'").get()).toEqual({ status: "open" });
    await respond(result);
    expect(actions()).not.toContain("TashlumBodedNew");
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("keeps the monthly lock after PBX error or provider refusal when a verified mandate still exists", async () => {
    const module = await issue();
    immediateProvider(String(module.category));
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Currency: "1" });
    const dial = mockRefusalVoice();
    await respond({ isaacPayStatus: "ERROR" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Status: "Error" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect(dial).not.toHaveBeenCalled();
    // Replayed OK after an observed error cannot introduce a fresh charge.
    await respond(result);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("awaiting_settlement");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM phone_keva_first_charges").get()!.n).toBe(0);
    expect(await respond({ isaacPackage: "1" }, "retry").then(r => JSON.stringify(r))).toContain("בקשת רכישה קודמת עדיין ממתינה");
    expect(await store.orderForCall("retry")).toBeNull();
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("does not write a mandate when the signed creation does not match provider identity", async () => {
    const module = await issue();
    immediateProvider(String(module.category));
    detail.KevaGroupe = "dibura-not-the-order";
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Currency: "1" });
    expect(actions()).not.toContain("UpdateKevaNew");
    expect(actions()).not.toContain("TashlumBodedNew");
    expect(db.sql.prepare("SELECT keva_id FROM phone_keva_enrollments").get()).toEqual({ keva_id: null });
  });

  it("serializes a concurrent creation-date correction and PBX OK without duplicate charge", async () => {
    const module = await issue();
    let notifyUpdate!: () => void, releaseUpdate!: () => void;
    const updateStarted = new Promise<void>(resolve => notifyUpdate = resolve);
    const completeUpdate = new Promise<void>(resolve => releaseUpdate = resolve);
    immediateProvider(String(module.category), "59", { onUpdate: async () => { notifyUpdate(); await completeUpdate; } });
    const creation = hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Currency: "1" });
    await updateStarted;
    const pbx = respond(result);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(actions()).not.toContain("TashlumBodedNew");
    releaseUpdate();
    await Promise.all([creation, pbx]);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(actions().filter(action => action === "UpdateKevaNew")).toHaveLength(1);
    expect(counts()).toEqual([1, 1, 1]);
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE kind='phone_keva_creation_pending'").get()).toEqual({ status: "resolved" });
  });

  it("deletes a declined Keva, fails the order and retains back/service navigation", async () => {
    const module = await issue();
    immediateProvider(String(module.category), "59", { charge: { Status: "Error", ErrorCode: "033" } });
    expect(await respond(result)).toMatchObject({ name: "isaacPayExit", enabledKeys: "0,9",
      files: [{ text: "הכרטיס לא אושר והמנוי לא נפתח. לחזרה הקישו 0. לשירות הקישו 9." }] });
    expect(actions()).toEqual(["GetKevaId", "UpdateKevaNew", "GetKevaId", "TashlumBodedNew", "DeleteKeva"]);
    expect(providerForms()[4].get("KevaId")).toBe("54321");
    expect((await store.orderForCall("phone-hk"))!.state).toBe("failed");
    expect(counts()).toEqual([0, 0, 0]);
    expect(await respond({ isaacPayExit: "0" })).toMatchObject({ goTo: "/" });
    expect(await respond({ isaacPayExit: "9" })).toMatchObject({ goTo: "/4" });
  });

  it("records a visible issue when decline cleanup fails", async () => {
    const module = await issue();
    immediateProvider(String(module.category), "59", { charge: { Status: "Error" }, deletion: "Unable to delete" });
    expect(JSON.stringify(await respond(result))).toContain("הכרטיס לא אושר");
    expect((await store.orderForCall("phone-hk"))!.state).toBe("failed");
    const cleanup = db.sql.prepare("SELECT id FROM payment_issues WHERE kind='phone_keva_delete_failed' AND status='open'").get()!;
    await expect(store.create("after-decline", "c1", "school-step")).rejects.toThrow();
    await syncKevas(env, true);
    expect(counts()).toEqual([0, 0, 0]);
    await store.resolveIssue(String(cleanup.id), "מחיקת הוראת הקבע אומתה בנדרים פלוס.");
    await expect(store.create("after-cleanup", "c1", "school-step")).resolves.toMatchObject({ state: "selected" });
  });

  it("charges exactly once across concurrent and repeated PBX callbacks", async () => {
    const module = await issue(); immediateProvider(String(module.category));
    await Promise.all([respond(result), respond(result), respond(result)]);
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר");
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(actions().filter(action => action === "UpdateKevaNew")).toHaveLength(1);
    expect(counts()).toEqual([1, 1, 1]);
    expect(db.sql.prepare("SELECT state,transaction_id,confirmation FROM phone_keva_first_charges").get()).toEqual({ state: "charged", transaction_id: "987654", confirmation: "0012345" });
  });

  it("activates an already-charged Keva without charging or changing its billing date", async () => {
    const module = await issue(); immediateProvider(String(module.category));
    Object.assign(detail, { KevaNextDate: "22/12/2026", HistoryData: [{ ID: "1", Amount: "59", Date: "22/11/2026", TransactionId: "987654" }] });
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר");
    expect(actions()).toEqual(["GetKevaId"]);
    expect(counts()).toEqual([1, 1, 1]);
  });

  it.each(["refused", "network", "empty", "ack-only"])("does not charge if a %s NextDate update cannot be verified", async failure => {
    const module = await issue();
    immediateProvider(String(module.category), "59", failure === "network" ? { network: "UpdateKevaNew" }
      : { update: failure === "empty" ? {} : { Result: failure === "ack-only" ? "OK" : "Error" } });
    expect(JSON.stringify(await respond(result))).toContain("לא שלחנו את החיוב הראשון");
    expect((await store.orderForCall("phone-hk"))!.state).toBe("awaiting_settlement");
    expect(counts()).toEqual([0, 0, 0]);
    expect(actions()).toEqual(["GetKevaId", "UpdateKevaNew", "GetKevaId"]);
    expect(db.sql.prepare("SELECT kind,status FROM payment_issues WHERE kind='phone_keva_next_date'").get()).toEqual({ kind: "phone_keva_next_date", status: "open" });
    await respond(result);
    expect(actions()).not.toContain("TashlumBodedNew");
    expect(actions()).not.toContain("DeleteKeva");
    expect(actions().filter(action => action === "UpdateKevaNew")).toHaveLength(1);
    provider(String(module.category));
    await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect(actions()).not.toContain("TashlumBodedNew");
  });

  it("verifies a month-end renewal even when the update reply is lost, and charges only once", async () => {
    vi.setSystemTime(new Date("2026-11-29T16:52:00Z"));
    const module = await issue("2");
    immediateProvider(String(module.category), "119", { network: "UpdateKevaNew", applyDate: true });
    Object.assign(detail, { CreatedDate: "29/11/2026", KevaNextDate: "28/11/26" });
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר והחבילה נפתחה");
    await respond(result);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(providerForms().find(form => form.get("Action") === "UpdateKevaNew")!.get("NextDate")).toBe("01/01/2027");
    expect(db.sql.prepare("SELECT monthly_agorot,next_date FROM standing_orders").get()).toMatchObject({ monthly_agorot: 11900, next_date: "01/01/2027" });
  });

  it("keeps the renewal on the first of the month across Israel's clock rollback", async () => {
    vi.setSystemTime(new Date("2027-09-29T21:30:00Z"));
    const module = await issue();
    immediateProvider(String(module.category));
    Object.assign(detail, { CreatedDate: "30/09/2027", KevaNextDate: "28/09/2027" });
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר והחבילה נפתחה");
    expect(providerForms().find(form => form.get("Action") === "UpdateKevaNew")!.get("NextDate")).toBe("01/11/2027");
  });

  it.each(["network", "empty", "unknown", "missing transaction", "amount mismatch"])("holds a %s charge result without deleting or retrying", async failure => {
    const module = await issue();
    const charge = failure === "empty" ? {} : failure === "unknown" ? { Status: "Pending" } : failure === "missing transaction" ? { Status: "OK", Confirmation: "123" }
      : { Status: "OK", TransactionId: "987654", Confirmation: "123", Amount: "119" };
    immediateProvider(String(module.category), "59", failure === "network" ? { network: "TashlumBodedNew" } : { charge });
    expect(JSON.stringify(await respond(result))).toContain("בקרוב לאחר קבלת האישור");
    await respond(result);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("awaiting_settlement");
    expect(counts()).toEqual([0, 0, 0]);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
    expect(actions()).not.toContain("DeleteKeva");
    expect(actions().filter(action => action === "UpdateKevaNew")).toHaveLength(1);
    expect(db.sql.prepare("SELECT kind FROM payment_issues WHERE kind='phone_keva_charge_unknown' AND status='open'").get()).toBeTruthy();
    provider(String(module.category));
    await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect(actions().filter(action => action === "TashlumBodedNew")).toHaveLength(1);
  });

  it.each(["group", "phone", "amount", "status", "currency", "frequency", "institution", "old", "missing creation", "unknown history", "existing attempt", "success without history"])("does not charge an unverified %s Keva", async mismatch => {
    const module = await issue(); immediateProvider(String(module.category));
    if (mismatch === "group") detail.KevaGroupe = "dibura-other";
    if (mismatch === "phone") detail.KevaPhone = "0500000002";
    if (mismatch === "amount") detail.KevaAmount = "119";
    if (mismatch === "status") detail.KevaStatus = "2";
    if (mismatch === "currency") detail.KevaCurrency = "2";
    if (mismatch === "frequency") detail.KevaFrequency = "2";
    if (mismatch === "institution") detail.MosadNumber = "7000000";
    if (mismatch === "old") detail.CreatedDate = "20/10/2026";
    if (mismatch === "missing creation") delete detail.CreatedDate;
    if (mismatch === "unknown history") delete detail.HistoryData;
    if (mismatch === "existing attempt") detail.HistoryData = [{ ID: "2", Date: "22/11/2026" }];
    if (mismatch === "success without history") detail.KevaSuccess = "1";
    expect(JSON.stringify(await respond(result))).toContain("בקרוב לאחר קבלת האישור");
    expect(actions()).toEqual(["GetKevaId"]);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("keeps existing awaiting orders and scheduled reconciliation strictly read-only at the provider", async () => {
    const module = await issue(); immediateProvider(String(module.category));
    await store.recordPbxResult("phone-hk", "OK", "54321");
    await respond(result);
    const order = (await store.orderForCall("phone-hk"))!;
    await reconcilePhoneKeva(env, order.id, "54321");
    await syncKevas(env, true);
    expect(actions()).not.toContain("TashlumBodedNew");
    expect(actions()).not.toContain("UpdateKevaNew");
    expect(actions()).not.toContain("DeleteKeva");
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM phone_keva_first_charges").get()!.n).toBe(0);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("awaiting_settlement");
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("uses the returned ID alias when no separate confirmation is present", async () => {
    const module = await issue(); immediateProvider(String(module.category), "59", { charge: { Status: "OK", ID: "987654" } });
    expect(JSON.stringify(await respond(result))).toContain("התשלום אושר");
    expect((await store.orderForCall("phone-hk"))!.transaction_id).toBe("987654");
    expect(counts()).toEqual([1, 1, 1]);
  });
});

describe("phone monthly enrollment", () => {
  it("offers phone-enabled monthly packages with server-derived keys and prices on the sales route", async () => {
    Object.assign(env, { TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0760000001", TLIVR_PROJECT_PATH: "/" });
    const response = await handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?key=cb&PBXnum=0760000001&PBXextensionPath=/3&PBXphone=0500000001&PBXcallId=sales-menu"), env, settings(env), "sales");
    expect(response.name).toBe("isaacPackage");
    const text = JSON.stringify(response.files);
    expect(response.files).toEqual([{ text: SALES_MENU_TEXT }, recordedFaqKey]);
    expect(text).not.toContain("דקות");
    const context = await b.loadContext("payments:sales-menu");
    expect(context.package_ids).toEqual(ids);
  });

  it.each([["1", 59], ["2", 119], ["3", 199]])("issues monthly HK for choice %s and activates immediately and idempotently", async (choice, amount) => {
    const module = await issue(choice as string);
    expect(module).toMatchObject({ type: "creditCard", paymentsMode: "kevaMonthly", sum: amount, kevaDay: 22, terminal: "test-terminal", cvv: "yes", tz: "yes" });
    expect(counts()).toEqual([0, 0, 0]);
    provider(String(module.category), String(amount));
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("התשלום אושר");
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("התשלום אושר");
    expect(counts()).toEqual([1, 1, 1]);
    const order = await store.orderForCall("phone-hk");
    expect(order).toMatchObject({ state: "paid", channel: "phone", amount_agorot: Number(amount) * 100 });
    expect(db.sql.prepare("SELECT keva_id,entitlement_id,first_order_id FROM standing_orders").get()).toEqual({ keva_id: "54321", entitlement_id: order!.id, first_order_id: order!.id });
    expect(await b.hasPaidAccess("c1")).toBe(true);
    await syncKevas(env, true);
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: String(amount), Currency: "1" });
    expect(counts()).toEqual([1, 1, 1]);
  });

  it.each(["webhook", "sync"])("audits an issued hangup without a retry, then resolves through late %s", async completion => {
    const module = await issue();
    const order = (await store.orderForCall("phone-hk"))!;
    // Duplicate HANGUP callbacks must be harmless, including any stale
    // untrusted PBX status/confirmation attached to the callback.
    expect(await respond({ PBXcallStatus: "HANGUP" })).toEqual({ type: "hangup" });
    expect(await respond({ PBXcallStatus: "HANGUP", isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "not-a-provider-confirmation" })).toEqual({ type: "hangup" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect((await store.orderForCall("phone-hk"))!.confirmation).toBe("");
    expect(db.sql.prepare("SELECT kind,status FROM payment_issues WHERE order_id=?").all(order.id)).toEqual([{ kind: "pbx_abandoned", status: "open" }]);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_audit WHERE action='payment:pbx_no_result' AND entity_id=?").get(order.id)!.n).toBe(1);
    expect(await respond({ isaacPackage: "1" }, "retry-call")).toMatchObject({ name: "isaacPayExit", files: [{ text: expect.stringContaining("בקשת רכישה קודמת עדיין ממתינה") }] });
    expect(await store.orderForCall("retry-call")).toBeNull();
    expect(counts()).toEqual([0, 0, 0]);
    expect(fetch).not.toHaveBeenCalled();
    provider(String(module.category));
    if (completion === "webhook") {
      await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
      await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
    } else await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind='pbx_abandoned'").get(order.id)?.status).toBe("resolved");
    expect(providerForms().map(form => form.get("Action"))).not.toContain("TashlumBodedNew");
  });

  async function releaseOld() {
    const module = await issue();
    const order = (await store.orderForCall("phone-hk"))!;
    await respond({ PBXcallStatus: "HANGUP" });
    db.sql.exec("UPDATE customers SET source='organic' WHERE id='c1'");
    vi.setSystemTime(new Date("2026-11-24T14:00:00Z"));
    const realMock = fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const action = new URLSearchParams(String(init.body)).get("Action");
      return action === "GetHistoryJson" || action === "GetErrorLogsJson" ? Response.json([]) : realMock(url,init);
    }));
    const report = (await abandonedPaymentReport(env))!;
    expect((await releaseAbandonedPaymentOrders(env,{report_run_id:report.run_id,order_ids:[order.id],confirm_release:true})).results)
      .toEqual([{order_id:order.id,result:"released"}]);
    vi.stubGlobal("fetch",realMock);
    return { order, category:String(module.category) };
  }
  it.each(["webhook","sync","history"])("settles a verified late %s against the original released order, exactly once",async source => {
    const {order,category}=await releaseOld();
    expect((await store.orderForCall("phone-hk"))!.state).toBe(RELEASED_STATE);
    expect(await respond({isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"})).toMatchObject({name:"isaacPayExit"});
    expect(counts()).toEqual([0,0,0]);
    provider(category);
    if(source==="webhook") {
      await hook({MosadNumber:"7019554",Groupe:category,KevaId:"54321"});
      await hook({MosadNumber:"7019554",Groupe:category,KevaId:"54321"});
    } else if(source==="sync") await syncKevas(env,true);
    else {
      const normal=fetch;
      vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
        const action=new URLSearchParams(String(init.body)).get("Action");
        if(action==="GetHistoryJson")return Response.json([{Groupe:category,TransactionId:"987654",KevaId:"54321"}]);
        if(action==="GetErrorLogsJson")return Response.json([]);
        return normal(url,init);
      }));
      await store.reconcile(env);
    }
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
    expect(counts()).toEqual([1,1,1]);
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind=?").get(order.id,LATE_ISSUE)?.status).toBe("resolved");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM phone_keva_first_charges").get()?.n).toBe(0);
    expect(providerForms().map(f=>f.get("Action"))).not.toContain("TashlumBodedNew");
  });
  it("permits a new attempt after release but holds both old evidence and new checkout upon a late conflict",async()=>{
    const {order,category}=await releaseOld();
    expect(await respond({isaacPackage:"1"},"new-call")).toMatchObject({name:"isaacPayConfirm"});
    const newer=(await store.orderForCall("new-call"))!;
    provider(category);
    await hook({MosadNumber:"7019554",Groupe:category,KevaId:"54321"});
    expect((await store.orderForCall("phone-hk"))!.state).toBe(RELEASED_STATE);
    const late=db.sql.prepare("SELECT id,status FROM payment_issues WHERE order_id=? AND kind=?").get(order.id,LATE_ISSUE)!;
    expect(late.status).toBe("open");
    await expect(store.resolveIssue(String(late.id),"checked")).rejects.toThrow();
    expect(await respond({isaacPayConfirm:"1"},"new-call")).toMatchObject({name:"isaacPayExit",files:[{text:expect.stringContaining("אין לבצע תשלום נוסף")}]});
    expect((await store.orderForCall("new-call"))!.state).toBe("selected");
    // Simulate a previously issued channel racing with the late provider signal.
    db.sql.prepare("UPDATE payment_orders SET state='issued' WHERE id=?").run(newer.id);
    expect(await claimPhoneKevaFirstCharge(env,newer.id,"54322")).toBe(false);
    db.sql.prepare("INSERT INTO phone_keva_first_charges(order_id,keva_id,state,created_at) VALUES (?,'54322','checking',?)").run(newer.id,newer.created_at);
    db.sql.prepare("UPDATE payment_orders SET state='awaiting_settlement' WHERE id=?").run(newer.id);
    expect(await completePhoneKevaFirstCharge(env,newer.id)).toBeUndefined();
    env.NEDARIM_API_VALID="test-valid";
    await expect(new CheckoutStore(b).start(env,"c1","school-step")).rejects.toThrow("בקשת רכישה קודמת");
    expect(counts()).toEqual([0,0,0]);
    expect(providerForms().map(f=>f.get("Action"))).not.toContain("TashlumBodedNew");
  });
  it("retains late authenticated refusal for review without automatically redialing or collecting",async()=>{
    const {order,category}=await releaseOld();
    const dial=mockRefusalVoice();
    await hook({MosadNumber:"7019554",Groupe:category,Status:"Error"});
    expect(dial).not.toHaveBeenCalled();
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind=?").get(order.id,LATE_ISSUE)?.status).toBe("open");
    expect(await respond({isaacPackage:"1"},"other-call")).toMatchObject({name:"isaacPayExit"});
    expect(counts()).toEqual([0,0,0]);
  });

  it("resolves a monthly hangup issue on an authoritative refusal but never on a PBX-only ERROR", async () => {
    const module = await issue();
    const order = (await store.orderForCall("phone-hk"))!;
    await respond({ PBXcallStatus: "HANGUP" });
    await respond({ isaacPayStatus: "ERROR" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect(await respond({ isaacPackage: "1" }, "retry-call")).toMatchObject({ name: "isaacPayExit", files: [{ text: expect.stringContaining("בקשת רכישה קודמת עדיין ממתינה") }] });
    expect(await store.orderForCall("retry-call")).toBeNull();
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind='pbx_abandoned'").get(order.id)?.status).toBe("open");
    expect(counts()).toEqual([0, 0, 0]);
    expect(fetch).not.toHaveBeenCalled();
    await hook({ MosadNumber: "7019554", Groupe: module.category, Status: "Error", Message: "Declined" });
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind='pbx_abandoned'").get(order.id)?.status).toBe("resolved");
    expect((await store.orderForCall("phone-hk"))!.state).toBe("failed");
    expect(counts()).toEqual([0, 0, 0]);
    expect(await respond({ isaacPackage: "1" }, "retry-after-refusal")).toMatchObject({ name: "isaacPayConfirm" });
  });

  it("never creates a first charge on a late PBX OK after an audited hangup", async () => {
    const module = await issue();
    const order = (await store.orderForCall("phone-hk"))!;
    await respond({ PBXcallStatus: "HANGUP" });
    // Even when the provider has created a Keva but no payment, a delayed
    // PBX callback after the ended call cannot initiate a monetary action.
    immediateProvider(String(module.category));
    expect(await respond({ isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" })).toMatchObject({ name: "isaacPayExit", files: [{ text: expect.stringContaining("אין לבצע תשלום נוסף") }] });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("awaiting_settlement");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM phone_keva_first_charges WHERE order_id=?").get(order.id)!.n).toBe(0);
    expect(providerForms().map(form => form.get("Action"))).not.toContain("TashlumBodedNew");
    expect(counts()).toEqual([0, 0, 0]);
    provider(String(module.category));
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE order_id=? AND kind='pbx_abandoned'").get(order.id)?.status).toBe("resolved");
    expect(counts()).toEqual([1, 1, 1]);
    expect(providerForms().map(form => form.get("Action"))).not.toContain("TashlumBodedNew");
  });

  it("audits a fixed-term hangup without introducing a new financial lock and accepts late payment", async () => {
    const module = await issue("5");
    const order = (await store.orderForCall("phone-hk"))!;
    await respond({ PBXcallStatus: "HANGUP" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_audit WHERE action='payment:pbx_no_result' AND entity_id=?").get(order.id)!.n).toBe(1);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM payment_issues WHERE order_id=?").get(order.id)!.n).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    await hook({ MosadNumber: "7019554", Groupe: module.category, Amount: "1490", Currency: "1", TransactionId: "987654", Confirmation: "approved" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
    expect(counts()).toEqual([1, 1, 0]);
  });

  it("clamps the billing day to 28 and preserves the one-time top-up", async () => {
    vi.setSystemTime(new Date("2026-11-30T13:00:00Z"));
    expect(await issue()).toMatchObject({ kevaDay: 28 });
    const topup = (params: Record<string, string>) => paymentResponse(store, env, "/", { PBXcallId: "topup", ...params }, "c1", ["school-topup"]);
    const module = await topup({ isaacPackage: "1" });
    expect(module.name).toBe("isaacPayConfirm");
    expect(await topup({ isaacPayConfirm: "1" })).toMatchObject({ paymentsMode: "regular", payments: 1, sum: 39 });
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM phone_keva_enrollments").get()!.n).toBe(1);
  });

  it.each(["ERROR", "DECLINED"])("does not grant access on PBX %s, even if sync later sees the order", async status => {
    const module = await issue(); provider(String(module.category));
    expect(JSON.stringify(await respond({ isaacPayStatus: status }))).toContain("התשלום לא אושר");
    expect(fetch).not.toHaveBeenCalled();
    await syncKevas(env, true);
    expect(counts()).toEqual([0, 0, 0]);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("failed");
  });

  it.each(["webhook", "sync"])("keeps an invisible Keva pending, then completes through %s", async completion => {
    const module = await issue();
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("בקרוב");
    expect(counts()).toEqual([0, 0, 0]);
    provider(String(module.category));
    if (completion === "webhook") {
      await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
      await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
    } else await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("paid");
  });

  it.each(["amount", "phone", "mosad", "detail amount", "detail phone", "detail mosad", "inactive", "no charge", "old Keva", "wrong group"])("does not open access for %s mismatch", async reason => {
    const module = await issue(); provider(String(module.category));
    if (reason === "amount") rows[0].Amount = "119";
    if (reason === "phone") rows[0].Phone = "0500000002";
    if (reason === "mosad") rows[0].MosadNumber = "7000000";
    if (reason === "detail amount") detail.KevaAmount = "119";
    if (reason === "detail phone") detail.KevaPhone = "0500000002";
    if (reason === "detail mosad") detail.MosadNumber = "7000000";
    if (reason === "inactive") detail.KevaStatus = "2";
    if (reason === "no charge") detail.HistoryData = [];
    if (reason === "old Keva") rows[0].CreationDate = "20/10/2026";
    if (reason === "wrong group") rows[0].Groupe = "not-ours";
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("בקרוב");
    await syncKevas(env, true);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("rejects unsigned and wrong-institution HK notifications without granting access", async () => {
    const module = await issue(); provider(String(module.category));
    const event = { MosadNumber: "7019554", Groupe: module.category, KevaId: "54321" };
    await expect(hook(event, false)).rejects.toMatchObject({ status: 401 });
    await expect(hook({ ...event, MosadNumber: "7000000" })).rejects.toMatchObject({ status: 400 });
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("records a signed decline and prevents later activation", async () => {
    const module = await issue(); provider(String(module.category));
    await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Status: "Error", Message: "החיוב סורב" });
    await syncKevas(env, true);
    expect(counts()).toEqual([0, 0, 0]);
    expect((await store.orderForCall("phone-hk"))!.state).toBe("failed");
  });

  it("does not issue when the D1 price changed, or a package is no longer phone-enabled", async () => {
    await respond({ isaacPackage: "1" });
    await b.save("packages", { ...await b.record("packages", "school-step"), price_ils: 69 }, "school-step");
    expect((await respond({ isaacPayConfirm: "1" })).type).not.toBe("creditCard");
    await b.save("packages", { ...await b.record("packages", "school-step"), phone_enabled: false }, "school-step");
    expect((await respond({ isaacPackage: "1" }, "new-call")).name).toBe("isaacPayExit");
  });

  it("gates enrollment and verification on existing phone-payment configuration", async () => {
    const module = await issue(); provider(String(module.category));
    env.NEDARIM_PHONE_ENABLED = "false";
    expect((await respond({ isaacPayStatus: "OK" })).type).not.toBe("creditCard");
    await syncKevas(env, true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("keeps access pending on provider errors and prevents overlapping enrollments", async () => {
    await issue();
    expect((await respond({ isaacPackage: "2" }, "another-call")).name).toBe("isaacPayExit");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Provider unavailable"); }));
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("בקרוב");
    expect(counts()).toEqual([0, 0, 0]);
  });

  it.each(["pending", "active", "past_due"])("explains an existing %s standing order instead of generic unavailability", async state => {
    db.sql.prepare(`INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,created_at,updated_at)
      VALUES ('existing','c1','school-step','{}',5900,'first',?,'2026-11-22','2026-11-22')`).run(state);
    expect(await respond({ isaacPackage: "1" })).toMatchObject({ name: "isaacPayExit", enabledKeys: "0,9",
      files: [{ text: state === "pending"
        ? "בקשת רכישה קודמת עדיין ממתינה לבדיקת התשלום. אין לשלם שוב לפני אימות. לחזרה הקישו 0. לשירות הקישו 9."
        : state === "active" ? "כבר קיים מנוי פעיל בחשבון. לחזרה הקישו 0. לשירות הקישו 9."
        : "כבר קיים מנוי בחשבון. אפשר לפנות לשירות הלקוחות. לחזרה הקישו 0. לשירות הקישו 9." }] });
    expect(await store.orderForCall("phone-hk")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(await respond({ isaacPayExit: "0" })).toMatchObject({ type: "goTo", goTo: "/" });
    expect(await respond({ isaacPayExit: "9" })).toMatchObject({ type: "goTo", goTo: "/4" });
  });

  it.each(["active", "paused", "past_due"])("explains an existing %s subscription", async status => {
    db.sql.prepare(`INSERT INTO subscriptions(id,customer_id,plan_id,status,price_agorot,started_at,created_at,updated_at)
      VALUES ('existing','c1','school-step',?,5900,'2026-11-22','2026-11-22','2026-11-22')`).run(status);
    expect(await respond({ isaacPackage: "1" })).toMatchObject({ name: "isaacPayExit",
      files: [{ text: status === "active" ? "כבר קיים מנוי פעיל בחשבון. לחזרה הקישו 0. לשירות הקישו 9."
        : "כבר קיים מנוי בחשבון. אפשר לפנות לשירות הלקוחות. לחזרה הקישו 0. לשירות הקישו 9." }] });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it.each(["selected", "issued", "awaiting_settlement"])("explains an existing %s phone enrollment", async state => {
    await store.create("another-call", "c1", "school-step");
    db.sql.prepare("UPDATE payment_orders SET state=? WHERE call_id='another-call'").run(state);
    expect(await respond({ isaacPackage: "1" })).toMatchObject({ name: "isaacPayExit",
      files: [{ text: "בקשת רכישה קודמת עדיין ממתינה לבדיקת התשלום. אין לשלם שוב לפני אימות. לחזרה הקישו 0. לשירות הקישו 9." }] });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("explains a pending-phone unique-index conflict after a concurrent selection", async () => {
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
      await store.create("winning-call", "c1", "school-step");
      return batch(statements);
    });
    expect(await respond({ isaacPackage: "1" })).toMatchObject({ name: "isaacPayExit",
      files: [{ text: "בקשת רכישה קודמת עדיין ממתינה לבדיקת התשלום. אין לשלם שוב לפני אימות. לחזרה הקישו 0. לשירות הקישו 9." }] });
    expect(await store.orderForCall("phone-hk")).toBeNull();
    expect((await store.orderForCall("winning-call"))!.state).toBe("selected");
  });

  it("keeps other purchase failures generic", async () => {
    await b.save("packages", { ...await b.record("packages", "school-step"), active: false }, "school-step");
    const unavailable = { name: "isaacPayExit", files: [{ text: "החבילה אינה זמינה לרכישה. לחזרה הקישו 0. לשירות הקישו 9." }] };
    expect(await respond({ isaacPackage: "1" })).toMatchObject(unavailable);
    vi.spyOn(db, "batch").mockRejectedValueOnce(new Error("Database unavailable"));
    expect(await respond({ isaacPackage: "2" })).toMatchObject(unavailable);
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("renews an activated phone subscription through the existing signed charge handler", async () => {
    const module = await issue(); provider(String(module.category));
    await respond({ isaacPayStatus: "OK" });
    vi.setSystemTime(new Date("2026-12-22T13:00:00Z"));
    const event = { MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", TransactionId: "987655",
      Confirmation: "approval", Amount: "59", Currency: "1", TransactionTime: "22/12/2026 14:00" };
    expect(await hook(event)).toMatchObject({ paid: true });
    expect(await hook(event)).toMatchObject({ duplicate: true });
    expect(counts()).toEqual([1, 2, 1]);
  });

  it("rolls back all grants if a decline arrives during verification", async () => {
    const module = await issue(); provider(String(module.category));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      if (new URLSearchParams(String(init.body)).get("Action") === "GetKevaJson") return Response.json(rows);
      db.sql.prepare("UPDATE payment_orders SET state='failed' WHERE call_id='phone-hk'").run();
      return Response.json(detail);
    }));
    expect(JSON.stringify(await respond({ isaacPayStatus: "OK" }))).toContain("התשלום לא אושר");
    expect(counts()).toEqual([0, 0, 0]);
  });

  it.each(["callback", "webhook", "sync"])("honors issued price, minutes and terms after catalog edits through %s", async completion => {
    const module = await issue();
    provider(String(module.category));
    await b.save("packages", { ...await b.record("packages", "school-step"), active: false, phone_enabled: false,
      price_ils: 99, minutes: 999, billing: "one_time", duration_months: 6 }, "school-step");
    if (completion === "callback") await respond({ isaacPayStatus: "OK" });
    else if (completion === "webhook") await hook({ MosadNumber: "7019554", Groupe: module.category, KevaId: "54321", Amount: "59", Currency: "1" });
    else await syncKevas(env, true);
    expect(counts()).toEqual([1, 1, 1]);
    expect(db.sql.prepare("SELECT price_agorot,monthly_minutes,term_months FROM subscriptions").get()).toEqual({ price_agorot: 5900, monthly_minutes: 60, term_months: null });
    expect(db.sql.prepare("SELECT amount_ils,minutes FROM sales_receipts").get()).toEqual({ amount_ils: 59, minutes: 60 });
    const standing = db.sql.prepare("SELECT monthly_agorot,snapshot FROM standing_orders").get()!;
    expect(standing.monthly_agorot).toBe(5900);
    expect(JSON.parse(String(standing.snapshot))).toMatchObject({ price_ils: 59, minutes: 60, billing: "monthly" });
  });

  it.each([["0", "/"], ["9", "/4"], ["ERROR", "/"]])("allows exit %s while payments are unavailable without processing results", async (key, destination) => {
    await issue();
    env.NEDARIM_PHONE_ENABLED = "false";
    expect(await respond({ isaacPayExit: key, isaacPayStatus: "OK" })).toMatchObject({ type: "goTo", goTo: destination });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("issued");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("handles hangup and cancels selection even when payments become unavailable", async () => {
    await respond({ isaacPackage: "1" });
    env.NEDARIM_PHONE_ENABLED = "false";
    expect(await respond({ PBXcallStatus: "HANGUP", isaacPayStatus: "OK" })).toEqual({ type: "hangup" });
    expect((await store.orderForCall("phone-hk"))!.state).toBe("cancelled");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_audit WHERE action='payment:pbx_no_result'").get()!.n).toBe(0);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM payment_issues WHERE kind='pbx_abandoned'").get()!.n).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("announces representative-only monthly plans but does not offer them as purchase keys", async () => {
    await b.save("packages", { ...await b.record("packages", "school-pace"), phone_enabled: false }, "school-pace");
    const menu = await respond();
    const text = JSON.stringify(menu.files);
    expect(text).toContain("סמול טוק, ב-119 שקלים לחודש");
    expect(text).not.toContain("דקות");
    expect(text).toContain("באמצעות נציג");
    expect(text).not.toContain("למנוי סמול טוק:");
    expect(text).toContain("למנוי סטארט:");
    expect(text).toContain("למנוי פרו:");
    expect((await respond({ isaacPackage: "2" })).name).toBe("isaacPayExit");
    expect(counts()).toEqual([0, 0, 0]);
  });
});

describe("five-package phone sales", () => {
  it.each([true, false])("quotes calendar terms rather than days when phone_enabled=%s", async phone_enabled => {
    await b.save("packages", { ...await b.record("packages", "school-foundations"), price_ils: 700, phone_enabled }, "school-foundations");
    await b.save("packages", { ...await b.record("packages", "school-mastery"), phone_enabled }, "school-mastery");
    const text = JSON.stringify(await respond());
    expect(text).toContain("לחצי שנה");
    expect(text).toContain("לשנה");
    expect(text).not.toMatch(/180|365|דקות/);
  });
  it("keeps the phone Master default, then saves the first-lesson choice through the tutor tool", async () => {
    await purchaseMaster();
    const original = db.sql.prepare("SELECT domains_json FROM subscriptions").get()!;
    expect(JSON.parse(String(original.domains_json)).every((d: any) => d.domain === "everyday")).toBe(true);
    expect(await masteryDomainGuidance(env.DB, "c1")).toContain("באיזה תחום הכי חשוב לך להתחזק?");
    const session = new TutorSession({} as WebSocket, env, settings(env), "owner") as any;
    session.customerId = "c1";
    session.controls = { lesson: {} };
    session.masteryDomain = true;
    session.ai = { addContext: vi.fn() };
    expect(await session.recordTool({ name: "save_mastery_domain", args: { domain: "travel" } })).toBe(true);
    expect(JSON.parse(String(db.sql.prepare("SELECT domains_json FROM subscriptions").get()!.domains_json))).toEqual([...JSON.parse(String(original.domains_json)), { domain: "travel" }]);
    expect(JSON.parse(String(db.sql.prepare("SELECT snapshot FROM payment_orders").get()!.snapshot)).guarantee_domain).toBe("travel");
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
    expect(await session.recordTool({ name: "save_mastery_domain", args: { domain: "business" } })).toBe(false);
  });
  it("does not offer or save a domain for missing, unpaid, anonymous or other customers", async () => {
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
    const module = await issue("5");
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
    expect(await saveMasteryDomain(env.DB, "c1", "travel")).toBe(false);
    await hook({ MosadNumber: "7019554", Groupe: module.category, Amount: "1490", Currency: "1", TransactionId: "987654", Confirmation: "approved" });
    for (const id of ["anonymous-1", "other", ""]) {
      expect(await masteryDomainGuidance(env.DB, id)).toBeNull();
      expect(await saveMasteryDomain(env.DB, id, "travel")).toBe(false);
    }
    for (const domain of [undefined, "", "everyday", "invented"]) expect(await saveMasteryDomain(env.DB, "c1", domain)).toBe(false);
    expect(await masteryDomainGuidance(env.DB, "c1")).not.toBeNull();
  });
  it("does not offer the phone choice for a web subscription or suspended access", async () => {
    await purchaseMaster();
    db.sql.exec("UPDATE payment_orders SET channel='web'");
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
    expect(await saveMasteryDomain(env.DB, "c1", "travel")).toBe(false);
    db.sql.exec("UPDATE payment_orders SET channel='phone'; UPDATE subscriptions SET access_suspended_at='2026-11-22T13:00:00Z'");
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
  });
  it("offers only in the first school lesson after purchase, not on subsequent lessons", async () => {
    await purchaseMaster();
    db.sql.exec(`INSERT INTO bots(id,label,role,created_at,updated_at) VALUES('master-teacher','Teacher','teacher','2026-11-01','2026-11-01');
      INSERT INTO call_customers(call_id,customer_id,bot_id,channel,created_at) VALUES('past-lesson','c1','master-teacher','phone','2026-11-22');
      INSERT INTO sessions(student_id,call_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,observations_json)
      VALUES('c1','past-lesson','2026-11-22T12:00:00Z','2026-11-22T12:05:00Z',300,1,1,'[]')`);
    expect(await masteryDomainGuidance(env.DB, "c1")).not.toBeNull();
    db.sql.exec("UPDATE sessions SET started_at='2026-11-22T13:01:00Z',ended_at='2026-11-22T13:06:00Z'");
    vi.setSystemTime(new Date("2026-11-22T13:10:00Z"));
    expect(await masteryDomainGuidance(env.DB, "c1")).toBeNull();
  });
  it("rolls back the domain choice if updating the purchase snapshot fails", async () => {
    await purchaseMaster();
    const original = db.sql.prepare("SELECT domains_json FROM subscriptions").get();
    db.sql.exec("CREATE TRIGGER domain_failure BEFORE UPDATE OF snapshot ON payment_orders BEGIN SELECT RAISE(ABORT,'snapshot update failed'); END");
    await expect(saveMasteryDomain(env.DB, "c1", "travel")).rejects.toThrow("snapshot update failed");
    expect(db.sql.prepare("SELECT domains_json FROM subscriptions").get()).toEqual(original);
  });
  it("exposes the domain tool only for eligible identified lessons", () => {
    const controls: Parameters<typeof buildSetupPayload>[0] = { ...controlsFromSettings(true), lesson: { level: "beginner", topic: "everyday", conversation_mode: "guided", learning_load: "light", correction_policy: "after_answer", closing_activity: "roleplay", vocabulary: [], grammar: [] } };
    for (const [customerId, masteryDomain, expected] of [["c1", true, true], ["c1", false, false], ["anonymous-1", true, false], [undefined, true, false]] as const) {
      expect(buildSetupPayload(controls, "test", "teacher", settings(env), { customerId, masteryDomain }).setup.tools[0].functionDeclarations.some(t => t.name === "save_mastery_domain")).toBe(expected);
    }
    expect(buildSetupPayload(controlsFromSettings(true), "test", "translator", settings(env), { customerId: "c1", masteryDomain: true }).setup.tools[0].functionDeclarations.some(t => t.name === "save_mastery_domain")).toBe(false);
  });
  it.each(SCHOOL_SALES_PACKAGE_IDS)("quotes the current price instead of stale text or recording for %s", async id => {
    env.SALES_MENU_AUDIO_URL = "https://example.test/menu.wav";
    env.SALES_MENU_AUDIO_VERSION = "v1";
    await b.save("packages", { ...await b.record("packages", id), price_ils: 321 }, id);
    const menu = await respond();
    expect(menu.files).not.toEqual([{ text: SALES_MENU_TEXT }]);
    const text = JSON.stringify(menu.files);
    expect(text).toContain("321 שקלים");
    expect(text).not.toContain("fileLink");
    expect(text).not.toContain("דקות");
  });
  it.each(["school-foundations", "school-mastery"])("quotes the current installment maximum for %s", async id => {
    env.SALES_MENU_AUDIO_URL = "https://example.test/menu.wav";
    env.SALES_MENU_AUDIO_VERSION = "v1";
    await b.save("packages", { ...await b.record("packages", id), max_payments: 3 }, id);
    const menu = await respond();
    const text = JSON.stringify(menu.files);
    expect(menu.files).not.toEqual([{ text: SALES_MENU_TEXT }]);
    expect(text).toContain("עד 3 תשלומים");
    expect(text).not.toContain("fileLink");
    expect(text).not.toContain("דקות");
  });
  it("uses one combined versioned recording, falling back to the exact approved text", async () => {
    expect((await respond()).files).toEqual([{ text: SALES_MENU_TEXT }]);
    env.SALES_MENU_AUDIO_URL = "https://example.test/sales.wav";
    expect((await respond()).files).toEqual([{ text: SALES_MENU_TEXT }]);
    env.SALES_MENU_AUDIO_VERSION = "v3";
    expect(await respond()).toMatchObject({ enabledKeys: "0,1,2,3,4,5,9", files: [{ fileLink: "https://example.test/sales.wav", fileName: "sales-menu-v3" }] });
    Object.assign(env, { TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0760000001", TLIVR_PROJECT_PATH: "/" });
    const response = await handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?key=cb&PBXnum=0760000001&PBXextensionPath=/3&PBXphone=0500000001&PBXcallId=recorded-sales"), env, settings(env), "sales");
    expect(response.files).toEqual([{ fileLink: "https://example.test/sales.wav", fileName: "sales-menu-v3" }, recordedFaqKey]);
    expect(await respond({ isaacPackage: "0" })).toMatchObject({ type: "goTo", goTo: "/" });
    expect(await respond({ isaacPackage: "9" })).toMatchObject({ type: "goTo", goTo: "/4" });
  });

  it.each([undefined, "", "full", "SINGLE", "other"])("keeps the existing sales and terms responses for mode=%s", async mode => {
    const menu = await respond();
    env.SALES_MENU_MODE = mode;
    env.SALES_SINGLE_AUDIO_URL = "https://example.test/single.mp3";
    env.SALES_SINGLE_AUDIO_VERSION = "draft1";
    expect(await respond()).toEqual(menu);
    expect(await respond({ isaacSinglePackage: "8" })).toEqual(menu);
    expect(await respond({ isaacSinglePackage: "8", isaacSalesService: "3" })).toEqual(menu);
    expect(await respond({ isaacPackage: "9" })).toMatchObject({ goTo: "/4" });
    expect((await respond({ isaacPackage: "1" })).files).toEqual([{ text: TERMS_STEP_TEXT }]);
    expect((await respond({ isaacPayConfirm: "2" })).files).toEqual([{ text: TERMS_TEXT + "במסלול שנבחר עד 60 דקות בחודש." }, { text: TERMS_STEP_TEXT }]);
  });

  it("offers only Start in single mode and uses its existing purchase path by package id", async () => {
    env.SALES_MENU_MODE = "single";
    expect(await respond()).toMatchObject({ name: "isaacSinglePackage", enabledKeys: "0,1,8,9", files: [{ text: SALES_SINGLE_TEXT }] });
    expect(JSON.stringify(await respond())).not.toContain("דקות");
    expect((await paymentResponse(store, env, "/", { PBXcallId: "phone-hk", isaacSinglePackage: "1" }, "c1", [...ids].reverse())).files).toEqual([{ text: SINGLE_TERMS_STEP_TEXT }]);
    expect(await store.orderForCall("phone-hk")).toMatchObject({ package_id: "school-step", amount_agorot: 5900, state: "selected" });
    expect(await respond({ isaacPayConfirm: "1" })).toMatchObject({ type: "creditCard", sum: 59, paymentsMode: "kevaMonthly", payments: 1 });
  });

  it.each(["1", "2", "3", "4", "5"])("retains full-menu recording and purchase key %s after single-menu 9", async choice => {
    env.SALES_MENU_AUDIO_URL = "https://example.test/full.mp3";
    env.SALES_MENU_AUDIO_VERSION = "clean1";
    const full = await respond();
    env.SALES_MENU_MODE = "single";
    expect((await respond()).files).toEqual([{ text: SALES_SINGLE_TEXT }]);
    expect(await respond({ isaacSinglePackage: "9" })).toEqual(full);
    expect((await respond({ isaacSinglePackage: "9", isaacPackage: choice })).files).toEqual([{ text: SINGLE_TERMS_STEP_TEXT }]);
    expect((await store.orderForCall("phone-hk"))?.package_id).toBe(ids[Number(choice) - 1]);
  });

  it("uses Isaac's exact first-menu and service-menu drafts", () => {
    expect(SALES_SINGLE_TEXT).toBe("רוצים לדעת אנגלית?! מומלץ להתחיל בסטארט: 3 אימונים בשבוע, ב־59 שקלים לחודש. להצטרפות הקישו 1. לכל החבילות הקישו 9. להנהלת חשבונות ושירות לקוחות הקישו 8. לחזרה הקישו 0.");
    expect(SALES_SERVICE_TEXT).toBe("להנהלת חשבונות הקישו 1. לבירור חשבון הקישו 2. לביטול מנוי הקישו 3. לחזרה הקישו 0.");
  });

  it.each(["", "9"])("opens or repeats the service submenu on selection %s without creating an order", async selection => {
    env.SALES_MENU_MODE = "single";
    expect(await respond({ isaacSinglePackage: "8", isaacSalesService: selection })).toMatchObject({
      name: "isaacSalesService", enabledKeys: "0,1,2,3", files: [{ text: SALES_SERVICE_TEXT }],
    });
    expect(await store.orderForCall("phone-hk")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["/", "/99"].flatMap(base => ["1", "2"].map(key => [base, key])))("hands service submenu base %s key %s to service without creating an order", async (base, key) => {
    env.SALES_MENU_MODE = "single";
    expect(await paymentResponse(store, env, base, { PBXcallId: "phone-hk", isaacSinglePackage: "8", isaacSalesService: key }, "c1", ids)).toEqual({
      type: "goTo", goTo: base === "/" ? "/4" : "/99/4", removeParams: ["isaacPackage", "isaacSales", "isaacSinglePackage", "isaacSalesService"],
    });
    expect(await store.orderForCall("phone-hk")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["0", "ERROR"])("returns from the service submenu on %s and clears its chained selections", async key => {
    env.SALES_MENU_MODE = "single";
    const response = await respond({ isaacSinglePackage: "8", isaacSalesService: key });
    expect(response).toMatchObject({ name: "isaacSinglePackage", files: [{ text: SALES_SINGLE_TEXT }], removeParams: ["isaacSinglePackage", "isaacSalesService"] });
    expect(await store.orderForCall("phone-hk")).toBeNull();
    expect((await respond({ isaacSinglePackage: "1" })).files).toEqual([{ text: SINGLE_TERMS_STEP_TEXT }]);
  });

  it("uses independent versioned service audio only when both settings exist", async () => {
    env.SALES_MENU_MODE = "single";
    env.SALES_SINGLE_AUDIO_URL = "https://example.test/start.mp3";
    env.SALES_SINGLE_AUDIO_VERSION = "start1";
    const service = () => respond({ isaacSinglePackage: "8" });
    expect((await service()).files).toEqual([{ text: SALES_SERVICE_TEXT }]);
    env.SALES_SERVICE_AUDIO_URL = "https://example.test/service.mp3";
    expect((await service()).files).toEqual([{ text: SALES_SERVICE_TEXT }]);
    delete env.SALES_SERVICE_AUDIO_URL;
    env.SALES_SERVICE_AUDIO_VERSION = "service1";
    expect((await service()).files).toEqual([{ text: SALES_SERVICE_TEXT }]);
    env.SALES_SERVICE_AUDIO_URL = "https://example.test/service.mp3";
    expect((await service()).files).toEqual([{ fileLink: "https://example.test/service.mp3", fileName: "sales-service-service1" }]);
    expect((await respond()).files).toEqual([{ fileLink: "https://example.test/start.mp3", fileName: "sales-single-start1" }]);
    expect((await respond({ isaacSinglePackage: "8", isaacSalesService: "0" })).files).toEqual([{ fileLink: "https://example.test/start.mp3", fileName: "sales-single-start1" }]);
  });

  it("keeps service reachable through full-menu 9 under the configured base", async () => {
    env.SALES_MENU_MODE = "single";
    expect(await paymentResponse(store, env, "/99", { PBXcallId: "phone-hk", isaacSinglePackage: "9", isaacPackage: "9" }, "c1", ids)).toMatchObject({
      type: "goTo", goTo: "/99/4", removeParams: expect.arrayContaining(["isaacSinglePackage", "isaacPackage"]),
    });
  });

  it.each(["0", "ERROR"])("returns from the single menu on %s and clears its callback parameter", async choice => {
    env.SALES_MENU_MODE = "single";
    expect(await respond({ isaacSinglePackage: choice })).toMatchObject({ type: "goTo", goTo: "/", removeParams: expect.arrayContaining(["isaacSinglePackage"]) });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("uses TTS until both single-menu audio settings exist, independently of full-menu audio", async () => {
    env.SALES_MENU_MODE = "single";
    env.SALES_MENU_AUDIO_URL = "https://example.test/full.mp3";
    env.SALES_MENU_AUDIO_VERSION = "clean1";
    env.SALES_SINGLE_AUDIO_URL = "https://example.test/start.mp3";
    expect((await respond()).files).toEqual([{ text: SALES_SINGLE_TEXT }]);
    delete env.SALES_SINGLE_AUDIO_URL;
    env.SALES_SINGLE_AUDIO_VERSION = "draft1";
    expect((await respond()).files).toEqual([{ text: SALES_SINGLE_TEXT }]);
    env.SALES_SINGLE_AUDIO_URL = "https://example.test/start.mp3";
    expect((await respond()).files).toEqual([{ fileLink: "https://example.test/start.mp3", fileName: "sales-single-draft1" }]);
    Object.assign(env, { TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0760000001", TLIVR_PROJECT_PATH: "/" });
    const callback = (extra = "") => handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?key=cb&PBXnum=0760000001&PBXextensionPath=/3&PBXphone=0500000001&PBXcallId=single-audio" + extra), env, settings(env), "sales");
    expect((await callback()).files).toEqual([{ fileLink: "https://example.test/start.mp3", fileName: "sales-single-draft1" }, recordedFaqKey]);
    expect((await callback("&isaacSinglePackage=9")).files).toEqual([{ fileLink: "https://example.test/full.mp3", fileName: "sales-menu-clean1" }, recordedFaqKey]);
    expect((await callback("&isaacSinglePackage=9&isaacPackage=9")).goTo).toBe("/4");
  });

  it.each([{ active: false }, { phone_enabled: false }, { price_ils: 79 }, { sessions_per_week: 7 }])("does not offer or charge a stale Start quote: %j", async change => {
    env.SALES_MENU_MODE = "single";
    await b.save("packages", { ...await b.record("packages", "school-step"), ...change }, "school-step");
    expect((await respond()).name).not.toBe("isaacSinglePackage");
    expect(await respond({ isaacSinglePackage: "1" })).toMatchObject({ name: "isaacPayExit" });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("does not substitute a different package when Start is absent from the call snapshot", async () => {
    env.SALES_MENU_MODE = "single";
    expect(await paymentResponse(store, env, "/", { PBXcallId: "phone-hk", isaacSinglePackage: "1" }, "c1", ["school-pace"])).toMatchObject({ name: "isaacPayExit" });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("keeps unknown single-menu keys on the first menu without creating an order", async () => {
    env.SALES_MENU_MODE = "single";
    expect(await respond({ isaacSinglePackage: "2" })).toMatchObject({ name: "isaacSinglePackage" });
    expect(await store.orderForCall("phone-hk")).toBeNull();
  });

  it("reads the shorter terms on 2 without charging, then approves only on 1", async () => {
    env.SALES_MENU_MODE = "single";
    expect((await respond({ isaacSinglePackage: "1" })).files).toEqual([{ text: SINGLE_TERMS_STEP_TEXT }]);
    for (let i = 0; i < 2; i++) {
      expect(await respond({ isaacPayConfirm: "2" })).toMatchObject({ name: "isaacPayConfirm", enabledKeys: "0,1,2", files: [{ text: SINGLE_TERMS_TEXT }, { text: SINGLE_TERMS_STEP_TEXT }] });
      expect((await store.orderForCall("phone-hk"))?.state).toBe("selected");
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(SINGLE_TERMS_STEP_TEXT.length).toBeLessThan(TERMS_STEP_TEXT.length);
    expect(SINGLE_TERMS_TEXT.length).toBeLessThan(TERMS_TEXT.length);
    expect(SINGLE_TERMS_TEXT).not.toContain("דקות");
    expect(SINGLE_TERMS_TEXT).toContain("בתשלום אחד או בתשלומים. לכל מנוי מכסת שימוש חודשית הוגנת. התשלום");
    expect(await respond({ isaacPayConfirm: "1" })).toMatchObject({ type: "creditCard", sum: 59 });
  });

  it("cancels the shorter terms on 0 without charging", async () => {
    env.SALES_MENU_MODE = "single";
    await respond({ isaacSinglePackage: "1" });
    expect(await respond({ isaacPayConfirm: "0" })).toMatchObject({ type: "goTo", removeParams: expect.arrayContaining(["isaacSinglePackage"]) });
    expect((await store.orderForCall("phone-hk"))?.state).toBe("cancelled");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads the approved terms on 2, returns to terms, and only issues on 1", async () => {
    expect(TERMS_STEP_TEXT).toBe("המשך התהליך מהווה הסכמה לתנאי השימוש ולתקנון. לאישור התקנון והמשך הקישו 1. לשמיעת התקנון הקישו 2.");
    expect(await respond({ isaacPackage: "1" })).toMatchObject({ name: "isaacPayConfirm", enabledKeys: "0,1,2", files: [{ text: TERMS_STEP_TEXT }] });
    Object.assign(env, { TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0760000001", TLIVR_PROJECT_PATH: "/", PUBLIC_BASE_URL: "https://example.test" });
    const callback = await handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?key=cb&PBXnum=0760000001&PBXextensionPath=/3&PBXphone=0500000001&PBXcallId=phone-hk&isaacPayConfirm=2"), env, settings(env), "sales");
    expect(callback.files).toEqual([{ text: TERMS_TEXT + "במסלול שנבחר עד 60 דקות בחודש." }, { text: TERMS_STEP_TEXT }]);
    for (let i = 0; i < 2; i++) {
      expect(await respond({ isaacPayConfirm: "2" })).toMatchObject({ type: "simpleMenu", name: "isaacPayConfirm", files: [{ text: TERMS_TEXT + "במסלול שנבחר עד 60 דקות בחודש." }, { text: TERMS_STEP_TEXT }] });
      expect((await store.orderForCall("phone-hk"))?.state).toBe("selected");
    }
    expect(await respond({ isaacPayConfirm: "1" })).toMatchObject({ type: "creditCard", paymentsMode: "kevaMonthly", payments: 1, sum: 59 });
    expect(JSON.stringify(await respond())).not.toContain("דקות");
    expect(JSON.stringify(callback.files)).toContain("עד 60 דקות בחודש");
    expect(JSON.stringify(callback.files)).not.toContain("180 דקות");
    expect(TERMS_TEXT).not.toContain("לא עוברות");
  });

  it.each([["4", 690, 6], ["5", 1490, 12]])("allows regular installments and grants the term subscription for key %s", async (choice, amount, months) => {
    expect((await respond({ isaacPackage: String(choice) })).files).toEqual([{ text: TERMS_STEP_TEXT }]);
    const module = await respond({ isaacPayConfirm: "1" });
    expect(module).toMatchObject({ type: "creditCard", sum: amount, payments: months, paymentsMode: "regular" });
    expect(module).not.toHaveProperty("kevaDay");
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM phone_keva_enrollments").get()!.n).toBe(0);
    const event = { MosadNumber: "7019554", Groupe: module.category, Amount: String(amount), Currency: "1", TransactionId: "987654", Confirmation: "approved" };
    await expect(hook({ ...event, Amount: "1" })).rejects.toMatchObject({ status: 400 });
    expect(counts()).toEqual([0, 0, 0]);
    expect(await hook(event)).toMatchObject({ paid: true });
    expect(await hook(event)).toMatchObject({ paid: true, duplicate: true });
    expect(counts()).toEqual([1, 1, 0]);
    expect(db.sql.prepare("SELECT term_months,monthly_minutes,period_number FROM subscriptions").get()).toMatchObject({ term_months: months, monthly_minutes: 150, period_number: 1 });
    expect(await b.hasPaidAccess("c1")).toBe(true);
  });

  it("reconciles one-time duration purchases through the same entitlement path", async () => {
    await respond({ isaacPackage: "4" });
    const module = await respond({ isaacPayConfirm: "1" });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const action = new URLSearchParams(String(init.body)).get("Action");
      return Response.json(action === "GetHistoryJson" ? [{ Groupe: module.category, Amount: "690", Currency: "1", TransactionId: "987654", Confirmation: "approved" }] : []);
    }));
    expect(await store.reconcile(env)).toMatchObject({ GetHistoryJson: { matched: 1 } });
    expect(counts()).toEqual([1, 1, 0]);
  });

  it("cancels at terms without charging or exposing minute wording", async () => {
    for (const choice of ["1", "2", "3", "4", "5"]) {
      const call = "cancel-" + choice;
      expect(JSON.stringify(await respond({ isaacPackage: choice }, call))).not.toContain("דקות");
      expect(await respond({ isaacPayConfirm: "0" }, call)).toMatchObject({ type: "goTo" });
      expect((await store.orderForCall(call))?.state).toBe("cancelled");
    }
    expect(counts()).toEqual([0, 0, 0]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("publishes the current package allowance and absolute price without private offers", async () => {
    const response = await worker.fetch(new Request("https://example.test/v1/public/packages"), env);
    expect(response.status).toBe(200);
    const data = await response.json() as { items: Record<string, any>[] };
    expect(data.items.find(p => p.id === "school-step")).toMatchObject({ name: "סטארט", sessions_per_week: 3,price_ils:59,minutes:60,monthly_minutes:60 });
    expect(data.items.find(p => p.id === "school-mastery")).toMatchObject({ sessions_per_week: 7, max_payments: 12,price_ils:1490,minutes:150 });
    expect(data.items.find(p => p.id === "school-step")).not.toHaveProperty("first_month_price_ils");
    expect(JSON.stringify(data)).not.toContain(SALES_OFFER_PACKAGE);
  });

  it("only exposes the Start introductory price while the new cohort is enabled, available and priced exactly as approved", async () => {
    const {enableStartIntro}=await import("./start-intro-fixture");
    enableStartIntro(db.sql);
    const request = async () => {
      const response=await worker.fetch(new Request("https://example.test/v1/public/packages"),env);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const result=await response.json() as {items:Record<string,any>[]};
      expect(JSON.stringify(result)).not.toContain("remaining");
      expect(result.items.filter(p=>p.id!=="school-step").every(p=>p.first_month_price_ils===undefined)).toBe(true);
      return result.items.find(p=>p.id==="school-step")!;
    };
    expect(await request()).toMatchObject({price_ils:59,minutes:180,monthly_minutes:180,first_month_price_ils:25});
    db.sql.exec("UPDATE start_intro_policy SET enabled=0");
    expect(await request()).not.toHaveProperty("first_month_price_ils");
    db.sql.exec("UPDATE start_intro_policy SET enabled=1; UPDATE console_records SET body=json_set(body,'$.monthly_minutes',60) WHERE kind='packages' AND id='school-step';");
    expect(await request()).not.toHaveProperty("first_month_price_ils");
    db.sql.exec("UPDATE console_records SET body=json_set(body,'$.monthly_minutes',180) WHERE kind='packages' AND id='school-step'");
    const insertCustomer=db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)");
    const insert=db.sql.prepare("INSERT INTO start_intro_quotes(order_id,customer_id,intro,state,created_at) VALUES (?,?,1,'paid',?)");
    for(let i=0;i<50;i++) {
      const id="filled-"+i, at="2026-12-03T12:00:00Z";
      insertCustomer.run(id,at,at);
      insert.run(id,id,at);
    }
    expect(await request()).toMatchObject({price_ils:59,minutes:180,monthly_minutes:180});
    expect(await request()).not.toHaveProperty("first_month_price_ils");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("offers service and return when the catalog is empty", async () => {
    db.sql.exec("UPDATE console_records SET body=json_set(body,'$.active',json('false')) WHERE kind='packages'");
    const response = await paymentResponse(store, env, "/", { PBXcallId: "empty-sales" }, "c1", []);
    expect(response).toMatchObject({ type: "simpleMenu", name: "isaacPayExit", enabledKeys: "0,9" });
    expect(JSON.stringify(response)).not.toContain("דקות");
  });
});

describe("approved Start introductory cohort", () => {
  it("charges exactly ₪25 once despite a provider reset and verifies Jan 3 renewal ₪59, 180 minutes", async () => {
    const {enableStartIntro}=await import("./start-intro-fixture");
    enableStartIntro(db.sql);
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    db.sql.prepare("UPDATE console_settings SET body=? WHERE id='monthly-grant-policy:v1'").run(JSON.stringify({effective_at:"2026-12-03T00:00:00Z",carry_months:0}));
    const selection=await respond({isaacPackage:"1"});
    expect(JSON.stringify(selection)).toContain("25 שקלים");
    expect(JSON.stringify(selection)).toContain("180 דקות");
    const module=await respond({isaacPayConfirm:"1"});
    expect(module).toMatchObject({type:"creditCard",paymentsMode:"kevaMonthly",sum:25});
    immediateProvider(String(module.category),"25",{onCharge:()=>{detail.KevaNextDate="03/12/2026";detail.KevaAmount="25";}});
    Object.assign(detail,{CreatedDate:"03/12/2026",KevaNextDate:"03/12/2026"});
    rows[0].CreationDate="03/12/2026";
    await hook({MosadNumber:"7019554",Groupe:module.category,KevaId:"54321",Amount:"25",Currency:"1",NextDate:"03/12/2026"});
    expect(detail.KevaNextDate).toBe("03/01/2027");
    await respond({isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
    await respond({isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
    const charges=providerForms().filter(form=>form.get("Action")==="TashlumBodedNew");
    expect(charges).toHaveLength(1);
    expect(charges[0].get("Amount")).toBe("25");
    expect(detail).toMatchObject({KevaNextDate:"03/01/2027",KevaAmount:"59.00"});
    expect(db.sql.prepare("SELECT state,intro FROM start_intro_quotes").get()).toEqual({state:"paid",intro:1});
    expect(db.sql.prepare("SELECT amount_ils,minutes,expires_at FROM sales_receipts").get()).toEqual({amount_ils:25,minutes:180,expires_at:"2027-01-03T13:00:00.000+00:00"});
    expect(db.sql.prepare("SELECT price_agorot,monthly_minutes FROM subscriptions").get()).toEqual({price_agorot:5900,monthly_minutes:180});
  });
});

it.each(["single","full"])("reads the active Start price instead of an earlier sales recording (%s)", async mode => {
  const { enableStartIntro } = await import("./start-intro-fixture");
  enableStartIntro(db.sql);
  Object.assign(env,{ SALES_MENU_MODE:mode, SALES_MENU_AUDIO_URL:"https://example.test/old-full.wav",
    SALES_MENU_AUDIO_VERSION:"old", SALES_SINGLE_AUDIO_URL:"https://example.test/old-single.wav", SALES_SINGLE_AUDIO_VERSION:"old" });
  const menu = await respond();
  const text = JSON.stringify(menu.files);
  expect(text).not.toContain("fileLink");
  expect(text).toContain("180 דקות בכל חודש");
  expect(text).toContain("50 המקומות הראשונים");
  expect(text).toContain("25 שקלים לחודש הראשון");
  expect(text).toContain("59 שקלים לחודש");
  expect(text).toContain("כולל מע״מ");
  expect(db.sql.prepare("SELECT count(*) n FROM start_intro_quotes").get()).toEqual({n:0});
});

describe("approved buyer IVR through actual /3 callback",()=>{
  const callback=(params:Record<string,string>={},id="buyer")=>handleCallback(new Request("https://example.test/v1/technoline/ivr/sales?"+new URLSearchParams({
    key:"cb",PBXnum:"0765673575",PBXextensionPath:"/3",PBXphone:"0500000001",PBXcallId:id,...params
  })),env,settings(env),"sales");
  let clips:Map<string,string>;
  const source=(file:Record<string,any>)=>clips.get(file.fileName)??file.text;
  beforeEach(async()=>{
    const {enableStartIntro}=await import("./start-intro-fixture");enableStartIntro(db.sql);
    Object.assign(env,{TLIVR_PROJECT_ENABLED:"true",TLIVR_CALLBACK_SECRET:"cb",TLIVR_SYSTEM_PHONE:"0765673575",TLIVR_PROJECT_PATH:"/",SALES_MENU_MODE:"single"});
    clips=await seedApprovedBuyerAudio(env);
  });
  it("offers stable 1–7 and 0 only, no stale menu, price or eligibility chatter",async()=>{
    const result=await callback();
    expect(result).toMatchObject({name:"isaacBuyerPackage",enabledKeys:"0,1,2,3,4,5,6,7",files:[{fileLink:"https://example.test/brand/phone/ivr-approved-packages-b6c4a45d1263.wav",fileName:"ivr-approved-packages-b6c4a45d1263"}]});
    expect(await callback({isaacSinglePackage:"1",isaacPackage:"1"})).toMatchObject({name:"isaacBuyerPackage"});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([["1","school-step",25,"180",1],["2","school-pace",119,"200",1],["3","school-fluent",199,"300",1],["4","school-foundations",690,"150",6],["5","school-mastery",1490,"150",12]])(
    "quotes plan %s from frozen snapshot before issuing card module",async(key,pkg,amount,minutes,payments)=>{
    await callback();
    const result=await callback({isaacBuyerPackage:String(key)});
    expect(result).toMatchObject({name:expect.stringMatching(/^isaacBuyerQuote[a-f0-9]{16}$/),enabledKeys:"0,1"});
    const copy=source(result.files[0]);
    expect(copy).toContain(amount+" שקלים");expect(copy).toContain(minutes+" דקות");expect(copy).toContain("כולל מע״מ");
    expect(copy).not.toContain("זכאות");expect(copy).not.toContain("50 המקומות");
    expect(await store.orderForCall("buyer")).toBeNull();
    const issued=await callback({[result.name]:"1"});
    expect(issued).toMatchObject({type:"creditCard",sum:amount,payments});
    expect(await callback({[result.name]:"1"})).not.toMatchObject({type:"creditCard"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not create any order from stale consent/settlement, nor reserve twice",async()=>{
    await callback();
    expect(await callback({isaacBuyerPackage:"1",isaacPayConfirm:"1"})).toMatchObject({type:"goTo",goTo:"/4"});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("never silently switches the 51st intro to regular; reserve regular and wait for explicit price confirmation",async()=>{
    const insertCustomer=db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)");
    const insert=db.sql.prepare("INSERT INTO start_intro_quotes(order_id,customer_id,intro,state,created_at) VALUES (?,?,1,'paid',?)");
    for(let i=0;i<50;i++){const id="cap-"+i,at="2026-12-03T12:00:00Z";insertCustomer.run(id,at,at);insert.run(id,id,at);}
    await callback();
    const regular=await callback({isaacBuyerPackage:"1"});
    expect(regular).toMatchObject({name:expect.stringMatching(/^isaacBuyerQuote/),files:[{fileLink:expect.stringContaining("/sales-audio/")}]});
    expect(source(regular.files[0])).toContain("59 שקלים לחודש בחיוב אוטומטי");
    expect(source(regular.files[0])).not.toContain("25 שקלים");
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(await callback({[regular.name]:"1"})).toMatchObject({type:"creditCard",sum:59});
    expect(db.sql.prepare("SELECT COUNT(*) n FROM start_intro_quotes WHERE intro=1").get()).toEqual({n:50});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps FAQ/accounting separate, with zero order creation or cancellation from unstated routing",async()=>{
    await callback();
    expect(await callback({isaacBuyerPackage:"6"})).toMatchObject({name:"isaacBuyerFaq",enabledKeys:"0,1,2,3"});
    expect(await callback({isaacBuyerFaq:"1"})).toMatchObject({name:"isaacBuyerFaqBack"});
    expect(await callback({isaacBuyerFaqBack:"0"})).toMatchObject({name:"isaacBuyerFaq"});
    expect(await callback({isaacBuyerFaq:"0"})).toMatchObject({name:"isaacBuyerPackage"});
    expect(await callback({isaacBuyerPackage:"7"})).toMatchObject({name:"isaacBuyerAccounting",enabledKeys:"0,1,2"});
    expect(await callback({isaacBuyerAccounting:"0"})).toMatchObject({name:"isaacBuyerPackage"});
    await callback({isaacBuyerPackage:"7"});
    expect(await callback({isaacBuyerAccounting:"2"})).toMatchObject({name:"isaacCancelSubscription",enabledKeys:"0"});
    expect(await callback({isaacCancelSubscription:"0"})).toMatchObject({type:"goTo",goTo:"/4"});
    expect(await callback()).toMatchObject({name:"isaacBuyerPackage"});
    expect(await callback({isaacBuyerPackage:"7"})).toMatchObject({name:"isaacBuyerAccounting"});
    expect(await callback({isaacBuyerAccounting:"1"})).toMatchObject({type:"goTo",goTo:"/4"});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("the selected Start transaction succeeds once through actual /3 and duplicate callbacks",async()=>{
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    await callback();
    const quote=await callback({isaacBuyerPackage:"1"});
    const module=await callback({[quote.name]:"1"});
    immediateProvider(String(module.category),"25",{onCharge:()=>{detail.KevaNextDate="03/12/2026";detail.KevaAmount="25";}});
    Object.assign(detail,{CreatedDate:"03/12/2026",KevaNextDate:"03/12/2026"});rows[0].CreationDate="03/12/2026";
    await hook({MosadNumber:"7019554",Groupe:module.category,KevaId:"54321",Amount:"25",Currency:"1",NextDate:"03/12/2026"});
    expect(await callback({isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"})).toMatchObject({name:"isaacPayExit",files:[{fileLink:"https://example.test/brand/phone/ivr-approved-payment-success-33861db1c5a8.wav",fileName:"ivr-approved-payment-success-33861db1c5a8"}]});
    await callback({isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
    expect(providerForms().filter(form=>form.get("Action")==="TashlumBodedNew")).toHaveLength(1);
    expect(detail).toMatchObject({KevaNextDate:"03/01/2027",KevaAmount:"59.00"});
    expect(db.sql.prepare("SELECT amount_ils,minutes FROM sales_receipts").get()).toEqual({amount_ils:25,minutes:180});
  });
  it("0 at a preview returns to plan selection with no order or reservation; stale confirmation cannot buy next plan",async()=>{
    await callback();
    const first=await callback({isaacBuyerPackage:"1"});
    expect(await callback({[first.name]:"0"})).toMatchObject({name:"isaacBuyerPackage"});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(db.sql.prepare("SELECT COUNT(*) n FROM start_intro_quotes").get()).toEqual({n:0});
    const next=await callback({isaacBuyerPackage:"4"});
    expect(next.name).not.toBe(first.name);
    expect(await callback({[first.name]:"1"})).toMatchObject({name:next.name});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(await callback({[next.name]:"1"})).toMatchObject({type:"creditCard",sum:690});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("intro preview 25 lost to a concurrent last-slot purchase requires a new regular 59 confirmation",async()=>{
    await callback();const preview=await callback({isaacBuyerPackage:"1"});
    expect(source(preview.files[0])).toContain("25 שקלים");
    for(let i=0;i<50;i++){
      const id="drift-"+i,at="2026-12-03T12:00:00Z";
      db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)").run(id,at,at);
      db.sql.prepare("INSERT INTO start_intro_quotes VALUES (?, ?, 1, 'paid', ?)").run(id,id,at);
    }
    const newQuote=await callback({[preview.name]:"1"});
    expect(newQuote.name).not.toBe(preview.name);
    expect(source(newQuote.files[0])).toContain("המחיר או התנאים השתנו. אנא אשרו מחדש.");
    expect(source(newQuote.files[1])).toContain("59 שקלים לחודש");
    expect(await store.orderForCall("buyer")).toMatchObject({amount_agorot:5900,state:"selected"});
    expect(await callback({[preview.name]:"1"})).toMatchObject({name:newQuote.name});
    expect(await callback({isaacPayConfirm:"1"})).toMatchObject({name:newQuote.name});
    expect(await callback({[newQuote.name]:"1"})).toMatchObject({type:"creditCard",sum:59});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("payment availability closed omits every unavailable package while retaining FAQ, account and back",async()=>{
    env.NEDARIM_PHONE_ENABLED="false";
    expect(await callback()).toMatchObject({name:"isaacBuyerPackage",enabledKeys:"0,6,7"});
    expect(await callback({isaacBuyerPackage:"1"})).toMatchObject({name:"isaacBuyerPackage",enabledKeys:"0,6,7"});
    expect(await store.orderForCall("buyer")).toBeNull();
  });

  it("keeps stable package keys when a plan is disabled and routes a stale offered key to service",async()=>{
    await callback();
    await b.save("packages",{...await b.record("packages","school-pace"),active:false},"school-pace");
    expect(await callback({isaacBuyerPackage:"2"})).toMatchObject({type:"goTo",goTo:"/4"});
    const fresh=await callback();
    expect(fresh.enabledKeys).toBe("0,1,3,4,5,6,7");
    expect(await store.orderForCall("buyer")).toBeNull();
  });
  it("the FAQ uses the same admitted service voice path and a failed admission leads to /4",async()=>{
    Object.assign(env,{AI:{},GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
    await callback();
    expect(await callback({isaacBuyerPackage:"6"})).toMatchObject({name:"isaacBuyerFaq",enabledKeys:"0,1,2,3,4",files:[
      {fileLink:"https://example.test/brand/phone/ivr-approved-faq-a945d7ac6a54.wav",fileName:"ivr-approved-faq-a945d7ac6a54"},
      {fileLink:"https://example.test/brand/phone/ivr-approved-ask-voice-2584b14b0ffc.wav",fileName:"ivr-approved-ask-voice-2584b14b0ffc"}
    ]});
    expect(await callback({isaacBuyerFaq:"1"})).toMatchObject({name:"isaacBuyerFaqBack",enabledKeys:"0,4",files:[
      {text:expect.stringContaining("מאה ושמונים דקות")},
      {fileLink:"https://example.test/brand/phone/ivr-approved-back-116431d90d06.wav",fileName:"ivr-approved-back-116431d90d06"},
      {fileLink:"https://example.test/brand/phone/ivr-approved-ask-voice-2584b14b0ffc.wav",fileName:"ivr-approved-ask-voice-2584b14b0ffc"}
    ]});
    expect(await callback({isaacBuyerFaqBack:"4"})).toMatchObject({type:"goTo",goTo:"/7"});
    const admission=await b.record("service-voice-admission","buyer");
    expect(admission).toMatchObject({source:"sales",state:"pending"});
    db.sql.prepare("UPDATE console_records SET body=json_set(body,'$.runs',2) WHERE kind='service-voice-admission' AND id='buyer'").run();
    expect(await callback()).toMatchObject({name:"isaacBuyerPackage"});
    await callback({isaacBuyerPackage:"6"});
    expect(await callback({isaacBuyerFaq:"4"})).toMatchObject({type:"goTo",goTo:"/4"});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("a second monthly enrollment is still blocked before card despite the new buyer flow",async()=>{
    await store.create("pending-earlier","c1","school-step",false,env);
    await callback();
    const next=await callback({isaacBuyerPackage:"2"});
    const blocked=await callback({[next.name]:"1"});
    expect(blocked).toMatchObject({name:"isaacPayExit",files:[{text:expect.stringContaining("אין לשלם שוב לפני אימות")}]});
    expect(await store.orderForCall("buyer")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

});
