import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { crmBehavior } from "../src/crm-behavior";
import type { Env } from "../src/env";

type UnifiedReport = Extract<Awaited<ReturnType<typeof crmBehavior>>, { heatmap: number[][] }>;

let sql: DatabaseSync, env: Env;
const at = "2026-06-15T10:00:00.000Z", later = "2026-06-15T11:00:00.000Z";
beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  const dir = new FileURL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) sql.exec(readFileSync(new FileURL(file, dir), "utf8"));
  env = {
    ADMIN_BEARER_SECRET: "test-crm-behavior",
    DB: {
      prepare: (q: string) => {
        const statement = (args: string[]) => ({
          bind: (...values: string[]) => statement(values),
          all: async () => ({ results: sql.prepare(q).all(...args) }),
          first: async () => sql.prepare(q).get(...args) ?? null,
        });
        return statement([]);
      },
      batch: async (statements: { all: () => Promise<unknown> }[]) => Promise.all(statements.map(s => s.all())),
    },
  } as unknown as Env;
});
afterEach(() => { sql.close(); vi.restoreAllMocks(); });

function get(query = "", authorized = true) {
  return worker.fetch(new Request("https://speakool.net/v1/admin/crm/analytics?report=behavior&start=2026-06-14&end=2026-06-15" + query,
    { headers: authorized ? { Authorization: "Bearer test-crm-behavior" } : {} }), env);
}

function customer(id: string, source = "landing") {
  sql.prepare("INSERT INTO customers(id,name,source,created_at,updated_at) VALUES (?,?,?,?,?)").run(id, id, source, at, at);
}
function lesson(id: string, owner: string, channel?: string, time = at) {
  sql.prepare("INSERT INTO sessions(student_id,call_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,observations_json) VALUES (?,?,?,?,120,1,1,'[]')")
    .run(owner, id, time, time);
  if (channel) sql.prepare("INSERT INTO call_customers VALUES (?,?,'teacher',?,?)").run(id, owner, channel, time);
}
function payment(id: string, owner: string, call: string, channel: string, transaction: string | null) {
  sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES (?,?,'p','school',?,50,0,30,?,?)")
    .run(id, owner, id, later, later);
  sql.prepare("INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,transaction_id,receipt_id,created_at,updated_at,channel) VALUES (?,?,?,'p','{\"product\":\"school\"}',5000,0,'paid',?,?,?,?,?)")
    .run(id, call, owner, transaction, id, later, later, channel);
}

it("aggregates the bounded range by observed event channel and counts only verified payments", async () => {
  customer("learner"); customer("qa", "qa-test"); customer("other", "other-source");
  lesson("phone-call", "learner", "phone"); lesson("web-call", "learner", "web"); lesson("legacy-call", "other");
  lesson("qa-call", "qa", "phone"); lesson("old-call", "learner", "phone", "2026-06-13T10:00:00.000Z");
  payment("verified", "learner", "phone-call", "phone", "txn");
  payment("unverified", "other", "unverified-call", "web", null);
  payment("qa-payment", "qa", "qa-call", "phone", "qa-txn");
  sql.prepare("INSERT INTO console_records VALUES ('ad-entries','ad',?,?,?)")
    .run(JSON.stringify({ call_id: "phone-call", customer_id: "learner", campaign: "radio" }), at, at);
  const all = await (await get()).json();
  expect(all).toMatchObject({ totals: { calls: 3, learners: 2, revenue: 50 },
    funnel: { lesson: 2, checkout: 2, payment: 1 },
    channels: [{ channel: "phone", calls: 1 }, { channel: "web", calls: 1 }, { channel: "unknown", calls: 1 }],
    days: [{ date: "2026-06-14", calls: 0 }, { date: "2026-06-15", calls: 3 }] });
  expect(await (await get("&channel=phone&source=landing&campaign=radio")).json()).toMatchObject({
    totals: { calls: 1, revenue: 50 }, funnel: { lesson: 1, checkout: 1, payment: 1 }, customers: [{ id: "learner" }],
  });
  expect(await (await get("&channel=web&campaign=radio")).json()).toMatchObject({ totals: { calls: 0, revenue: 0 }, customers: [] });
});

