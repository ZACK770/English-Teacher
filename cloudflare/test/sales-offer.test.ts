import { PERSONAL_OPTIONS_PROMPT } from "../src/personal-phone-preferences";
import { menuRecording } from "./menu-recording-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { BusinessStore } from "../src/business";
import { dispatchCallbacks, normalizePhone, submitCallback } from "../src/callbacks";
import { type Env, settings } from "../src/env";
import { controlsFromSettings } from "../src/controls";
import { ProgressStore } from "../src/progress";
import { TutorSession } from "../src/session";
import { ExistingMonthlyEnrollmentError, PaymentStore, paymentResponse } from "../src/payments";
import { SubscriptionStore } from "../src/subscriptions";
import { handleCallback } from "../src/pbx";
import { CONTACT_OPTOUT_PROMPT, CONTACT_OPTOUT_CONFIRMATION, CONTACT_SUPPRESSED } from "../src/contact-suppression";
import { customerBought, enterSalesOffer, offerGift, offerSchedule, queueTestSalesOffer, salesOfferAllowed, salesOfferDialError, salesOfferResponse, selectSalesOffers, SALES_OFFER_TEXT, SALES_OFFER_RECORDING } from "../src/sales-offer";

let sql: DatabaseSync, b: BusinessStore, env: Env;
const now = new Date("2026-06-15T14:00:00Z");
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  sql = new DatabaseSync(":memory:");
  for (const name of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(n => n.endsWith(".sql")).sort()) sql.exec(readFileSync(new FileURL("../migrations/" + name, import.meta.url), "utf8"));
  // Historical baseline for the superseded campaign; new-cohort tests use the rollout migration unchanged.
  sql.exec("UPDATE start_intro_policy SET enabled=0; UPDATE plans SET included_minutes=60 WHERE id='school-step'; UPDATE console_records SET body=json_remove(json_set(body,'$.minutes',60,'$.monthly_minutes',60),'$.first_month_price_ils') WHERE kind='packages' AND id='school-step';");
  const db = {
    prepare(query: string) {
      let args: any[] = [];
      const stmt = {
        bind(...values: any[]) { args = values; return stmt; },
        first: async () => sql.prepare(query).get(...args) ?? null,
        all: async () => ({ results: sql.prepare(query).all(...args), success: true }),
        run: async () => ({ success: true, meta: { changes: Number(sql.prepare(query).run(...args).changes) } }),
      };
      return stmt;
    },
    async batch(statements: any[]) { return Promise.all(statements.map(s => s.all())); },
  } as unknown as D1Database;
  env = { DB: db, SALES_OFFER_MODE: "on", SALES_OFFER_OUTBOUND_MODE: "on", TLIVR_SYSTEM_API_KEY: "test", TLIVR_CALLBACK_EXTENSION_ID: "123" } as Env;
  b = new BusinessStore(db);
  await b.save("customers", { name: "Learner", phone: "0501111111" }, "learner");
  await b.save("ivr-events", { customer_id: "learner", route: "sales" }, "event");
  sql.prepare("UPDATE console_records SET created_at=? WHERE id='event'").run("2026-06-14T12:00:00Z");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "OK", errorCode: 0 })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); sql.close(); });
const offerId = "sales-offer:learner";
async function answered() {
  await selectSalesOffers(env);
  sql.prepare("UPDATE callback_requests SET status='dialed',updated_at=?").run(now.toISOString());
  await enterSalesOffer(b, env, "call", "learner");
}

async function tutorCalls(customerId = "learner", count = 3, seconds = 200, role = "teacher") {
  sql.prepare("INSERT OR IGNORE INTO bots(id,label,role,created_at,updated_at) VALUES (?,?,?,?,?)")
    .run(role, role, role, now.toISOString(), now.toISOString());
  for (let i = 0; i < count; i++) {
    const callId = customerId + "-" + role + "-" + i;
    sql.prepare("INSERT INTO call_customers VALUES (?,?,?,?,?)").run(callId, customerId, role, "phone", now.toISOString());
    sql.prepare(`INSERT INTO sessions(student_id,call_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,observations_json)
      VALUES (?,?,?,?,?,1,1,'[]')`).run(customerId, callId, "2026-01-01T12:00:00Z", "2026-01-01T12:05:00Z", seconds);
  }
}

function freeUsage(product: string, billed: number | null, reserved = billed ?? 300, date = now.toISOString()) {
  const id = "free-" + sql.prepare("SELECT COUNT(*) AS n FROM usage_allocations").get()!.n;
  sql.prepare("INSERT INTO usage_allocations(call_id,customer_id,product,reserved_seconds,billed_seconds,created_at) VALUES (?,'learner',?,?,?,?)")
    .run(id, product, reserved, billed, date);
}

