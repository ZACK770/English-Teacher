import { expect, it, vi } from "vitest";
import { TrialPlanInvite, claimTrialInvite, priorTrialConversations, successfulTrialChoice, unsolicitedTrialPitch } from "../src/trial-plan-invite";
import { DatabaseSync } from "node:sqlite";
import { COACH_VERSION, type CoachDecision } from "../src/lesson-coach";

const decision=(outcome:CoachDecision["outcome"], prompt_available=true):CoachDecision=>({
  version:COACH_VERSION,mode:"active",turn:1,outcome,action:"none",prompt_available,unsuccessful_attempts:0,
});
it("never pitches on an unknown, confused, incomplete or interrupted answer",async()=>{
  const claim=vi.fn().mockResolvedValue(true);
  const invite=new TrialPlanInvite(true,claim,()=>true);
  for(const outcome of ["unknown","help","ack_only","partial_repeat","service_request"] as const)
    expect(await invite.take(decision(outcome))).toBeUndefined();
  expect(await invite.take(decision("independent_word",false))).toBeUndefined();
  expect(claim).not.toHaveBeenCalled();
});
it("one independently recalled word is eligible; no price and website fallback if payment unavailable",async()=>{
  const claim=vi.fn().mockResolvedValue(true);
  const invite=new TrialPlanInvite(false,claim,()=>true);
  expect(await invite.take(decision("independent_word"))).toBe("אפשר להמשיך לתרגל גם במנוי, באתר ספיקול נקודה נט.");
  expect(await invite.take(decision("independent_word"))).toBeUndefined();
  expect(claim).toHaveBeenCalledTimes(1);
});
it("decline is durable and never causes a second attempt",async()=>{
  const claim=vi.fn().mockResolvedValue(true);
  const invite=new TrialPlanInvite(true,claim,()=>true);
  invite.observe("לא תודה, לא מעוניין");
  expect(await invite.take(decision("independent_word"))).toBeUndefined();
  expect(claim).toHaveBeenCalledTimes(1);
});
it("deadline, interruption or DB error suppresses pitch rather than retrying",async()=>{
  let available=false;
  const claim=vi.fn().mockImplementation(async()=>{available=false;return true;});
  const invite=new TrialPlanInvite(true,claim,()=>available);
  expect(await invite.take(decision("independent_word"))).toBeUndefined();
  expect(claim).not.toHaveBeenCalled();
  available=true;
  expect(await invite.take(decision("independent_word"))).toBeUndefined();
  available=true;
  expect(await invite.take(decision("independent_word"))).toBeUndefined();
  expect(claim).toHaveBeenCalledTimes(1);
});
it("uses a database-atomic original call marker and a genuine trial conversation count",async()=>{
  const first=vi.fn().mockResolvedValue({n:2});
  const run=vi.fn().mockResolvedValueOnce({meta:{changes:1}}).mockResolvedValueOnce({meta:{changes:0}});
  const bind=vi.fn().mockReturnValue({first,run});
  const prepare=vi.fn().mockReturnValue({bind});
  const db={prepare} as unknown as D1Database;
  expect(await priorTrialConversations(db,"customer","parent")).toBe(2);
  expect(prepare.mock.calls[0][0]).toContain("COUNT(DISTINCT");
  expect(prepare.mock.calls[0][0]).toContain("u.billed_seconds>0");
  expect(prepare.mock.calls[0][0]).toContain("c.channel='phone'");
  expect(prepare.mock.calls[0][0]).toContain("s.learner_turns>0");
  expect(bind).toHaveBeenCalledWith("customer","parent");
  expect(await claimTrialInvite(db,"parent")).toBe(true);
  expect(await claimTrialInvite(db,"parent")).toBe(false);
  expect(prepare.mock.calls[1][0]).toContain("INSERT OR IGNORE");
});

it("supports two clear roleplay choices without declaring curriculum mastery",async()=>{
  const claim=vi.fn().mockResolvedValue(true);
  const invite=new TrialPlanInvite(true,claim,()=>true);
  expect(successfulTrialChoice("Pizza or soup?","Pizza, please.")).toBe(true);
  expect(successfulTrialChoice("Water or tea?","I would like tea.")).toBe(true);
  expect(successfulTrialChoice("Water or tea?","No.")).toBe(false);
  expect(successfulTrialChoice("Yes or no?","Yes")).toBe(false);
  expect(successfulTrialChoice("Water or tea?","Water or tea.")).toBe(false);
  expect(await invite.take(decision("unknown"),true)).toBeUndefined();
  expect(await invite.take(decision("unknown"),true)).toContain("שלוש");
});

it("counts genuine prior phone conversations, not paid/web/test/empty/offer/duplicate segments",async()=>{
  const sql=new DatabaseSync(":memory:");
  try {
    sql.exec(`CREATE TABLE usage_allocations(call_id,customer_id,product,receipt_id,billed_seconds);
      CREATE TABLE sessions(call_id,learner_turns,tutor_turns);
      CREATE TABLE call_customers(call_id,channel);
      CREATE TABLE console_settings(id TEXT PRIMARY KEY,body);`);
    const db={prepare(query:string){return {bind(...args:any[]){return {
      first:async()=>sql.prepare(query).get(...args),run:async()=>({meta:{changes:Number(sql.prepare(query).run(...args).changes)}}),
    };}};}} as unknown as D1Database;
    const row=(id:string, opts:Record<string,any>={})=>{
      sql.prepare("INSERT INTO usage_allocations VALUES (?,?,?,?,?)").run(id,"c",opts.product??"school",opts.receipt??null,opts.seconds??60);
      sql.prepare("INSERT INTO sessions VALUES (?,?,?)").run(id, opts.learner??2,2);
      sql.prepare("INSERT INTO call_customers VALUES (?,?)").run(id,opts.channel??"phone");
      sql.prepare("INSERT INTO console_settings VALUES (?,?)").run("ivr:"+id,JSON.stringify({primary_teacher_entry:true,quick_entry:"school",...opts.context}));
    };
    row("prior~a",{product:"school-opening"}); row("prior~b"); row("current~a");
    row("paid~a",{receipt:"r"}); row("web~a",{channel:"web"}); row("empty~a",{learner:0});
    row("qa~a",{context:{qa_phone_trial_caller:"test"}}); row("offer~a",{context:{offer_call:"offer"}});
    row("translation~a",{context:{quick_entry:"translation"}});
    expect(await priorTrialConversations(db,"c","current")).toBe(1);
    row("second~a"); expect(await priorTrialConversations(db,"c","current")).toBe(2);
    expect(await claimTrialInvite(db,"current")).toBe(true);
    expect(await claimTrialInvite(db,"current")).toBe(false);
  } finally { sql.close(); }
});

it("filters spontaneous upselling but not a direct payment answer or shop roleplay price",()=>{
  expect(unsolicitedTrialPitch("אפשר להצטרף למנוי.", "Pizza, please")).toBe(true);
  expect(unsolicitedTrialPitch("בתפריט הראשי מקישים שלוש.", "Pizza, please")).toBe(true);
  expect(unsolicitedTrialPitch("אפשר להצטרף למנוי.", "איך אפשר להצטרף למנוי?")).toBe(false);
  expect(unsolicitedTrialPitch("The pizza is twenty shekels.", "How much is the pizza?")).toBe(false);
});
