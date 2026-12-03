import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Env } from "../src/env";
import { abandonedPaymentReport } from "../src/payment-abandoned-report";
import { releaseAbandonedPaymentOrders } from "../src/payment-abandoned-release";
import { RELEASE_KIND, RELEASED_STATE } from "../src/payment-release-evidence";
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
const id = "a".repeat(32), other = "b".repeat(32);
const old = "2026-12-01T09:00:00.000Z", hangup = "2026-12-01T09:01:00.000Z", now = "2026-12-03T11:00:00.000Z";
function fixture(options: {source?: string; updated?: string; hangup?: boolean; test?: boolean} = {}) {
  db.sql.prepare("INSERT INTO customers(id,source,created_at,updated_at) VALUES ('c',?,?,?)").run(options.source ?? "organic", old, old);
  db.sql.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,channel)
    VALUES (?,'old-call','c','school-step',?,5900,0.18,'issued',?,?,'phone')`).run(id, JSON.stringify({billing:"monthly",test_payment:options.test ?? false}), old, options.updated ?? old);
  db.sql.prepare("INSERT INTO phone_keva_enrollments(order_id,phone) VALUES (?,'0500000001')").run(id);
  if (options.hangup !== false) db.sql.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES ('ivr-events','hangup',?,?,?)")
    .run(JSON.stringify({ call_id:"old-call",customer_id:"c",finished:true,output:{type:"hangup"} }),hangup,hangup);
}
const state = () => db.sql.prepare("SELECT state FROM payment_orders WHERE id=?").get(id)?.state;
const reportBody = async () => ({ report_run_id: (await abandonedPaymentReport(env))!.run_id, order_ids:[id], confirm_release:true });
beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date(now));
  db = new SqlD1(); env = { DB:db, NEDARIM_MOSAD_ID:"7019554", NEDARIM_API_KEY:"test", ADMIN_BEARER_SECRET:"owner-secret" } as unknown as Env;
  vi.stubGlobal("fetch",vi.fn(async (_url:string,init:RequestInit) => {
    expect(["GetHistoryJson","GetErrorLogsJson","GetKevaJson"]).toContain(new URLSearchParams(String(init.body)).get("Action"));
    return Response.json([]);
  }));
});
afterEach(()=> {vi.unstubAllGlobals();vi.useRealTimers();db.sql.close();});
describe("owner-reviewed abandoned order release",()=>{
  it("releases only the exact proven lock and retains immutable order/audit for late reconciliation without provider mutation",async()=>{
    fixture();
    db.sql.prepare("INSERT INTO payment_issues(id,order_id,kind,message,created_at) VALUES ('pending',?,'pbx_abandoned','pending',?)").run(id,hangup);
    const approval=await reportBody(), before=db.sql.prepare("SELECT * FROM payment_orders WHERE id=?").get(id)!;
    expect(await releaseAbandonedPaymentOrders(env,approval)).toMatchObject({results:[{order_id:id,result:"released"}],charge_initiated:false,release_is_not_payment_confirmation:true});
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
    expect(db.sql.prepare("SELECT * FROM payment_orders WHERE id=?").get(id)).toEqual({...before,state:RELEASED_STATE,updated_at:now.replace("Z","+00:00")});
    expect(db.sql.prepare("SELECT status FROM payment_issues WHERE id='pending'").get()?.status).toBe("resolved");
    expect(db.sql.prepare("SELECT json_extract(body,'$.report_run_id') run FROM console_records WHERE kind=? AND id=?").get(RELEASE_KIND,id)?.run).toBe(approval.report_run_id);
    expect(db.sql.prepare("SELECT action FROM console_audit WHERE entity_id=? ORDER BY action").all(id).map(r=>r.action)).toEqual(["payment:abandoned_released","payment:pbx_no_result"]);
    for (const table of ["standing_orders","sales_receipts","subscriptions","phone_keva_first_charges"]) expect(db.sql.prepare("SELECT COUNT(*) n FROM "+table).get()?.n).toBe(0);
    expect((await releaseAbandonedPaymentOrders(env,approval)).results[0].result).toBe("released");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind=?").get(RELEASE_KIND)?.n).toBe(1);
  });
  it("rejects a report missing exact version, incomplete proof, or older than five minutes",async()=>{
    fixture();const approval=await reportBody();
    const saved=db.sql.prepare("SELECT body FROM console_records WHERE id=?").get(approval.report_run_id)!;
    const alter=(report:unknown)=>db.sql.prepare("UPDATE console_records SET body=? WHERE id=?").run(JSON.stringify(report),approval.report_run_id);
    const report=JSON.parse(String(saved.body));delete report.orders[0].state_updated_at;alter(report);
    expect((await releaseAbandonedPaymentOrders(env,approval)).results[0].result).toBe("not_eligible");
    const incomplete=JSON.parse(String(saved.body));incomplete.source_proof.keva.state="ambiguous";alter(incomplete);
    await expect(releaseAbandonedPaymentOrders(env,approval)).rejects.toThrow();
    alter(JSON.parse(String(saved.body)));vi.setSystemTime(new Date(Date.parse(now)+301000));
    await expect(releaseAbandonedPaymentOrders(env,approval)).rejects.toThrow();
    expect(state()).toBe("issued");
  });
  it.each([
    ["QA",()=>fixture({source:"qa-test"})],
    ["test purchase",()=>fixture({test:true})],
    ["recent",()=>fixture({updated:"2026-12-02T12:00:00.000Z"})],
    ["no hangup",()=>fixture({hangup:false})],
    ["cached Keva",()=>{fixture();db.sql.prepare("UPDATE phone_keva_enrollments SET keva_id='123' WHERE order_id=?").run(id)}],
    ["PBX result",()=>{fixture();db.sql.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES ('ivr-events','result',?,?,?)").run(JSON.stringify({call_id:"old-call",input:{isaacPayStatus:"ERROR"}}),hangup,hangup)}],
    ["newer order",()=>{fixture();db.sql.prepare(`INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,channel)
      VALUES (?,'new-call','c','school-step','{"billing":"monthly"}',5900,0.18,'failed',?,?,'web')`).run(other,hangup,hangup)}],
    ["unresolved issue",()=>{fixture();db.sql.prepare("INSERT INTO payment_issues(id,order_id,kind,message,created_at) VALUES ('unexpected',?,'settlement_review','review',?)").run(id,hangup)}],
  ])("never releases %s despite an absent-complete provider report",async(_name,setup)=>{
    setup(); const approval=await reportBody();
    expect((await releaseAbandonedPaymentOrders(env,approval)).results[0].result).toBe("not_eligible");
    expect(state()).toBe("issued");
  });
  it("CAS rejects a changed version after fetching the report",async()=>{
    fixture(); const approval=await reportBody(); db.sql.prepare("UPDATE payment_orders SET updated_at=? WHERE id=?").run(hangup,id);
    expect((await releaseAbandonedPaymentOrders(env,approval)).results[0].result).toBe("not_eligible");
  });
  it("requires owner authentication and explicit approval",async()=>{
    fixture();const approval=await reportBody();
    const request=(token?:string,confirm=true)=>new Request("https://example.test/v1/admin/payments/abandoned-release",{
      method:"POST",headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},
      body:JSON.stringify({...approval,confirm_release:confirm}),
    });
    expect((await worker.fetch(request(),env,{} as ExecutionContext)).status).toBe(401);
    expect((await worker.fetch(request("owner-secret",false),env,{} as ExecutionContext)).status).toBe(422);
    expect((await worker.fetch(request("owner-secret"),env,{} as ExecutionContext)).status).toBe(200);
    expect(state()).toBe(RELEASED_STATE);
  });
});