it("requires admin and rejects invalid and oversized filter values", async () => {
  expect((await get("", false)).status).toBe(401);
  expect((await get("&channel=sms")).status).toBe(422);
  expect((await get("&campaign=" + "x".repeat(201))).status).toBe(422);
  expect((await worker.fetch(new Request("https://speakool.net/v1/admin/crm/analytics?report=behavior&start=2026-01-01&end=2026-06-15",
    { headers: { Authorization: "Bearer test-crm-behavior" } }), env)).status).toBe(422);
});

it("compares equal periods and summarizes measured phone activity without counting QA or hangups", async () => {
  customer("learner"); customer("qa", "qa-test");
  lesson("a", "learner", "phone"); lesson("prior", "learner", "phone", "2026-06-13T10:00:00.000Z");
  const event = sql.prepare("INSERT INTO console_records VALUES (?,?,?,?,?)");
  const ivr = (id: string, call: string, route: string, time: string, extra = {}) =>
    event.run("ivr-events", id, JSON.stringify({ call_id: call, customer_id: "learner", route, ...extra }), time, time);
  ivr("a-main", "a", "main", at, { input: { isaacMain: "3" }, extension: "/" });
  ivr("a-sales", "a", "sales", later, { extension: "/3", input: { isaacPayConfirm: "1", isaacPayStatus: "OK" } });
  ivr("a-end", "a", "sales", later, { finished: true });
  ivr("b-main", "b", "main", later, { input: { isaacBotChoice: "2", isaacOtherMenu: "#", FILEID_isaacMessage: "1" } });
  ivr("b-offer", "b", "main", later, { output: { name: "isaacOffer" } });
  ivr("qa", "q", "sales", later, { customer_id: "qa" });
  event.run("ad-entries", "ad", JSON.stringify({ call_id: "a", customer_id: "learner", campaign: "radio", new_caller: false }), at, at);
  const report = await (await get("&detail=unified")).json() as UnifiedReport;
  expect(report.previous).toMatchObject({ start: "2026-06-12", end: "2026-06-13", totals: { calls: 1 }, phone: { calls: 1 } });
  expect(report.heatmap[1][13]).toBe(1);
  expect(report.ivr).toMatchObject({ calls: 2, packages: 1, repeatCallers: 1, repeatAdCallers: 1,
    choices: [
      { label: "main:isaacBotChoice:2", count: 1 }, { label: "main:isaacMain:3", count: 1 },
      { label: "main:isaacOtherMenu:#", count: 1 }, { label: "sales:isaacPayConfirm:1", count: 1 },
    ] });
  expect(report.ivr.paths).toContainEqual({ label: "main → sales", count: 1 });
  expect(report.ivr.paths).toContainEqual({ label: "main → sales-offer", count: 1 });
  expect(report.ivr.menus).toContainEqual({ label: "sales-offer", count: 1 });
  expect(report.ivr.extensions).toContainEqual({ label: "", count: 1 });
  const web = await (await get("&detail=unified&channel=web")).json() as UnifiedReport;
  expect(web.ivr).toMatchObject({ calls: 0, repeatCallbacks: null });
});

it("counts repeated inbound callback requests without treating system callbacks as requests", async () => {
  const callback = sql.prepare(`INSERT INTO callback_requests
    (id,phone,name,for_whom,goal,timing,source,consent_at,created_at,updated_at)
    VALUES (?,?,'','self','','now',?,?,?,?)`);
  for (const [id, phone, source] of [
    ["a","0500000001","landing"], ["b","0500000001","campaign"],
    ["c","0500000002","landing"], ["d","0500000002","sales_offer"],
    ["e","0500000002","lesson_summary"], ["f","0500000002","lesson_followup"],
  ]) callback.run(id, phone, source, at, at, at);
  expect(await (await get("&detail=unified")).json()).toMatchObject({ ivr: { repeatCallbacks: 1 } });
});

