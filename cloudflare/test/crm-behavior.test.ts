import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";

let sql: DatabaseSync, env: Env;
const at = "2026-06-15T10:00:00.000Z", later = "2026-06-15T11:00:00.000Z";
beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  const dir = new FileURL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) sql.exec(readFileSync(new FileURL(file, dir), "utf8"));
  env = {
    ADMIN_BEARER_SECRET: "test-crm-behavior",
    DB: {
      prepare: (q: string) => ({ bind: (...args: string[]) => () => ({ results: sql.prepare(q).all(...args) }) }),
      batch: async (statements: (() => unknown)[]) => statements.map(run => run()),
    },
  } as unknown as Env;
});
afterEach(() => sql.close());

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