describe("outbound sales approval gate", () => {
  it.each([undefined, "off"] as const)("does not enqueue offers with outbound mode %s even if sales mode is on", async mode => {
    env.SALES_OFFER_OUTBOUND_MODE = mode;
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    env.SALES_OFFER_TEST_AT = new Date(+now + 60_000).toISOString();
    await selectSalesOffers(env);
    await expect(queueTestSalesOffer(env, "0501111111", new Date(+now + 60_000))).rejects.toMatchObject({ status:403 });
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
    expect(await b.list("sales-offers")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, "off"] as const)("holds queued offers without blocking a consented form callback, mode %s", async mode => {
    await selectSalesOffers(env);
    const before = sql.prepare("SELECT * FROM callback_requests WHERE id=?").get(offerId);
    expect(before).toMatchObject({ source:"sales_offer", status:"queued", attempts:0 });
    const offerBefore = await b.record("sales-offers", offerId);
    env.SALES_OFFER_OUTBOUND_MODE = mode;
    const request = new Request("https://example.test", { method:"POST", body:JSON.stringify({
      name:"Learner",phone:"0501111111",for_whom:"self",timing:"scheduled",consent:true,source:"landing",
    }) });
    const response = await submitCallback(request,env);
    const {id} = await response.json() as {id:string};
    expect(response.status).toBe(201);
    sql.prepare("UPDATE callback_requests SET next_attempt_at=? WHERE id=?").run(now.toISOString(), id);
    expect(await dispatchCallbacks(env)).toEqual({sent:1,queued:1});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sql.prepare("SELECT status,attempts FROM callback_requests WHERE id=?").get(id)).toEqual({status:"dialed",attempts:1});
    expect(sql.prepare("SELECT * FROM callback_requests WHERE id=?").get(offerId)).toEqual(before);
    expect(await b.record("sales-offers", offerId)).toEqual(offerBefore);
    expect(await salesOfferDialError(env,offerId,"0501111111",now)).toBe("Outbound sales offers paused");
  });

  it("does not rewrite overdue schedules or retry stale marketing claims while paused", async () => {
    await selectSalesOffers(env);
    const insert = sql.prepare(`INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,source,consent_at,status,attempts,created_at,updated_at,next_attempt_at)
      VALUES ('stale-sales','0501111111','','self','','scheduled','sales_offer',?,'dialing',1,?,?,?)`);
    insert.run(now.toISOString(), now.toISOString(), new Date(+now - 30*60_000).toISOString(), now.toISOString());
    const before=sql.prepare("SELECT * FROM callback_requests ORDER BY id").all();
    const offersBefore=await b.list("sales-offers");
    env.SALES_OFFER_OUTBOUND_MODE="off";
    vi.setSystemTime(new Date("2026-06-15T23:00:00Z"));
    expect(await dispatchCallbacks(env)).toEqual({skipped:"outside calling hours"});
    vi.setSystemTime(new Date("2026-06-16T05:00:00Z"));
    await selectSalesOffers(env);
    expect(await dispatchCallbacks(env)).toEqual({sent:0,queued:0});
    expect(sql.prepare("SELECT * FROM callback_requests ORDER BY id").all()).toEqual(before);
    expect(await b.list("sales-offers")).toEqual(offersBefore);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves returning callers and fulfillment of an already dialed offer while the gate is off", async () => {
    await selectSalesOffers(env);
    sql.prepare("UPDATE callback_requests SET status='dialed',updated_at=?").run(now.toISOString());
    env.SALES_OFFER_OUTBOUND_MODE="off";
    expect(await salesOfferDialError(env,offerId,"0501111111",now,true)).toBeNull();
    await enterSalesOffer(b,env,"return-call","learner");
    expect(await b.loadContext("return-call")).toMatchObject({offer_call:offerId});
    expect(await salesOfferResponse(b,env,"/",{PBXcallId:"return-call"},"learner")).toMatchObject({name:"isaacOffer"});
    // Only simulation; no provider request or real payment is allowed in this test.
    const create=vi.spyOn(PaymentStore.prototype,"create").mockRejectedValueOnce(new Error("unavailable"));
    expect(await salesOfferResponse(b,env,"/",{PBXcallId:"return-call",isaacOffer:"1"},"learner")).toMatchObject({name:"isaacOfferUnavailable"});
    expect(create).toHaveBeenCalled();
    expect(await b.record("sales-offers",offerId)).toMatchObject({status:"accepted"});
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("rolling sales offers", () => {
  it.each([
    ["sales_offer", "14341", "14341"],
    ["landing", "14341", "123"],
    ["sales_offer", undefined, "123"],
    ["sales_offer", "", "123"],
  ])("dials source %s with offer override %s through extension %s", async (source, override, expected) => {
    env.SALES_OFFER_EXTENSION_ID = override;
    phoneCalls("learner", 4, "2026-06-12T12:00:00Z");
    await selectSalesOffers(env);
    sql.prepare("UPDATE callback_requests SET source=?").run(source);
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)))
      .toMatchObject({ messagesType: "extensionActivation", extensionActivation: expected });
    expect(env.TLIVR_CALLBACK_EXTENSION_ID).toBe("123");
  });

  function phoneCalls(customerId: string, count: number, lastAt: string) {
    const insert = sql.prepare("INSERT INTO call_customers VALUES (?,?,?,?,?)");
    for (let i = 0; i < count; i++) {
      insert.run(customerId + "-" + i, customerId, "ivr", "phone", lastAt);
    }
  }

  beforeEach(() => {
    env.SALES_OFFER_AUDIENCE = "rolling";
    env.SALES_OFFER_ROLLING_START_AT = now.toISOString();
  });

  it("uses a gated backlog start and deduplicates repeated selection", async () => {
    phoneCalls("learner", 4, "2026-06-12T12:00:00Z");
    env.SALES_OFFER_MODE = "allowlist";
    env.SALES_OFFER_ALLOWLIST = "0501111111";
    await selectSalesOffers(env);
    env.SALES_OFFER_MODE = "on";
    await selectSalesOffers(env, new Date(+now - 1));
    expect(sql.prepare("SELECT id FROM callback_requests").all()).toEqual([]);
    await selectSalesOffers(env);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT id,next_attempt_at FROM callback_requests").all())
      .toEqual([{ id: offerId, next_attempt_at: now.toISOString() }]);
  });

  it("uses the configured two-call threshold without including one-call customers", async () => {
    env.SALES_OFFER_MIN_TUTOR_CALLS = "2";
    phoneCalls("learner", 1, "2026-06-12T12:00:00Z");
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT id FROM callback_requests").all()).toEqual([]);
    sql.prepare("INSERT INTO call_customers VALUES ('second','learner','ivr','phone','2026-06-12T12:00:00Z')").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT id FROM callback_requests").all()).toEqual([{ id: offerId }]);
  });

  it("dials all 70 late-day callbacks across the next calling day without expiry losses", async () => {
    vi.setSystemTime(new Date("2026-06-15T18:50:00Z"));
    for (let i = 0; i < 70; i++) {
      const id = "backlog-" + i;
      await b.save("customers", { name: id, phone: "050" + String(i).padStart(7, "0") }, id);
      phoneCalls(id, 4, "2026-06-12T12:00:00Z");
    }
    await selectSalesOffers(env);
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 20 });
    vi.setSystemTime(new Date("2026-06-15T19:00:00Z"));
    expect(await dispatchCallbacks(env)).toMatchObject({ skipped: "outside calling hours" });
    vi.setSystemTime(new Date("2026-06-16T05:00:00Z"));
    for (let i = 0; i < 3; i++) {
      await selectSalesOffers(env);
      await dispatchCallbacks(env);
      vi.setSystemTime(new Date(Date.now() + 600000));
    }
    expect(sql.prepare("SELECT status,COUNT(*) AS n FROM callback_requests GROUP BY status").all())
      .toEqual([{ status: "dialed", n: 70 }]);
    expect(fetch).toHaveBeenCalledTimes(70);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM callback_requests").get()!.n).toBe(70);
  });

  it("recovers an expired but never attempted offer without repeating an attempted failure", async () => {
    phoneCalls("learner", 4, "2026-06-12T12:00:00Z");
    await selectSalesOffers(env);
    sql.prepare("UPDATE callback_requests SET status='failed',last_error='Sales offer unavailable or expired'").run();
    vi.setSystemTime(new Date("2026-06-16T05:00:00Z"));
    await selectSalesOffers(env);
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 1 });
    sql.prepare("UPDATE callback_requests SET status='failed',last_error='Sales offer unavailable or expired'").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT status,attempts FROM callback_requests").get()).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("counts physical calls, not shared streaming segments, and honors the quota alternative", async () => {
    phoneCalls("learner", 1, "2026-06-14T06:00:00Z");
    for (const suffix of ["1", "2", "3"]) {
      sql.prepare("INSERT INTO call_customers VALUES (?,?,?,?,?)")
        .run("learner-0~" + suffix, "learner", "teacher", "phone", "2026-06-14T06:05:00Z");
    }
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
    await b.save("policies", { enabled: true, trial_total_seconds: 60 }, "trial");
    freeUsage("school", 60);
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toMatchObject({ rolling: true });
  });

  it("uses the last call plus 24 hours and moves a closed slot into calling hours", async () => {
    phoneCalls("learner", 4, "2026-06-15T20:00:00Z");
    vi.setSystemTime(new Date("2026-06-16T20:00:00Z"));
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
    vi.setSystemTime(new Date("2026-06-17T05:00:00Z"));
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT next_attempt_at FROM callback_requests").get())
      .toMatchObject({ next_attempt_at: "2026-06-17T05:00:00.000Z" });
  });

  it("rechecks the last call before sending and does not retry an uncertain send", async () => {
    phoneCalls("learner", 4, "2026-06-14T06:00:00Z");
    await selectSalesOffers(env);
    sql.prepare("INSERT INTO call_customers VALUES (?,?,?,?,?)")
      .run("new", "learner", "ivr", "phone", now.toISOString());
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT next_attempt_at FROM callback_requests").get())
      .toMatchObject({ next_attempt_at: "2026-06-16T14:00:00.000Z" });
    vi.setSystemTime(new Date("2026-06-16T14:00:00Z"));
    vi.mocked(fetch).mockRejectedValueOnce(new Error("timeout"));
    await dispatchCallbacks(env);
    await dispatchCallbacks(env);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ dialRetries: 0 });
    expect(sql.prepare("SELECT status,attempts,next_attempt_at FROM callback_requests").get())
      .toMatchObject({ status: "failed", attempts: 1, next_attempt_at: null });
  });

  it("excludes QA and configured test recipients", async () => {
    phoneCalls("learner", 4, "2026-06-14T06:00:00Z");
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    await selectSalesOffers(env);
    env.SALES_OFFER_TEST_PHONES = "";
    sql.exec("UPDATE customers SET source='qa-test' WHERE id='learner'");
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
  });
  it("excludes Isaac from customer selection and queued dialing with test calls disabled", async () => {
    await b.save("customers", { name: "Isaac", phone: "0527180504" }, "learner");
    phoneCalls("learner", 4, "2026-06-14T06:00:00Z");
    env.SALES_OFFER_TEST_PHONES = "";
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).not.toBeNull();
    env.SALES_OFFER_EXCLUDE_PHONES = "0527180504";
    expect(await salesOfferDialError(env, offerId, "0527180504", now))
      .toBe("Sales offer gate disabled for phone");
    sql.prepare("DELETE FROM console_records WHERE kind='sales-offers'").run();
    sql.prepare("DELETE FROM callback_requests").run();
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
    expect(salesOfferAllowed(env, "0527180504")).toBe(false);
  });
});