it("retains routed phone traffic and later payments under the recorded campaign", async () => {
  customer("learner"); lesson("root~01234567", "learner", "phone");
  const prior = "2026-06-13T10:00:00.000Z";
  sql.prepare("INSERT INTO console_records VALUES ('ad-entries','ad',?,?,?)")
    .run(JSON.stringify({ call_id: "root", customer_id: "learner", campaign: "radio" }), prior, prior);
  payment("verified", "learner", "root", "phone", "txn");
  expect(await (await get("&campaign=radio")).json()).toMatchObject({
    totals: { calls: 1, checkouts: 1, revenue: 50 }, funnel: { lesson: 1, checkout: 1, payment: 1 },
  });
});

it("does not count marked test offer checkouts or payments, but includes a real ILS 20 sale", async () => {
  for (const id of ["legacy", "marked", "real"]) {
    customer(id); lesson(id, id, "phone"); payment(id, id, id, "phone", "txn-" + id);
  }
  sql.exec("UPDATE sales_receipts SET amount_ils=20; UPDATE payment_orders SET package_id='school-offer-week'");
  sql.exec("UPDATE payment_orders SET snapshot=json_set(snapshot,'$.test_payment',json('true')) WHERE id='marked'");
  const offer = sql.prepare("INSERT INTO console_records VALUES ('sales-offers',?,?,?,?)");
  offer.run("legacy-test", JSON.stringify({ customer_id: "legacy", call_id: "legacy", test: true }), at, at);
  offer.run("unrelated-test", JSON.stringify({ customer_id: "real", call_id: "another-call", test: true }), at, at);
  const body = await (await get("&detail=unified")).json();
  expect(body).toMatchObject({ totals: { checkouts: 1, buyers: 1, revenue: 20 },
    funnel: { lesson: 3, checkout: 1, payment: 1 },
    channels: [{ channel: "phone", checkouts: 1, buyers: 1, revenue: 20 }, { channel: "web" }, { channel: "unknown" }] });
});

