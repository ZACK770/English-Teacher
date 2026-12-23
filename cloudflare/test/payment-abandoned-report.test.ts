import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Env, sha256Hex } from "../src/env";
import { abandonedPaymentReport, latestAbandonedPaymentReport, maybeRunAbandonedPaymentReport, abandonedPaymentReportResponse } from "../src/payment-abandoned-report";
import worker from "../src/index";

class SqlD1 {
  sql = new DatabaseSync(":memory:");
  constructor() { for (const n of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(n => n.endsWith(".sql")).sort()) this.sql.exec(readFileSync(new FileURL("../migrations/" + n, import.meta.url), "utf8")); }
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
    try { const results = []; for (const statement of statements) results.push(await statement.all()); this.sql.exec("COMMIT"); return results; }
    catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }
}
let db: SqlD1, env: Env;
const a="a".repeat(32), b="b".repeat(32), c="c".repeat(32), d="d".repeat(32);
const old="2026-12-02T09:00:00.000Z", now="2026-12-03T11:00:00.000Z";
function order(id: string, opts: { state?: string; billing?: string; channel?: string; updated?: string } = {}) {
  db.sql.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,channel)
    VALUES (?,?,?,'school-step',?,5900,0.18,?,?,?,?)`).run(id, "call-"+id, "customer-"+id, JSON.stringify({ billing: opts.billing ?? "monthly" }), opts.state ?? "issued", old, opts.updated ?? old, opts.channel ?? "phone");
}
type Form = Record<string,string>;
const calls: Form[] = [];
function mockProvider(respond: (form: Form) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://matara.pro/nedarimplus/Reports/Manage3.aspx");
    expect(init.method).toBe("POST");
    const form = Object.fromEntries(new URLSearchParams(String(init.body)));
    expect(form.MosadId).toBe("7019554"); expect(form.ApiPassword).toBe("mock-api-key");
    expect(["GetHistoryJson","GetErrorLogsJson","GetKevaJson"]).toContain(form.Action);
    calls.push(form);
    return respond(form);
  }));
}
beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date(now));
  db = new SqlD1();
  env = { DB: db, NEDARIM_MOSAD_ID: "7019554", NEDARIM_API_KEY: "mock-api-key", ADMIN_BEARER_SECRET: "owner-secret" } as unknown as Env;
  calls.length=0;
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); db.sql.close(); });
describe("abandoned payment report", () => {
  it("records only exact categories and complete page proof, with no payment mutation or sensitive data persistence", async () => {
    for (const id of [a,b,c,d]) order(id);
    order("recent",{updated:"2026-12-03T10:59:00Z"});
    order("regular",{billing:"one_time"});
    order("web",{channel:"web"});
    order("paid",{state:"paid"});
    order("invalid-category");
    const before = db.sql.prepare("SELECT * FROM payment_orders ORDER BY id").all();
    mockProvider(form => {
      expect(form.LastId ?? "0").toBe("0");
      const raw = { Name:"private name", CardNumber:"TEST_CARD_SECRET", CVV:"TEST_CVV_SECRET", Phone:"TEST_PHONE", Error:"provider text" };
      if (form.Action==="GetHistoryJson") return Response.json([{...raw, TransactionId:"2",Groupe:"dibura-"+a}, {TransactionId:"3",Groupe:"dibura-"+d+"other"}]);
      if (form.Action==="GetErrorLogsJson") return Response.json([{...raw,ID:"5",Groupe:"dibura-"+b}]);
      return Response.json([{...raw,KevaId:"7",Groupe:"dibura-"+c}]);
    });
    const report=(await abandonedPaymentReport(env))!;
    expect(report.orders).toEqual([
      {order_id:a,state_at_start:"issued",state_updated_at:old,state_unchanged:true,result:"found",matches:{history:1,errors:0,keva:0}},
      {order_id:b,state_at_start:"issued",state_updated_at:old,state_unchanged:true,result:"found",matches:{history:0,errors:1,keva:0}},
      {order_id:c,state_at_start:"issued",state_updated_at:old,state_unchanged:true,result:"found",matches:{history:0,errors:0,keva:1}},
      {order_id:d,state_at_start:"issued",state_updated_at:old,state_unchanged:true,result:"absent-complete",matches:{history:0,errors:0,keva:0}},
      {order_id:"invalid-category",state_at_start:"issued",state_updated_at:old,state_unchanged:true,result:"ambiguous",matches:{history:0,errors:0,keva:0}},
    ]);
    expect(report.source_proof).toEqual({
      history:{state:"complete",reason:"short_final_page",pages:1,rows:2,last_id:3,validated_pages:[{rows:2,last_id:3}]},
      errors:{state:"complete",reason:"short_final_page",pages:1,rows:1,last_id:5,validated_pages:[{rows:1,last_id:5}]},
      keva:{state:"complete",reason:"short_final_page",pages:1,rows:1,last_id:7,validated_pages:[{rows:1,last_id:7}]},
    });
    expect(calls).toHaveLength(3);
    expect(db.sql.prepare("SELECT * FROM payment_orders ORDER BY id").all()).toEqual(before);
    for (const table of ["standing_orders","sales_receipts","subscriptions","phone_keva_first_charges","payment_sync"]) {
      expect(db.sql.prepare("SELECT COUNT(*) n FROM "+table).get()!.n).toBe(0);
    }
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_audit WHERE action='payment:abandoned_report'").get()!.n).toBe(1);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind='payment-abandoned-report-lock'").get()!.n).toBe(0);
    expect(await latestAbandonedPaymentReport(env)).toEqual(report);
    const serialized = JSON.stringify(db.sql.prepare("SELECT body FROM console_records WHERE kind='payment-abandoned-report'").all());
    for (const secret of ["TEST_CARD_SECRET","TEST_CVV_SECRET","TEST_PHONE","private name","provider text","mock-api-key"]) expect(serialized).not.toContain(secret);
  });

  it("requires a short final page even after a full ordered page and never mistakes a prefix for an exact match", async () => {
    order(a); order(b);
    mockProvider(form => {
      if (form.Action !== "GetHistoryJson") return Response.json([]);
      const cursor=Number(form.LastId);
      if (cursor===0) return Response.json(Array.from({length:2000},(_,i)=>({TransactionId:String(i+1),Groupe:"other"})));
      expect(cursor).toBe(2000);
      return Response.json([{TransactionId:"2001",Groupe:"dibura-"+a}]);
    });
    const report=(await abandonedPaymentReport(env))!;
    expect(report.source_proof.history).toMatchObject({state:"complete",pages:2,rows:2001,last_id:2001,validated_pages:[{rows:2000,last_id:2000},{rows:1,last_id:2001}]});
    expect(report.orders.map(o=>o.result)).toEqual(["found","absent-complete"]);
  });

  it("distinguishes bounded incomplete pagination from presence: never asserts absence without EOF", async () => {
    order(a); order(b);
    mockProvider(form => {
      if (form.Action !== "GetHistoryJson") return Response.json([]);
      const cursor=Number(form.LastId);
      return Response.json(Array.from({length:2000},(_,i)=>({TransactionId:String(cursor+i+1),Groupe:cursor===0&&i===0?"dibura-"+a:"other"})));
    });
    const report=(await abandonedPaymentReport(env))!;
    expect(report.source_proof.history).toMatchObject({state:"ambiguous",reason:"page_limit",pages:5,rows:10000,last_id:10000});
    expect(report.orders.map(o=>o.result)).toEqual(["found","ambiguous"]);
  });

  it.each([
    ["missing group", [{TransactionId:"1"}], "invalid_row"],
    ["unsafe id", [{TransactionId:"9999999999999999999999",Groupe:"other"}], "invalid_cursor"],
    ["nonadvancing cursor", [{TransactionId:"2",Groupe:"other"},{TransactionId:"1",Groupe:"other"}], "invalid_cursor"],
  ])("marks malformed provider pages ambiguous: %s", async (_name, data, reason) => {
    order(a);
    mockProvider(form=>Response.json(form.Action==="GetHistoryJson"?data:[]));
    const report=(await abandonedPaymentReport(env))!;
    expect(report.source_proof.history).toMatchObject({state:"ambiguous",reason});
    expect(report.orders[0].result).toBe("ambiguous");
  });

  it("marks a failed report error, does not expose the provider error, and retains every lock", async () => {
    order(a);
    mockProvider(form=>form.Action==="GetErrorLogsJson"?new Response("provider secret failure", {status:503}):Response.json([]));
    const report=(await abandonedPaymentReport(env))!;
    expect(report.orders[0].result).toBe("error");
    expect(report.source_proof.errors).toMatchObject({state:"error",reason:"provider_error"});
    expect(JSON.stringify(report)).not.toContain("provider secret failure");
    expect(db.sql.prepare("SELECT state FROM payment_orders WHERE id=?").get(a)?.state).toBe("issued");
  });

  it("keeps an order that changed while scanning ambiguous", async () => {
    order(a);
    mockProvider(form=>{
      if(form.Action==="GetHistoryJson") db.sql.prepare("UPDATE payment_orders SET state='paid' WHERE id=?").run(a);
      return Response.json([]);
    });
    const report=(await abandonedPaymentReport(env))!;
    expect(report.orders[0]).toMatchObject({result:"ambiguous",state_unchanged:false});
  });

  it("runs scheduled reports no more than daily while candidates exist and no provider call when none exist", async () => {
    mockProvider(()=>Response.json([]));
    await maybeRunAbandonedPaymentReport(env);
    expect(calls).toHaveLength(0);
    expect(await latestAbandonedPaymentReport(env)).toBeNull();
    order(a);
    await maybeRunAbandonedPaymentReport(env);
    await maybeRunAbandonedPaymentReport(env);
    expect(calls).toHaveLength(3);
    vi.setSystemTime(new Date("2026-12-04T11:01:00Z"));
    await maybeRunAbandonedPaymentReport(env);
    expect(calls).toHaveLength(6);
  });

  it("serializes concurrent runs and serves only saved sanitized data on GET", async () => {
    order(a);
    const lockKind="payment-abandoned-report-lock";
    db.sql.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES (?,'current','{}',?,?)").run(lockKind,now,now);
    mockProvider(()=>Response.json([]));
    expect(await abandonedPaymentReport(env)).toBeNull();
    expect(calls).toHaveLength(0);
    db.sql.prepare("UPDATE console_records SET updated_at=? WHERE kind=?").run(old,lockKind);
    const response=await abandonedPaymentReportResponse(new Request("https://example.test",{method:"POST"}),env);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(3);
    const latest=await abandonedPaymentReportResponse(new Request("https://example.test"),env);
    expect(latest.headers.get("Cache-Control")).toBe("no-store");
    const first=await response.json();
    expect(await latest.json()).toEqual(first);
    expect(await (await abandonedPaymentReportResponse(new Request("https://example.test",{method:"POST"}),env)).json()).toEqual(first);
    expect(calls).toHaveLength(3);
  });

  it("requires the existing owner authentication on the admin route", async () => {
    mockProvider(()=>Response.json([]));
    const path="https://speakcall.app/v1/admin/payments/abandoned-report";
    expect((await worker.fetch(new Request(path),env)).status).toBe(401);
    db.sql.prepare("INSERT INTO admin_users(id,username,display_name,role,created_at) VALUES ('staff','staff','Staff','staff',?)").run(old);
    const token="f".repeat(64);
    db.sql.prepare("INSERT INTO admin_sessions(token_hash,user_id,created_at,expires_at) VALUES (?,'staff',?,'2027-01-01T00:00:00Z')").run(await sha256Hex(token),old);
    expect((await worker.fetch(new Request(path,{headers:{Cookie:"admin_session="+token}}),env)).status).toBe(403);
    expect((await worker.fetch(new Request(path,{method:"POST",headers:{Cookie:"admin_session="+token,Origin:"https://speakcall.app"}}),env)).status).toBe(403);
    expect((await worker.fetch(new Request(path,{headers:{Authorization:"Bearer owner-secret"}}),env)).status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe("failed telephone order audit", () => {
  function failure(id: string) {
    order(id, {state:"failed"});
    db.sql.prepare("INSERT INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,'pbx_failure','private failure',?)").run(id,id,old);
  }
  it("backfills disputed failures once, separately from release evidence", async () => {
    order(a);
    mockProvider(form => Response.json(form.Action==="GetErrorLogsJson" ? [{ID:1,Groupe:"dibura-"+b,Error:"private failure"}] : []));
    const legacy = (await abandonedPaymentReport(env))!;
    db.sql.prepare("UPDATE console_records SET body=json_remove(body,'$.failed_pbx') WHERE id=?").run(legacy.run_id);
    failure(b); order(c,{state:"failed"}); failure(d);
    db.sql.prepare("UPDATE payment_issues SET status='resolved' WHERE order_id=?").run(d);
    vi.setSystemTime(Date.parse(now)+600000);
    await maybeRunAbandonedPaymentReport(env);
    const report = (await latestAbandonedPaymentReport(env))!;
    expect(report.orders.map(o=>o.order_id)).toEqual([a]);
    expect(report.failed_pbx?.reviews).toEqual([expect.objectContaining({order_id:b,state_at_start:"failed",result:"found",matches:{history:0,errors:1,keva:0}})]);
    expect(JSON.stringify(report)).not.toContain("private failure");
    expect(db.sql.prepare("SELECT state FROM payment_orders WHERE id=?").get(b)).toMatchObject({state:"failed"});
    await maybeRunAbandonedPaymentReport(env);
    expect(calls.length).toBe(6);
  });
  it("requires complete provider evidence even with no abandoned orders", async () => {
    failure(b);
    mockProvider(form => form.Action==="GetKevaJson" ? new Response("",{status:503}) : Response.json([]));
    await maybeRunAbandonedPaymentReport(env);
    const report = (await latestAbandonedPaymentReport(env))!;
    expect(report.orders).toEqual([]);
    expect(report.failed_pbx?.reviews[0].result).toBe("error");
    expect(calls.length).toBe(3);
  });
});