describe("quota-exhausted sales offer audience", () => {
  beforeEach(() => {
    env.SALES_OFFER_AUDIENCE = "quota_exhausted";
    sql.prepare("DELETE FROM console_records WHERE kind IN ('ivr-events','policies')").run();
  });
  it("matches accessSummary for the default opening and monthly free calls, without sales entry", async () => {
    freeUsage("school-opening", 420);
    freeUsage("school", 20);
    expect(await b.accessSummary("learner", [])).toMatchObject({ opening_minutes: 0, free_calls_left: 1 });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    freeUsage("school", 30);
    expect(await b.accessSummary("learner", [])).toMatchObject({ opening_minutes: 0, free_calls_left: 0, limited: true });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT next_attempt_at FROM callback_requests").get()).toMatchObject({ next_attempt_at: "2026-06-16T14:00:00.000Z" });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it("counts lifetime trial seconds, including reserved seconds, but never paid or gift allocations", async () => {
    await b.save("policies", { enabled: true, trial_total_seconds: 420, opening_seconds: 240, free_calls_month: 10 }, "trial");
    freeUsage("school-opening", 239, 240, "2026-05-01T12:00:00Z");
    freeUsage("school", 180);
    freeUsage("school-offer-gift", 240);
    sql.prepare("INSERT INTO usage_allocations VALUES ('paid','learner','school','receipt',600,600,?)").run(now.toISOString());
    await selectSalesOffers(env);
    expect(await b.accessSummary("learner", [])).toMatchObject({ free_calls_left: 1 });
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    freeUsage("school", null, 1);
    expect(await b.accessSummary("learner", [])).toMatchObject({ free_calls_left: 0, opening_minutes: 0 });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it("retains opening retries for short calls and monthly free-call resets", async () => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 1 }, "trial");
    freeUsage("school-opening", 59);
    freeUsage("school", 300);
    await selectSalesOffers(env);
    expect(await b.accessSummary("learner", [])).toMatchObject({ opening_minutes: 4, free_calls_left: 0 });
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    freeUsage("school-opening", 60);
    sql.prepare("UPDATE usage_allocations SET created_at='2026-05-01T12:00:00Z' WHERE product='school'").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    freeUsage("school", 0);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    freeUsage("school", null, 300);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it("does not treat an unlimited policy or a caller with no usage as quota exhaustion", async () => {
    await selectSalesOffers(env);
    await b.save("policies", { enabled: false, opening_seconds: 0, free_calls_month: 0 }, "disabled");
    freeUsage("school-opening", 420);
    freeUsage("school", 300);
    freeUsage("school", 300);
    expect(await b.accessSummary("learner", [])).toMatchObject({ limited: false });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("retains the mode gate, buyer exclusions and dial-time recheck", async () => {
    freeUsage("school-opening", 420);
    freeUsage("school", 300);
    freeUsage("school", 300);
    env.SALES_OFFER_MODE = "off";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    env.SALES_OFFER_MODE = "on";
    await selectSalesOffers(env);
    await new SubscriptionStore(b.db).create("learner", "school-step", now.toISOString());
    vi.setSystemTime(new Date("2026-06-16T14:00:00Z"));
    await dispatchCallbacks(env);
    expect(sql.prepare("SELECT status FROM callback_requests").get()).toMatchObject({ status: "failed" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("high-interest sales offer audience", () => {
  beforeEach(() => {
    env.SALES_OFFER_AUDIENCE = "high_interest";
    sql.prepare("DELETE FROM console_records WHERE kind='ivr-events'").run();
  });
  it("selects historic teacher sessions without sales entry and queues tomorrow at 17:00 only once", async () => {
    await tutorCalls();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT next_attempt_at FROM callback_requests").get()).toMatchObject({ next_attempt_at: "2026-06-16T14:00:00.000Z" });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
    vi.setSystemTime(new Date(+now + 86400000));
    await selectSalesOffers(env, new Date());
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it("requires both configured call and minute thresholds and ignores non-teacher sessions", async () => {
    await tutorCalls("learner", 2, 200);
    await tutorCalls("learner", 5, 600, "translator");
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    env.SALES_OFFER_MIN_TUTOR_CALLS = "2";
    env.SALES_OFFER_MIN_TUTOR_MINUTES = "10";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    env.SALES_OFFER_MIN_TUTOR_MINUTES = "5";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it.each(["off", "allowlist"])("retains the %s gate for high-interest selection", async mode => {
    await tutorCalls();
    env.SALES_OFFER_MODE = mode as Env["SALES_OFFER_MODE"];
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("excludes hidden phones and empty activity and fails closed on malformed thresholds", async () => {
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    await tutorCalls();
    env.SALES_OFFER_MIN_TUTOR_CALLS = "invalid";
    await selectSalesOffers(env);
    env.SALES_OFFER_MIN_TUTOR_CALLS = "3";
    env.SALES_OFFER_MIN_TUTOR_MINUTES = "-1";
    await selectSalesOffers(env);
    env.SALES_OFFER_MIN_TUTOR_MINUTES = "0";
    sql.prepare("UPDATE customer_phones SET phone='private'").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("excludes usable receipts, but not reversed receipts, and checks purchases again before dial", async () => {
    await tutorCalls();
    sql.prepare(`INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at)
      VALUES ('r','learner','school-step','school','r',59,0,30,'2026-07-01T00:00:00Z',?)`).run(now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    sql.prepare("UPDATE sales_receipts SET payment_reversed_at=?").run(now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
    sql.prepare("INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at) VALUES ('paid','purchase','learner','school-step','{}',5900,0,'paid',?,?)").run(now.toISOString(), now.toISOString());
    vi.setSystemTime(new Date("2026-06-16T14:00:00Z"));
    await dispatchCallbacks(env);
    expect(sql.prepare("SELECT status,last_error FROM callback_requests").get()).toMatchObject({ status: "failed", last_error: "Sales offer customer already purchased" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("excludes family members of an active subscription", async () => {
    await tutorCalls();
    await b.save("customers", { name: "Owner", phone: "0502222222" }, "owner");
    const sub = await new SubscriptionStore(b.db).create("owner", "school-step", now.toISOString());
    sql.prepare("INSERT INTO subscription_members(subscription_id,customer_id,added_at) VALUES (?,?,?)").run(sub.id, "learner", now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("caps each scheduled run at 100 and advances past previously offered customers", async () => {
    for (let i = 0; i < 101; i++) {
      const id = "audience-" + String(i).padStart(3, "0");
      await b.save("customers", { name: "Test", phone: "050" + String(i).padStart(7, "0") }, id);
      await tutorCalls(id);
    }
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(100);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(101);
  });
});

describe("cron-configured test offers", () => {
  beforeEach(() => {
    env.SALES_OFFER_AUDIENCE = "high_interest";
    env.SALES_OFFER_MIN_TUTOR_CALLS = "1000000";
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    env.SALES_OFFER_TEST_AT = "2026-06-16T09:00:00+03:00";
  });
  it("queues the specified time without an audience match and deduplicates repeated crons and phone formats", async () => {
    env.SALES_OFFER_TEST_PHONES = "0501111111,+972501111111,0501111111";
    await selectSalesOffers(env);
    vi.setSystemTime(new Date(+now + 600000));
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT next_attempt_at,status,source FROM callback_requests").all()).toEqual([{
      next_attempt_at: "2026-06-16T06:00:00.000Z", status: "queued", source: "sales_offer",
    }]);
    expect(sql.prepare("SELECT id FROM console_records WHERE kind='sales-offers'").all()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["", "invalid", "2026-06-16T09:00:00", "2026-06-15T14:00:00Z", "2026-06-15T13:59:00Z", "2026-06-19T15:00:00+03:00"])("ignores empty, non-ISO, due, past or closed test times: %s", async at => {
    env.SALES_OFFER_TEST_AT = at;
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("does not queue while off, without test phones, or outside the allowlist", async () => {
    env.SALES_OFFER_MODE = "off";
    await selectSalesOffers(env);
    env.SALES_OFFER_MODE = "allowlist";
    env.SALES_OFFER_ALLOWLIST = "0502222222";
    await selectSalesOffers(env);
    env.SALES_OFFER_ALLOWLIST = "0501111111";
    env.SALES_OFFER_TEST_PHONES = "";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("queues each configured phone in on mode and isolates missing customers", async () => {
    await b.save("customers", { name: "Other", phone: "0502222222" }, "other");
    env.SALES_OFFER_MODE = "on";
    env.SALES_OFFER_TEST_PHONES = "invalid,0509999999,0501111111,0502222222";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(2);
  });
  it("keeps ordinary audience selection independent of an invalid test time", async () => {
    env.SALES_OFFER_AUDIENCE = "dropoffs";
    env.SALES_OFFER_TEST_AT = "invalid";
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT next_attempt_at FROM callback_requests").all()).toEqual([{ next_attempt_at: "2026-06-15T14:00:00.000Z" }]);
  });
});

describe("explicitly gated test offers", () => {
  beforeEach(() => { env.SALES_OFFER_TEST_PHONES = "+972501111111"; });
  it("can repeat for an existing subscriber at distinct times, with one gift per offer", async () => {
    await new SubscriptionStore(b.db).create("learner", "school-step", now.toISOString());
    const id = await queueTestSalesOffer(env, "0501111111", now);
    expect(await queueTestSalesOffer(env, "+972501111111", now)).toBe(id);
    await dispatchCallbacks(env);
    await enterSalesOffer(b, env, "test-call", "learner");
    expect(await b.loadContext("test-call")).toMatchObject({ offer_call: id });
    expect(await offerGift(b, env, id!, "learner", "gift")).toBe(240);
    expect(await offerGift(b, env, id!, "learner", "gift-again")).toBe(0);
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "test-call" }, "learner")).toMatchObject({ name: "isaacOffer" });
    await b.settleCall("gift", 240);
    const later = new Date(+now + 600000);
    const repeat = await queueTestSalesOffer(env, "0501111111", later);
    expect(repeat).not.toBe(id);
    vi.setSystemTime(later);
    await dispatchCallbacks(env);
    await enterSalesOffer(b, env, "repeat-call", "learner");
    expect(await b.loadContext("repeat-call")).toMatchObject({ offer_call: repeat });
    expect(await offerGift(b, env, repeat!, "learner", "second-gift")).toBe(240);
  });
  it("reserves a test gift instead of consuming subscriber minutes in TutorSession", async () => {
    await new SubscriptionStore(b.db).create("learner", "school-step", now.toISOString());
    const id = await queueTestSalesOffer(env, "0501111111", now);
    await dispatchCallbacks(env);
    await enterSalesOffer(b, env, "test-session", "learner");
    await new ProgressStore(b.db).createBot({
      id: "teacher", label: "Teacher", role: "teacher", description: "", audience: "general",
      channel_id: "teacher-channel", enabled: true, phone_enabled: true, web_enabled: true,
    }, controlsFromSettings(false));
    const reserve = vi.spyOn(BusinessStore.prototype, "reserveCall");
    const tutor = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "test-owner") as any;
    tutor.latency = vi.fn(async (event: string) => {
      if (event === "access_checked") { tutor.meteredAt = Date.now(); tutor.stop("test_complete"); }
    });
    await tutor.run(JSON.stringify({ type: "start", token: "teacher-channel", callId: "test-session", caller: "0501111111", format: "pcm16;rate=8000;ch=1" }), "teacher", false);
    expect(reserve).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT product,receipt_id,reserved_seconds FROM usage_allocations WHERE call_id='test-session'").get())
      .toMatchObject({ product: "school-offer-gift", receipt_id: id, reserved_seconds: 240 });
  });
  it("lets scheduled selection bypass buyers and old offers only for test phones", async () => {
    await answered();
    await new SubscriptionStore(b.db).create("learner", "school-step", now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
    sql.prepare("UPDATE console_records SET created_at=? WHERE id='event'").run(now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(2);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(2);
  });
  it.each(["off", "allowlist"])("never bypasses mode %s without phone authorization", async mode => {
    env.SALES_OFFER_MODE = mode as Env["SALES_OFFER_MODE"];
    await expect(queueTestSalesOffer(env, "0501111111", now)).rejects.toMatchObject({ status: 403 });
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("does not authorize other phones or missing customers and rejects invalid/past/closed times", async () => {
    await expect(queueTestSalesOffer(env, "0502222222", now)).rejects.toMatchObject({ status: 403 });
    for (const at of [new Date("invalid"), new Date(+now - 1), new Date("2026-06-15T23:00:00Z")]) {
      await expect(queueTestSalesOffer(env, "0501111111", at)).rejects.toMatchObject({ status: 422 });
    }
    env.SALES_OFFER_TEST_PHONES += ",0502222222";
    await expect(queueTestSalesOffer(env, "0502222222", now)).rejects.toMatchObject({ status: 404 });
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("rechecks removal from the test list at dial, menu and gift time", async () => {
    await new SubscriptionStore(b.db).create("learner", "school-step", now.toISOString());
    const id = await queueTestSalesOffer(env, "0501111111", now);
    env.SALES_OFFER_TEST_PHONES = "";
    await dispatchCallbacks(env);
    expect(fetch).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT status FROM callback_requests").get()).toMatchObject({ status: "failed" });
    await b.saveContext("test-call", { offer_call: id });
    const offer = await b.record("sales-offers", id!);
    await b.save("sales-offers", { ...offer, status: "answered", call_id: "test-call" }, id!);
    expect(await offerGift(b, env, id!, "learner", "gift")).toBe(0);
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "test-call" }, "learner")).toBeNull();
  });
  it("does not extend the subscriber override to a different phone", async () => {
    await b.save("customers", { name: "Other", phone: "0502222222" }, "other");
    await new SubscriptionStore(b.db).create("other", "school-step", now.toISOString());
    await b.save("ivr-events", { customer_id: "other", route: "sales" }, "other-event");
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT phone FROM callback_requests").all()).toEqual([{ phone: "0501111111" }]);
  });
});

describe("sales offers", () => {
  it.each(["typed", "legacy"])("excludes %s QA sources from selection and already queued callbacks", async storage => {
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).not.toBeNull();
    sql.exec("UPDATE callback_requests SET next_attempt_at='2026-06-15T13:00:00Z'");
    if (storage === "typed") sql.exec("UPDATE customers SET source='qa-test' WHERE id='learner'");
    else sql.exec("UPDATE console_records SET body=json_set(body,'$.source','qa-test') WHERE kind='customers' AND id='learner'");
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 0 });
    expect(fetch).not.toHaveBeenCalled();
    sql.exec("DELETE FROM callback_requests; DELETE FROM console_records WHERE kind='sales-offers'");
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    env.SALES_OFFER_ALLOWLIST = "0501111111";
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
    expect(await queueTestSalesOffer(env, "0501111111", new Date(+now + 60000))).toBeNull();
  });
  it("uses the exact twenty-shekel menu without moving renewal disclosure into the menu", () => {
    expect(SALES_OFFER_TEXT).toBe("רוצים לדעת אנגלית?! בלאק פריידיי בספיקול! הטבת חודש ראשון - מוגבלת למאה רוכשים בלבד! מצטרפים עכשיו למנוי החודשי סטארטר, ומשלמים רק עשרים שקלים. כן, עשרים שקלים ואתם על הדרך לדבר אנגלית שוטף! מעוניינים?! הקישו כעת 1.");
  });
  it("bundles the offer recording in the same telephone WAV format as the other prompts", () => {
    const audio = readFileSync(new FileURL("../../public/brand/phone/" + SALES_OFFER_RECORDING, import.meta.url));
    expect(audio.toString("ascii", 0, 4)).toBe("RIFF");
    expect(audio.toString("ascii", 8, 12)).toBe("WAVE");
    expect(audio.readUInt16LE(20)).toBe(1);
    expect(audio.readUInt16LE(22)).toBe(1);
    expect(audio.readUInt32LE(24)).toBe(8000);
    expect(audio.readUInt16LE(34)).toBe(16);
  });
  it("plays the available recorded offer with a content-versioned Technoline cache name", async () => {
    await answered();
    env.PUBLIC_BASE_URL = "https://example.test/";
    const assets = vi.fn(async () => new Response(null, { headers: { "Content-Type": "audio/wav" } }));
    env.ASSETS = { fetch: assets } as unknown as Fetcher;
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call" }, "learner")).toMatchObject({
      name: "isaacOffer", enabledKeys: "1,9", files: [{
        fileLink: "https://example.test/brand/phone/" + SALES_OFFER_RECORDING,
        fileName: SALES_OFFER_RECORDING.replace(/\.wav$/, ""),
      }, { text: CONTACT_OPTOUT_PROMPT }],
    });
    expect(assets.mock.calls).toHaveLength(1);
    const request = (assets.mock.calls[0] as unknown as [Request])[0];
    expect(request.method).toBe("HEAD");
    expect(request.url).toBe("https://example.test/brand/phone/" + SALES_OFFER_RECORDING);
    await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "0" }, "learner");
    expect(assets).toHaveBeenCalledTimes(1);
  });
  it.each(["no-url", "no-binding", "missing-file", "html-fallback", "fetch-error", "invalid-url"])("retains offer TTS when the recording is unavailable: %s", async reason => {
    await answered();
    env.PUBLIC_BASE_URL = reason === "no-url" ? "" : reason === "invalid-url" ? "not a URL" : "https://example.test";
    const assets = vi.fn(async () => {
      if (reason === "fetch-error") throw new Error("Unavailable");
      return new Response(null, {
        status: reason === "missing-file" ? 404 : 200,
        headers: { "Content-Type": reason === "html-fallback" ? "text/html" : "audio/wav" },
      });
    });
    if (reason !== "no-binding") env.ASSETS = { fetch: assets } as unknown as Fetcher;
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call" }, "learner"))
      .toMatchObject({ name: "isaacOffer", files: [{ text: SALES_OFFER_TEXT }, { text: CONTACT_OPTOUT_PROMPT }] });
  });
  it("fails closed and normalizes the allowlist", async () => {
    env.SALES_OFFER_MODE = "off";
    expect(salesOfferAllowed(env, "0501111111")).toBe(false);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    env.SALES_OFFER_MODE = "allowlist";
    env.SALES_OFFER_ALLOWLIST = " +972501111111,0502222222 ";
    expect(salesOfferAllowed(env, "0501111111")).toBe(true);
    expect(salesOfferAllowed(env, "0503333333")).toBe(false);
    expect(salesOfferAllowed({ ...env, SALES_OFFER_MODE: "on" }, "private")).toBe(false);
  });
  it("rejects the reserved source on public callback submissions", async () => {
    await expect(submitCallback(new Request("https://example.test", { method: "POST", body: JSON.stringify({
      name: "Learner", phone: "0501111111", for_whom: "self", timing: "now", consent: true, source: "sales_offer",
    }) }), env)).rejects.toMatchObject({ status: 422 });
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("queues once for the next local day at 17:00, expiring on that call day", async () => {
    await selectSalesOffers(env);
    vi.setSystemTime(new Date(+now + 600000));
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
    expect(sql.prepare("SELECT source,status,next_attempt_at FROM callback_requests").get()).toMatchObject({ source: "sales_offer", status: "queued", next_attempt_at: "2026-06-15T14:00:00.000Z" });
    expect(await b.record("sales-offers", offerId)).toMatchObject({ expires_at: "2026-06-15T20:59:59.000Z" });
    expect(offerSchedule(new Date("2026-06-18T12:00:00Z")).at).toBe("2026-06-20T17:00:00.000Z");
  });
  it("does not deduplicate a website callback against an automated offer, but still deduplicates website requests", async () => {
    await selectSalesOffers(env);
    env.SALES_OFFER_MODE = "off";
    const submit = () => submitCallback(new Request("https://example.test", { method: "POST", body: JSON.stringify({
      name: "Learner", phone: "0501111111", for_whom: "self", timing: "scheduled", consent: true, source: "landing",
    }) }), env);
    const first = await submit();
    expect(first.status).toBe(201);
    const result = await first.json() as { id: string };
    expect(result.id).not.toBe(offerId);
    expect(await (await submit()).json()).toMatchObject({ id: result.id, duplicate: true });
    expect(sql.prepare("SELECT source FROM callback_requests ORDER BY source").all()).toEqual([{ source: "landing" }, { source: "sales_offer" }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("has no candidates for empty history or hidden phones", async () => {
    sql.prepare("DELETE FROM console_records WHERE kind='ivr-events'").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("excludes buyers and rechecks them before dialing", async () => {
    await selectSalesOffers(env);
    await b.db.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('receipt','learner','school-step','school','ref',59,0,30,?,?)").bind("2026-07-15T00:00:00Z", now.toISOString()).run();
    expect(await customerBought(b, "learner")).toBe(true);
    await dispatchCallbacks(env);
    expect(sql.prepare("SELECT status,last_error FROM callback_requests").get()).toMatchObject({ status: "failed", last_error: "Sales offer customer already purchased" });
    expect(fetch).not.toHaveBeenCalled();
    sql.prepare("DELETE FROM callback_requests").run();
    sql.prepare("DELETE FROM console_records WHERE kind='sales-offers'").run();
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("rechecks the gate before dialing", async () => {
    await selectSalesOffers(env);
    env.SALES_OFFER_MODE = "off";
    await dispatchCallbacks(env);
    expect(sql.prepare("SELECT status,last_error FROM callback_requests").get()).toMatchObject({ status: "failed", last_error: "Sales offer gate disabled for phone" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("excludes active subscribers and paid orders even without remaining minutes", async () => {
    await new SubscriptionStore(b.db).create("learner", "school-step", "2026-06-01T00:00:00Z");
    expect(await customerBought(b, "learner")).toBe(true);
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    sql.prepare("UPDATE subscriptions SET status='cancelled'").run();
    sql.prepare("UPDATE sales_receipts SET expires_at='2020-01-01T00:00:00Z'").run();
    sql.prepare("INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at) VALUES ('paid','purchase','learner','school-step','{}',5900,0,'paid',?,?)").run(now.toISOString(), now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
  });
  it("does not queue or dispatch an offer after a recorded contact suppression", async () => {
    sql.prepare("INSERT INTO contact_suppressions(kind,subject,requested_at,actor) VALUES ('customer','learner',?,'staff')").run(now.toISOString());
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(0);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
  it("binds an answered offer to its call, with a single accounted gift", async () => {
    await answered();
    expect(await b.loadContext("call")).toMatchObject({ offer_call: offerId });
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "answered", call_id: "call" });
    expect(await offerGift(b, env, offerId, "learner", "segment")).toBe(240);
    expect(await offerGift(b, env, offerId, "learner", "another")).toBe(0);
    expect(sql.prepare("SELECT product,reserved_seconds FROM usage_allocations").get()).toMatchObject({ product: "school-offer-gift", reserved_seconds: 240 });
  });
  it("does not claim stale outbound calls", async () => {
    await selectSalesOffers(env);
    sql.prepare("UPDATE callback_requests SET status='dialed',updated_at=?").run("2026-06-15T10:59:00Z");
    await enterSalesOffer(b, env, "call", "learner");
    expect(await b.loadContext("call")).toEqual({});
  });
  it("keeps a legacy test payment marked when the offer reconnects on another call", async () => {
    await answered();
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    const offer = await b.record("sales-offers", offerId);
    await b.save("sales-offers", { ...offer, test: true }, offerId);
    const order = sql.prepare(`INSERT INTO payment_orders
      (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at)
      VALUES (?,?,'learner','school-offer-week','{}',2000,0,'paid',?,?)`);
    order.run("legacy-test", "call", now.toISOString(), now.toISOString());
    order.run("other-call-order", "another-call", now.toISOString(), now.toISOString());
    await enterSalesOffer(b, env, "new-call", "learner");
    expect(await b.record("sales-offers", offerId)).toMatchObject({ call_id: "new-call" });
    expect(sql.prepare("SELECT id,json_extract(snapshot,'$.test_payment') AS test FROM payment_orders ORDER BY id").all())
      .toEqual([{ id: "legacy-test", test: 1 }, { id: "other-call-order", test: null }]);
  });
  it("leaves a dedicated monthly order alone when a legacy test offer reconnects", async () => {
    await answered();
    env.SALES_OFFER_TEST_PHONES = "0501111111";
    const offer = await b.record("sales-offers", offerId);
    await b.save("sales-offers", { ...offer, test: true }, offerId);
    sql.prepare(`INSERT INTO payment_orders
      (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at)
      VALUES ('dedicated','call','learner','school-offer-week','{"promotion_month":true}',2000,0,'selected',?,?)`)
      .run(now.toISOString(), now.toISOString());
    await enterSalesOffer(b, env, "new-call", "learner");
    expect(await b.loadContext("new-call")).toMatchObject({ offer_call: offerId });
    expect(sql.prepare("SELECT state,json_extract(snapshot,'$.test_payment') AS test FROM payment_orders").get())
      .toEqual({ state: "selected", test: null });
  });
  it.each([30, 45, 119])("attributes voluntary return calls %s minutes after single-attempt campaign submission", async minutes => {
    await selectSalesOffers(env);
    await dispatchCallbacks(env);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
    expect(body).toMatchObject({ dialRetries: 0, betweenRetries: 15 });
    vi.setSystemTime(new Date(+now + minutes * 60000));
    await enterSalesOffer(b, env, "retry-call", "learner");
    expect(await b.loadContext("retry-call")).toMatchObject({ offer_call: offerId });
    expect(await b.record("sales-offers", offerId)).toMatchObject({ call_id: "retry-call", status: "answered" });
  });
  it.each([120, 121])("does not attribute a call outside the retry window after %s minutes", async minutes => {
    await selectSalesOffers(env);
    await dispatchCallbacks(env);
    vi.setSystemTime(new Date(+now + minutes * 60000));
    await enterSalesOffer(b, env, "stale-call", "learner");
    expect(await b.loadContext("stale-call")).toEqual({});
  });
  it.each(["0", "ERROR", "2"])("hangs up on unsupported offer key or timeout %s", async choice => {
    await answered();
    const response = await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: choice }, "learner");
    expect(response).toEqual({ type: "hangup" });
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "declined" });
  });
  it("honors key 9 on a bound marketing offer even when the offer is disabled or expires", async () => {
    await answered();
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call" }, "learner"))
      .toMatchObject({ name: "isaacOffer", enabledKeys: "1,9" });
    env.SALES_OFFER_MODE = "off";
    vi.setSystemTime(new Date(+now + 7 * 86400000));
    const request = { PBXcallId: "call", PBXphone: "+972501111111", isaacOffer: "9" };
    for (let i = 0; i < 2; i++) {
      expect(await salesOfferResponse(b, env, "/", request, "learner")).toEqual([
        { type: "simpleMessage", files: [{ text: CONTACT_OPTOUT_CONFIRMATION }] },
        { type: "hangup" },
      ]);
    }
    expect(sql.prepare("SELECT kind,subject,actor FROM contact_suppressions ORDER BY kind").all()).toEqual([
      { kind: "customer", subject: "learner", actor: "ivr-opt-out" },
      { kind: "phone", subject: "0501111111", actor: "ivr-opt-out" },
    ]);
  });
  it("does not interpret a different caller or a hangup as the marketing opt-out choice", async () => {
    await answered();
    await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "9", PBXcallStatus: "HANGUP" }, "learner");
    await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "9", PBXphone: "0502222222" }, "learner");
    expect(sql.prepare("SELECT * FROM contact_suppressions").all()).toHaveLength(0);
  });
  it("shows the month offer only in its bound call and handles unavailable package", async () => {
    await answered();
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "other" }, "learner")).toBeNull();
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call" }, "learner")).toMatchObject({ name: "isaacOffer", enabledKeys: "1,9" });
    const create = vi.spyOn(PaymentStore.prototype, "create");
    sql.prepare("DELETE FROM console_records WHERE kind='packages' AND id='school-offer-week'").run();
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner")).toMatchObject({ name: "isaacOfferUnavailable" });
    expect(create).toHaveBeenCalledWith("call", "learner", "school-offer-week", false, env);
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "accepted" });
  });
  it.each([
    [new ExistingMonthlyEnrollmentError(), "כבר קיים מנוי פעיל בחשבון. לסיום הקישו 0."],
    [new ExistingMonthlyEnrollmentError("pending"), "בקשת רכישה קודמת עדיין ממתינה לבדיקת התשלום. אין לשלם שוב לפני אימות. לסיום הקישו 0."],
    [new Error("unavailable"), "החבילה אינה זמינה לרכישה. לסיום הקישו 0."],
  ])("explains offer creation failure %s without issuing a payment", async (error, text) => {
    await answered();
    vi.spyOn(PaymentStore.prototype, "create").mockRejectedValueOnce(error);
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner"))
      .toMatchObject({ name: "isaacOfferUnavailable", enabledKeys: "0", files: [{ text }] });
    expect(await new PaymentStore(b).orderForCall("call")).toBeNull();
  });
  it("plays an unavailable-offer recording before the exit instructions", async () => {
    await answered();
    vi.spyOn(PaymentStore.prototype, "create").mockRejectedValueOnce(new Error("unavailable"));
    const response = await salesOfferResponse(b, { ...env, PUBLIC_BASE_URL: "https://example.test" }, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner");
    expect(response).toMatchObject({
      name: "isaacOfferUnavailable", enabledKeys: "0",
      files: [{ fileLink: expect.stringMatching(/\/brand\/phone\/call-fault-[a-f0-9]{12}\.wav$/), fileName: expect.stringMatching(/^call-fault-[a-f0-9]{12}$/) }, { text: "לסיום הקישו 0." }],
    });
    expect(await new PaymentStore(b).orderForCall("call")).toBeNull();
  });
  it("accepts the synthetic phone format and explicit allowlist entry", () => {
    expect(normalizePhone("0559999901")).toBe("0559999901");
    expect(salesOfferAllowed({ ...env, SALES_OFFER_MODE: "allowlist", SALES_OFFER_ALLOWLIST: "0527180504,0559999901" }, "0559999901")).toBe(true);
  });
  it("continues an available offer into existing terms then credit card flow", async () => {
    await answered();
    env = { ...env, NEDARIM_PHONE_ENABLED: "true", NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test", NEDARIM_WEBHOOK_SECRET: "test", NEDARIM_PHONE_TERMINAL: "test" };
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner")).toMatchObject({ name: "isaacPayConfirm" });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1", isaacPayConfirm: "1" }, "learner")).toMatchObject({ type: "creditCard", sum: 20 });
  });
  it.each(["ok", "short-year", "update-refused", "unchanged-amount", "unchanged-date", "network", "existing-charge"])("verifies 59 renewal before the exactly-once 20 charge: %s", async outcome => {
    await answered();
    Object.assign(env, { NEDARIM_PHONE_ENABLED: "true", NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test", NEDARIM_WEBHOOK_SECRET: "test", NEDARIM_PHONE_TERMINAL: "test" });
    await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner");
    const card = await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacPayConfirm: "1" }, "learner");
    expect(card).toMatchObject({ type: "creditCard", sum: 20, paymentsMode: "kevaMonthly" });
    const detail = { KevaId: "54321", KevaGroupe: card!.category, KevaPhone: "0501111111", KevaAmount: "20",
      KevaCurrency: "1", KevaStatus: "1", KevaFrequency: "1", CreatedDate: "15/06/2026",
      KevaNextDate: "15/06/2026", KevaSuccess: "0",
      HistoryData: outcome === "existing-charge" ? [{ ID: "1", Amount: "20", Date: "15/06/2026", TransactionId: "987654" }] : [] };
    const forms: URLSearchParams[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const form = new URLSearchParams(String(init.body));
      forms.push(form);
      if (form.get("Action") === "GetKevaId") return Response.json(detail);
      if (form.get("Action") === "GetKevaJson") return Response.json([]);
      if (form.get("Action") === "UpdateKevaNew") {
        if (outcome === "network") throw new Error("Unavailable");
        if (outcome === "update-refused") return Response.json({ Result: "Error" });
        expect(Object.fromEntries(form)).toMatchObject({ Amount: "59.00", NextDate: "15/07/2026" });
        if (outcome !== "unchanged-amount") detail.KevaAmount = "59";
        if (outcome !== "unchanged-date") detail.KevaNextDate = outcome === "short-year" ? "15/07/26" : "15/07/2026";
        return Response.json({ Result: "OK" });
      }
      if (form.get("Action") === "TashlumBodedNew") {
        expect(detail).toMatchObject({ KevaAmount: "59", KevaNextDate: outcome === "short-year" ? "15/07/26" : "15/07/2026" });
        expect(Object.fromEntries(form)).toMatchObject({ Amount: "20", KevaId: "54321", JoinToKevaId: "Join" });
        return Response.json({ Status: "OK", TransactionId: "987654", Amount: "20", KevaId: "54321", Currency: "1" });
      }
      throw new Error("Unexpected operation");
    }));
    const store = new PaymentStore(b);
    const confirm = () => paymentResponse(store, env, "/", { PBXcallId: "call", isaacPayStatus: "OK", CONFIRM_isaacPayStatus: "54321" }, "learner", ["school-offer-week"]);
    await confirm();
    await confirm();
    expect(forms.filter(f => f.get("Action") === "TashlumBodedNew")).toHaveLength(["ok", "short-year"].includes(outcome) ? 1 : 0);
    const success = ["ok", "short-year", "existing-charge"].includes(outcome);
    expect(await store.orderForCall("call")).toMatchObject({ state: success ? "paid" : "awaiting_settlement", amount_agorot: 2000 });
    if (success) {
      expect(sql.prepare("SELECT monthly_agorot FROM standing_orders").get()).toMatchObject({ monthly_agorot: 5900 });
      expect(sql.prepare("SELECT amount_ils FROM sales_receipts").all()).toEqual([{ amount_ils: 20 }]);
    } else {
      expect(sql.prepare("SELECT COUNT(*) AS n FROM sales_receipts").get()).toMatchObject({ n: 0 });
      expect(sql.prepare("SELECT state FROM phone_keva_first_charges").get()).toMatchObject({ state: "unknown" });
    }
  });
  it.each(["0", "ERROR"])("returns direct payment terms %s to the recorded offer and can accept again", async key => {
    await answered();
    Object.assign(env, { PUBLIC_BASE_URL: "https://example.test", ASSETS: { fetch: async () => new Response(null, { headers: { "Content-Type": "audio/wav" } }) },
      NEDARIM_PHONE_ENABLED: "true", NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test", NEDARIM_WEBHOOK_SECRET: "test", NEDARIM_PHONE_TERMINAL: "test" });
    await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner");
    const store = new PaymentStore(b);
    const order = await store.orderForCall("call");
    expect(await paymentResponse(store, env, "/", { PBXcallId: "call", isaacPayConfirm: key }, "learner", ["school-offer-week"]))
      .toMatchObject({ name: "isaacOffer", enabledKeys: "1,9", files: [{ fileLink: "https://example.test/brand/phone/" + SALES_OFFER_RECORDING }, { text: CONTACT_OPTOUT_PROMPT }], removeParams: ["isaacPayConfirm", "isaacOffer"] });
    expect(await store.orderForCall("call")).toMatchObject({ state: "cancelled" });
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "offered" });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner")).toMatchObject({ name: "isaacPayConfirm" });
    expect(await store.orderForCall("call")).toMatchObject({ id: order!.id, state: "selected" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM payment_orders").get()).toMatchObject({ n: 1 });
    expect(sql.prepare("SELECT COUNT(DISTINCT customer_id) AS n FROM payment_orders WHERE state='paid' AND package_id='school-offer-week'").get()).toMatchObject({ n: 0 });
  });
  it("returns from terms to the one-key offer without entering credit card details", async () => {
    await answered();
    Object.assign(env, { NEDARIM_PHONE_ENABLED: "true", NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test", NEDARIM_WEBHOOK_SECRET: "test", NEDARIM_PHONE_TERMINAL: "test" });
    const terms = await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner");
    expect(terms).toMatchObject({ name: "isaacPayConfirm", enabledKeys: "0,1" });
    expect(terms?.files[0].text).toBe("החודש הראשון רק 20 שקלים. לאחר מכן המנוי מתחדש אוטומטית במחיר 59 שקלים לחודש באשראי. אפשר לבטל בשלוחה 3 בתוך שלושים הימים הראשונים כדי שלא להתחייב לחודש נוסף. לאישור והמשך לתשלום הקישו 1. לחזרה הקישו 0.");
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1", isaacPayConfirm: "0" }, "learner"))
      .toMatchObject({ name: "isaacOffer", enabledKeys: "1,9", removeParams: ["isaacPayConfirm", "isaacOffer"] });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner"))
      .toMatchObject({ name: "isaacPayConfirm" });
  });
  function paidBuyers(count: number) {
    for (let i = 0; i < count; i++) {
      sql.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at)
        VALUES (?,?,?,'school-offer-week','{}',2000,0,'paid',?,?)`)
        .run("paid-" + i, "paid-call-" + i, "buyer-" + i, now.toISOString(), now.toISOString());
    }
  }
  it("stops selection and dispatch after one hundred paid customers", async () => {
    paidBuyers(100);
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toBeNull();
    await b.save("sales-offers", { customer_id: "learner", phone: "0501111111", status: "queued", expires_at: "2026-06-16T00:00:00Z" }, offerId);
    sql.prepare("INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,consent_at,source,status,attempts,created_at,updated_at,next_attempt_at) VALUES (?,'0501111111','','self','offer','scheduled','','sales_offer','queued',0,?,?,?)")
      .run(offerId, now.toISOString(), now.toISOString(), now.toISOString());
    expect(await dispatchCallbacks(env)).toMatchObject({ sent: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("allows purchase with 99 paid customers and blocks new purchases after the hundredth payment", async () => {
    await answered();
    paidBuyers(99);
    Object.assign(env, { NEDARIM_PHONE_ENABLED: "true", NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "test", NEDARIM_WEBHOOK_SECRET: "test", NEDARIM_PHONE_TERMINAL: "test" });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1" }, "learner")).toMatchObject({ name: "isaacPayConfirm" });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "call", isaacOffer: "1", isaacPayConfirm: "1" }, "learner")).toMatchObject({ type: "creditCard" });
    sql.prepare("UPDATE payment_orders SET state='paid' WHERE call_id='call'").run();
    await b.save("customers", { name: "Other", phone: "0502222222" }, "other");
    await b.save("sales-offers", { customer_id: "other", phone: "0502222222", call_id: "other-call", status: "answered", expires_at: "2026-06-16T00:00:00Z" }, "other-offer");
    await b.saveContext("other-call", { offer_call: "other-offer" });
    expect(await salesOfferResponse(b, env, "/", { PBXcallId: "other-call", isaacOffer: "1" }, "other")).toEqual({ type: "hangup" });
    expect(await new PaymentStore(b).orderForCall("other-call")).toBeNull();
  });
  it("does not count 100 unpaid acceptances or duplicate payments by the same customer", async () => {
    for (let i = 0; i < 100; i++) await b.save("sales-offers", { customer_id: "unpaid-" + i, status: "accepted" }, "unpaid-" + i);
    paidBuyers(100);
    sql.prepare("UPDATE payment_orders SET customer_id='same-buyer'").run();
    await selectSalesOffers(env);
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "queued" });
  });
  it("can skip practice for a recognized offer call without changing ordinary inbound calls", async () => {
    await answered();
    Object.assign(env, { SALES_OFFER_SKIP_PRACTICE: "1", TLIVR_CALLBACK_SECRET: "cb", TLIVR_PROJECT_ENABLED: "true", TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_PHONE: "0765673575" });
    const request = new Request("https://example.test/v1/technoline/ivr/main?key=cb&PBXnum=0765673575&PBXextensionPath=/&PBXphone=0501111111&PBXcallId=call");
    expect(await handleCallback(request, env, settings(env), "main"))
      .toMatchObject({ name: "isaacOffer", enabledKeys: "1,9" });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM usage_allocations").get()!.n).toBe(0);
    const ordinary = new Request("https://example.test/v1/technoline/ivr/main?key=cb&PBXnum=0765673575&PBXextensionPath=/&PBXphone=0502222222&PBXcallId=ordinary");
    expect(await handleCallback(ordinary, env, settings(env), "main"))
      .not.toMatchObject({ name: "isaacOffer" });
  });

  it("marks offer practice from the main menu as the primary school entry", async () => {
    await answered();
    Object.assign(env, { SALES_OFFER_SKIP_PRACTICE: "0", TLIVR_CALLBACK_SECRET: "cb", TLIVR_PROJECT_ENABLED: "true", TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_PHONE: "0765673575" });
    await new ProgressStore(b.db).createBot({
      id: "teacher", label: "Teacher", role: "teacher", description: "", audience: "general",
      channel_id: "teacher-channel", enabled: true, phone_enabled: true, web_enabled: true,
    }, controlsFromSettings(false));
    const request = new Request("https://example.test/v1/technoline/ivr/main?key=cb&PBXnum=0765673575&PBXextensionPath=/&PBXphone=0501111111&PBXcallId=call");
    expect(await handleCallback(request, env, settings(env), "main")).toMatchObject({ type: "goTo", goTo: "/7" });
    expect(await b.loadContext("call")).toMatchObject({ offer_call: offerId, quick_entry: "school", primary_teacher_entry: true });
  });
});


describe("engaged learner campaign audience", () => {
  it("requires real recent telephone teacher practice, not IVR visits, and deduplicates call segments", async () => {
    env.SALES_OFFER_AUDIENCE="engaged";
    await tutorCalls("learner",3,160,"translator");
    await tutorCalls("learner",2,160,"teacher");
    sql.prepare("UPDATE sessions SET ended_at=?,learner_turns=3 WHERE student_id='learner'").run("2026-06-14T12:00:00Z");
    sql.exec("UPDATE sessions SET learner_turns=1 WHERE call_id LIKE '%teacher-%'");
    await selectSalesOffers(env);
    expect(await b.record("sales-offers",offerId)).toBeNull();
    sql.exec("UPDATE sessions SET learner_turns=3 WHERE call_id LIKE '%teacher-%'");
    // A second actual telephone call, not two segments of one call, is required.
    sql.exec("UPDATE sessions SET call_id='same~two' WHERE call_id='learner-teacher-1'; UPDATE call_customers SET call_id='same~two' WHERE call_id='learner-teacher-1'; UPDATE sessions SET call_id='same~one' WHERE call_id='learner-teacher-0'; UPDATE call_customers SET call_id='same~one' WHERE call_id='learner-teacher-0'");
    await selectSalesOffers(env);
    expect(await b.record("sales-offers",offerId)).toBeNull();
    sql.exec("UPDATE sessions SET call_id='different' WHERE call_id='same~two'; UPDATE call_customers SET call_id='different' WHERE call_id='same~two'");
    await selectSalesOffers(env);
    expect(await b.record("sales-offers",offerId)).toMatchObject({status:"queued"});
    expect(fetch).not.toHaveBeenCalled();
  });
});


describe("dedicated phone marketing opt-out callback", () => {
  function callback(phone: string, extra = {}, route = "opt-out", secret = "cb", path = "/90") {
    const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: secret === "bad" ? "cb" : secret,
      TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/" };
    const params = new URLSearchParams({ key: secret, PBXcallId: "opt-out-call", PBXnum: "0765673575",
      PBXextensionPath: path, PBXphone: phone, ...extra });
    return handleCallback(new Request("https://example.test/v1/technoline/ivr/" + route + "?" + params), pbxEnv, settings(pbxEnv), route);
  }
  it("normalizes caller identity and cancels future outreach without modifying unrelated numbers", async () => {
    await selectSalesOffers(env);
    expect(sql.prepare("SELECT status FROM callback_requests").all()).toEqual([{status:"queued"}]);
    const result = await callback("+972501111111");
    expect(result).toEqual([{ type: "simpleMessage", files: [{ text: CONTACT_OPTOUT_CONFIRMATION }] }, { type: "hangup" }]);
    expect(sql.prepare("SELECT status,last_error FROM callback_requests").all()).toEqual([{status:"failed",last_error:CONTACT_SUPPRESSED}]);
    expect(await b.record("sales-offers", offerId)).toMatchObject({ status: "suppressed" });
    expect(await callback("0501111111")).toEqual(result);
    expect(sql.prepare("SELECT count(*) n FROM contact_suppressions").get()).toEqual({n:2});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("suppresses a phone without any registered account and does not create an account", async () => {
    await callback("+972502222222");
    expect(sql.prepare("SELECT kind,subject FROM contact_suppressions").all()).toEqual([{kind:"phone",subject:"0502222222"}]);
    expect(sql.prepare("SELECT COUNT(*) n FROM customers").get()).toEqual({n:1});
  });
  it("rejects unauthorized callbacks and ignores hangup, hidden callers and ordinary main menu key 9", async () => {
    await expect(callback("0502222222", {}, "opt-out", "bad")).rejects.toMatchObject({ status: 401 });
    expect(await callback("0502222222", { PBXcallStatus: "HANGUP" })).toEqual({ type: "hangup" });
    expect(await callback("private")).toMatchObject({type:"simpleMenu",name:"hiddenCallerEnd"});
    expect(await callback("0502222222", { isaacMain: "9" }, "main", "cb", "/")).toMatchObject({goTo:"/2"});
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:0});
  });
  it("supports inbound personal-area key 5 after new menu, preserves old opt-out alias without advertising it", async () => {
    const phone = "+972501111111";
    await selectSalesOffers(env);
    for (const key of ["2", "9"]) {
      expect(await callback(phone, { isaacMain: key }, "main", "cb", "/")).toMatchObject({goTo:"/2"});
      expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:0});
    }
    const menu = await callback(phone, {}, "options", "cb", "/2");
    expect(menu).toMatchObject({name:"isaacOptions",type:"simpleMenu",enabledKeys:"0,1,2,3,4,5",files:[{text:PERSONAL_OPTIONS_PROMPT}]});
    expect(await callback(phone, {isaacOptions:"4"}, "options", "cb", "/2")).toMatchObject({goTo:"/4"});
    expect(await callback(phone, {isaacOptions:"9"}, "options", "cb", "/4")).toMatchObject({type:"simpleMenu"});
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:0});
    const result = await callback(phone, {isaacOptions:"5"}, "options", "cb", "/2");
    expect(result).toEqual([{type:"simpleMessage",files:[menuRecording("ivr-marketing-optout-confirmed", "https://example.test")]},{type:"hangup"}]);
    expect(sql.prepare("SELECT count(*) n FROM contact_suppressions").get()).toEqual({n:2});
    expect(sql.prepare("SELECT status FROM callback_requests").all()).toEqual([{status:"failed"}]);
    expect(await callback(phone, {isaacOptions:"9"}, "options", "cb", "/2")).toEqual(result);
    expect(sql.prepare("SELECT json_extract(body,'$.route') route, json_extract(body,'$.input.isaacOptions') digit FROM console_records WHERE kind='ivr-events' AND json_extract(body,'$.action')='contact-opt-out' ORDER BY digit").all()).toEqual([
      {route:"options",digit:"5"},{route:"options",digit:"9"},
    ]);
  });
  it("never interprets stale public key 5 for a different caller as suppression",async()=>{
    await callback("0501111111",{},"options","cb","/2");
    const stale=await callback("0502222222",{isaacOptions:"5"},"options","cb","/2");
    expect(stale).toMatchObject({name:"isaacOptions",enabledKeys:"0,1,2,3,4,5"});
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:0});
  });
  it("requires provider authentication and a visible live caller for personal-area opt-out", async () => {
    const extra = {isaacOptions:"9"};
    await expect(callback("0502222222", extra, "options", "bad", "/2")).rejects.toMatchObject({status:401});
    expect(await callback("0502222222", {...extra,PBXcallStatus:"HANGUP"}, "options", "cb", "/2")).toEqual({type:"hangup"});
    expect(await callback("private", extra, "options", "cb", "/2")).toMatchObject({name:"hiddenCallerEnd"});
    expect(sql.prepare("SELECT COUNT(*) n FROM contact_suppressions").get()).toEqual({n:0});
    expect(await callback("+972502222222", extra, "options", "cb", "/2")).toMatchObject([{type:"simpleMessage"},{type:"hangup"}]);
    expect(sql.prepare("SELECT kind,subject FROM contact_suppressions").all()).toEqual([{kind:"phone",subject:"0502222222"}]);
  });
  it("never announces success when the suppression cannot be persisted", async () => {
    sql.exec("DROP TABLE contact_suppressions");
    const result = await callback("0502222222");
    expect(JSON.stringify(result)).not.toContain(CONTACT_OPTOUT_CONFIRMATION);
    const optionsResult = await callback("0502222222", {isaacOptions:"9"}, "options", "cb", "/2");
    expect(JSON.stringify(optionsResult)).not.toContain(CONTACT_OPTOUT_CONFIRMATION);
  });
});