it("excludes unissued selections, handoffs and imported standing orders from checkout counts", async () => {
  const order = sql.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,channel)
    VALUES (?,?,?,'p','{"product":"school"}',5000,0,?,?,?,?)`);
  for (const [id, state, channel] of [["selected", "selected", "phone"], ["cancelled", "cancelled", "phone"], ["handoff", "handoff", "phone"],
    ["import", "paid", "nedarim"], ["issued", "issued", "phone"], ["failed", "failed", "web"]]) {
    customer(id); lesson(id, id, "phone");
    order.run(id, id, id, state, later, later, channel);
  }
  expect(await (await get()).json()).toMatchObject({ totals: { checkouts: 2 }, funnel: { lesson: 6, checkout: 2 } });
});

it("uses observed enrollment channels and only completed return windows in weekly cohorts", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-07-15T10:00:00.000Z"));
  const june14 = "2026-06-14T10:00:00.000Z";
  const practice = (id: string, date: string, seconds = 120) => {
    const stamp = date + "T10:00:00.000Z";
    sql.prepare("INSERT INTO practice_days VALUES (?,?,?,1,?,?)").run(id, date, seconds, stamp, stamp);
  };
  for (const id of ["phone", "web", "returning", "just-browsing", "qa"]) customer(id, id === "qa" ? "qa-test" : "landing");
  lesson("phone-start", "phone", "phone", june14);
  lesson("web-return", "phone", "web", "2026-06-16T10:00:00.000Z");
  lesson("web-start", "web", "web");
  for (const [id, date] of [["phone", "2026-06-14"], ["phone", "2026-06-16"], ["web", "2026-06-15"],
    ["returning", "2026-06-01"], ["returning", "2026-06-15"], ["qa", "2026-06-15"]]) practice(id, date);
  practice("just-browsing", "2026-06-15", 30);
  expect(await (await get()).json()).toMatchObject({ cohorts: [
    { week: "2026-06-08", size: 1, eligible7: 1, returned7: 1, eligible30: 1, returned30: 1 },
    { week: "2026-06-15", size: 1, eligible7: 1, returned7: 0, eligible30: 0, returned30: 0 },
  ] });
  expect(await (await get("&channel=phone")).json()).toMatchObject({ cohorts: [{ size: 1, returned7: 1, returned30: 1 }] });
});

it("combines only identified web activity and observed phone and payment events in the customer journey", async () => {
  customer("learner");
  lesson("web-lesson", "learner", "web", later);
  payment("verified", "learner", "phone-order", "phone", "txn");
  sql.prepare("INSERT INTO console_records VALUES ('ivr-events','menu',?,?,?)")
    .run(JSON.stringify({ customer_id: "learner", call_id: "phone-order", route: "sales", at }), at, at);
  const insertAnalytics = sql.prepare(`INSERT INTO analytics_events(id,event,ts,origin,visitor_id,session_id,path,referrer,first_touch,last_touch,customer_id,meta)
    VALUES (?,?,'2026-06-15T09:00:00.000Z','server','visitor','session','/','',?,'{}',?,'{}')`);
  insertAnalytics.run("signup", "sign_up", '{"utm_campaign":"search"}', "learner");
  insertAnalytics.run("anonymous", "page_view", '{"utm_campaign":"guest"}', null);
  const r = await worker.fetch(new Request("https://speakool.net/v1/admin/crm/people/learner", {
    headers: { Authorization: "Bearer test-crm-behavior" },
  }), env);
  expect(r.status).toBe(200);
  const { journey } = await r.json() as { journey: { at: string; id: string }[] };
  expect(journey[0]).toMatchObject({ label: "הרשמה באתר", channel: "web", campaign: "search" });
  expect(journey).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "ivr-events", channel: "phone" }),
    expect.objectContaining({ kind: "session-start", channel: "web" }),
    expect.objectContaining({ kind: "order", channel: "phone" }),
    expect.objectContaining({ kind: "receipt", channel: "phone", label: "תשלום התקבל" }),
  ]));
  expect(journey.map(s => s.at)).toEqual(journey.map(s => s.at).sort());
  expect(journey.some(s => s.id.includes("anonymous"))).toBe(false);
});

it("uses Israel's midnight for cohort date ranges, including channel-filtered enrollment", async () => {
  const start = "2026-06-13T22:00:00.000Z";
  customer("learner"); lesson("night", "learner", "phone", start);
  sql.prepare("INSERT INTO practice_days VALUES ('learner','2026-06-14',120,1,?,?)").run(start, start);
  expect(await (await get("&channel=phone")).json()).toMatchObject({
    totals: { calls: 0 }, cohorts: [{ week: "2026-06-08", size: 1 }],
  });
});

it("does not show offers from a previous identity and classifies lesson callbacks as phone", async () => {
  customer("learner");
  const insertOffer = sql.prepare("INSERT INTO console_records VALUES ('sales-offers',?,?,?,?)");
  for (const [id, created] of [["previous", "2026-06-13T10:00:00.000Z"], ["current", later]]) {
    insertOffer.run(id, JSON.stringify({ customer_id: "learner", answered_at: later }), created, later);
  }
  sql.prepare("UPDATE customers SET primary_phone='0501234567' WHERE id='learner'").run();
  const callback = sql.prepare(`INSERT INTO callback_requests(id,phone,name,for_whom,goal,timing,source,consent_at,created_at,updated_at)
    VALUES (?,'0501234567','','self','','now',?,?,?,?)`);
  for (const source of ["lesson_followup", "lesson_summary"]) callback.run(source, source, at, at, at);
  const response = await worker.fetch(new Request("https://speakool.net/v1/admin/crm/people/learner", {
    headers: { Authorization: "Bearer test-crm-behavior" },
  }), env);
  const { journey } = await response.json() as { journey: { kind: string; id: string }[] };
  expect(journey.filter(s => s.kind === "sales-offers-answer")).toMatchObject([{ id: "sales-offers-answer:current", channel: "phone" }]);
  expect(journey.filter(s => s.kind === "callback")).toMatchObject([{ channel: "phone" }, { channel: "phone" }]);
});
