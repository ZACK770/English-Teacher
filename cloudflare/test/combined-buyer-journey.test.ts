import { seedApprovedBuyerAudio } from "./buyer-audio-fixture";
import { SubscriptionStore } from "../src/subscriptions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { BusinessStore } from "../src/business";
import { type Env, settings } from "../src/env";
import { handleCallback } from "../src/pbx";
import { PaymentStore, handleWebhook, SCHOOL_SALES_PACKAGE_IDS } from "../src/payments";
import { ProgressStore } from "../src/progress";
import { controlsFromSettings } from "../src/controls";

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
      syncAll: () => ({ results: this.sql.prepare(query).all(...args), success: true }),
      run: async () => ({ success: true, meta: { changes: Number(this.sql.prepare(query).run(...args).changes) } }),
    };
    return statement;
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(statement.syncAll());
      this.sql.exec("COMMIT");
      return results;
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }
}

let db: SqlD1, b: BusinessStore, env: Env, store: PaymentStore;
let rows: Record<string, any>[], detail: Record<string, any>;
const ids = [...SCHOOL_SALES_PACKAGE_IDS];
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
const providerForms = () => vi.mocked(fetch).mock.calls.map(([, init]) => new URLSearchParams(String(init!.body)));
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


import { enableStartIntro } from "./start-intro-fixture";
import { consumeServiceVoiceAdmission } from "../src/service-voice-admission";
import { parseStartFrame } from "../src/technoline";

function countTable(name: "payment_orders"|"start_intro_quotes"|"subscriptions"|"standing_orders"|"sales_receipts"|"usage_allocations"|"callback_requests") {
 return Number(db.sql.prepare("SELECT COUNT(*) n FROM "+name).get()?.n);
}
let approvedSyntheticQuoteTexts=new Map<string,string>();
async function enableNewJourney() {
  enableStartIntro(db.sql);
  Object.assign(env,{TLIVR_PROJECT_ENABLED:"true", TLIVR_CALLBACK_SECRET:"cb", TLIVR_SYSTEM_PHONE:"0765673575", TLIVR_PROJECT_PATH:"/", TLIVR_ROUTER_CHANNEL:"router-synthetic",
    SALES_MENU_MODE:"single",SALES_MENU_AUDIO_URL:"https://example.test/retired-owner-full.wav",SALES_MENU_AUDIO_VERSION:"retired",
    SALES_SINGLE_AUDIO_URL:"https://example.test/retired-owner-single.wav",SALES_SINGLE_AUDIO_VERSION:"retired",
    SALES_OFFER_OUTBOUND_MODE:"off",PHONE_PROMOTIONS:"off",SALES_GOOGLE_AUDIO_MODE:"on"});
  approvedSyntheticQuoteTexts=await seedApprovedBuyerAudio(env);
}
function journey(callId="buyer",phone="0500000001",post=false) {
 let chain:Record<string,string>={};
 let previous:Record<string,any>|undefined;
 const send=async(route="sales",path="/3",params:Record<string,string>={})=>{
  const q=new URLSearchParams({key:"cb",PBXnum:"0765673575",PBXextensionPath:path,PBXphone:phone,PBXcallId:callId,...chain,...params});
  const url="https://example.test/v1/technoline/ivr/"+route;
  if(post){env.TLIVR_CALLBACK_BODY_SECRET="cb-body";q.delete("key");q.set("callback_key","cb-body");}
  const req=post?new Request(url,{method:"POST",body:q}):new Request(url+"?"+q);
  const res=await handleCallback(req,env,settings(env),route);
  for(const name of res.removeParams??[])delete chain[name];
  previous=res;
  return res;
 };
 const key=async(value:string,route="sales",path="/3")=>{
   if(!previous?.name)throw Error("No preceding menu to select key "+value);
   chain[previous.name]=value;
   // Model Technoline provider dropping a selected value if its own response
   // also requested clearing that name; observed owner /4 loop.
   if ((previous.removeParams??[]).includes(previous.name)) delete chain[previous.name];
   return send(route,path);
 };
 return {send,key,reset:()=>{chain={};previous=undefined;},state:()=>({...chain})};
}
function audioText(res:Record<string,any>){
  const maps:Record<string,string>={};
  for(const file of ["phone-faq-audio-review-20261203.json","phone-menu-audio-review-20261203.json","phone-menu-audio-review-20261203-v2.json"]) {
    try { const data=JSON.parse(readFileSync(new FileURL("../../docs/"+file,import.meta.url),"utf8"));
      for(const [slug,r] of Object.entries(data) as [string,any][])if(r?.text&&r?.sha256)maps[(r.file??slug+"-"+r.sha256.slice(0,12)+".wav")]=r.text;
    } catch {}
  }
  return JSON.stringify(res.files??[])+" "+(res.files??[]).map((f:any)=>f.text??maps[String(f.fileLink??"").split("/").at(-1)??""]??approvedSyntheticQuoteTexts.get(f.fileName??"")??"").join(" ");
}
function assertNoActions() {
 expect(countTable("usage_allocations")).toBe(0);
 expect(countTable("callback_requests")).toBe(0);
 expect(db.sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind IN ('sales-followups','service-requests')").get()?.n).toBe(0);
}

describe("independent combined /3 buyer and service journey", () => {
  it.each([
    ["1","school-step",25,180,true,1],
    ["2","school-pace",119,200,true,1],
    ["3","school-fluent",199,300,true,1],
    ["4","school-foundations",690,150,false,6],
    ["5","school-mastery",1490,150,false,12],
  ] as const)("selects public digit %s for %s and exposes only an explicitly confirmed exact amount", async (key,packageId,amount,minutes,monthly,maxPayments)=>{
    await enableNewJourney();
    const j=journey("combined-plan-"+key);
    const menu=await j.send();
    expect(menu.type).toBe("simpleMenu");
    expect(new Set(menu.enabledKeys.split(","))).toEqual(new Set(["0","1","2","3","4","5","6","7"]));
    expect(audioText(menu)).not.toContain("retired-owner-");
    expect(countTable("payment_orders")).toBe(0);
    expect(countTable("start_intro_quotes")).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    const details=await j.key(key);
    expect(details.type).toBe("simpleMenu");
    expect(details.enabledKeys.split(",")).toContain("1");
    expect(audioText(details)).toContain(String(amount));
    expect(audioText(details)).toContain(String(minutes));
    expect(audioText(details)).not.toContain("retired-owner-");
    expect(fetch).not.toHaveBeenCalled();
    // The preview is not a payment reservation. A fresh affirmative key
    // creates the exact frozen order, and only then exposes the card module.
    expect(await store.orderForCall("combined-plan-"+key)).toBeNull();
    expect(countTable("start_intro_quotes")).toBe(0);
    expect(countTable("sales_receipts")).toBe(0);
    const card=await j.key("1");
    expect(await store.orderForCall("combined-plan-"+key)).toMatchObject({package_id:packageId,amount_agorot:amount*100,state:"issued"});
    expect(card).toMatchObject({type:"creditCard",sum:amount,sumChangeable:"no",paymentsMode:monthly?"kevaMonthly":"regular",payments:maxPayments});
    expect(fetch).not.toHaveBeenCalled();
    // The PBX card UI is not actually invoked. The only provider work below
    // goes through the fixture mocked fetch or the local signed callback.
    if(monthly) {
      immediateProvider(String(card.category),String(amount));
      await j.send("sales","/3",{isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
      await j.send("sales","/3",{isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
      expect(providerForms().filter(f=>f.get("Action")==="TashlumBodedNew")).toHaveLength(1);
      expect(providerForms().find(f=>f.get("Action")==="TashlumBodedNew")?.get("Amount")).toBe(String(amount));
      expect(db.sql.prepare("SELECT monthly_minutes FROM subscriptions").get()).toMatchObject({monthly_minutes:minutes});
    } else {
      await hook({MosadNumber:"7019554",Groupe:card.category,Amount:String(amount),Currency:"1",TransactionId:"987654",Confirmation:"approved"});
      await hook({MosadNumber:"7019554",Groupe:card.category,Amount:String(amount),Currency:"1",TransactionId:"987654",Confirmation:"approved"});
      expect(fetch).not.toHaveBeenCalled();
    }
    expect((await store.orderForCall("combined-plan-"+key))?.state).toBe("paid");
    expect(countTable("payment_orders")).toBe(1);
    expect(countTable("sales_receipts")).toBe(1);
    expect(db.sql.prepare("SELECT amount_ils,minutes FROM sales_receipts").get()).toEqual({amount_ils:amount,minutes});
    assertNoActions();
  });
  it("does not re-charge after the first charge is known but provider readback is unavailable; routes service without a new payment",async()=>{
    await enableNewJourney();
    Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic-only"});
    const j=journey("combined-unknown");
    await j.send();await j.key("1");const card=await j.key("1");
    expect(card.type).toBe("creditCard");
    immediateProvider(String(card.category),"25",{afterChargeReadFails:true});
    const failed=await j.send("sales","/3",{isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
    expect(failed.type).toBe("simpleMenu");
    await j.send("sales","/3",{isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"});
    expect(providerForms().filter(f=>f.get("Action")==="TashlumBodedNew")).toHaveLength(1);
    expect((await store.orderForCall("combined-unknown"))?.state).toBe("awaiting_settlement");
    expect(countTable("sales_receipts")).toBe(0);
    const serviceDigit=String(failed.enabledKeys).split(",").includes("4")?"4":"9";
    const toService=await j.key(serviceDigit);
    expect(toService).toMatchObject({type:"goTo",goTo:"/4"});
    j.reset();
    expect(await j.send("service","/4")).toMatchObject({name:"isaacServiceMode",enabledKeys:"0,1,2"});
    expect(await j.key("1","service","/4")).toMatchObject({type:"record"});
    j.reset();await j.send("service","/4");
    expect(await j.key("2","service","/4")).toMatchObject({goTo:"/7"});
    const admitted=await consumeServiceVoiceAdmission(env,parseStartFrame(JSON.stringify({type:"start",token:"router-synthetic",format:"pcm16;rate=8000;ch=1",callId:"combined-unknown",caller:"0500000001"}),"router-synthetic"));
    expect(admitted.kind).toBe("accepted");
    expect(countTable("payment_orders")).toBe(1);expect(countTable("sales_receipts")).toBe(0);
    expect(providerForms().filter(f=>f.get("Action")==="TashlumBodedNew")).toHaveLength(1);
    assertNoActions();
  });
  it("does not permit an unattached/stale callback to create a purchase or claim a trial quota",async()=>{
    await enableNewJourney();
    const stale=journey("combined-stale");
    for(const bogus of ([{isaacPackage:"1"},{isaacSinglePackage:"1"},{isaacPayConfirm:"1"},{isaacPayStatus:"OK",CONFIRM_isaacPayStatus:"54321"}] as Record<string,string>[])){
      const res=await stale.send("sales","/3",bogus);
      expect(res.type).not.toBe("creditCard");
      expect(countTable("payment_orders")).toBe(0);
    }
    expect(fetch).not.toHaveBeenCalled();expect(countTable("start_intro_quotes")).toBe(0);assertNoActions();
  });
  it("last intro slot is atomically quoted to at most one of two new callers, with explicit 59 quote to the other",async()=>{
    await enableNewJourney();
    for(let i=0;i<49;i++){
      const cid="cap-fixture-"+i;await b.save("customers",{name:"Synthetic cap fixture",phone:"050100"+String(i).padStart(4,"0")},cid);
      db.sql.prepare("INSERT INTO start_intro_quotes(order_id,customer_id,intro,state,created_at) VALUES (?,?,1,'paid','2026-11-22')").run("cap-order-"+i,cid);
    }
    await b.save("customers",{name:"Synthetic second buyer",phone:"0500000002"},"c2");
    const first=journey("cap-first","0500000001"),second=journey("cap-second","0500000002");
    const [a,bm]=await Promise.all([first.send(),second.send()]);
    expect(a.type).toBe("simpleMenu");expect(bm.type).toBe("simpleMenu");
    const previews=await Promise.all([first.key("1"),second.key("1")]);
    for(const p of previews) expect(audioText(p)).toContain("25");
    expect(countTable("payment_orders")).toBe(0);
    const confirmed=await Promise.all([first.key("1"),second.key("1")]);
    const orders=[await store.orderForCall("cap-first"),await store.orderForCall("cap-second")];
    expect(orders.map(o=>o?.amount_agorot).sort()).toEqual([2500,5900]);
    const introIndex=orders.findIndex(o=>o!.amount_agorot===2500),regularIndex=1-introIndex;
    expect(confirmed[introIndex]).toMatchObject({type:"creditCard",sum:25});
    const fresh=confirmed[regularIndex], prior=previews[regularIndex], rj=[first,second][regularIndex];
    expect(fresh.type).toBe("simpleMenu");
    expect(fresh.name).not.toBe(prior.name);
    expect(audioText(fresh)).toContain("59");
    expect((await store.orderForCall(["cap-first","cap-second"][regularIndex]))?.state).toBe("selected");
    // A duplicate of the 25-shekel confirmation is not agreement to 59.
    const stale=await rj.send("sales","/3",{[prior.name]:"1"});
    expect(stale.type).not.toBe("creditCard");
    expect((await store.orderForCall(["cap-first","cap-second"][regularIndex]))?.state).toBe("selected");
    // Only the fresh 59-shekel consent is accepted.
    expect(await rj.key("1")).toMatchObject({type:"creditCard",sum:59});
    expect(db.sql.prepare("SELECT COUNT(DISTINCT customer_id) n FROM start_intro_quotes WHERE intro=1 AND state IN ('reserved','paid','retained')").get()).toEqual({n:50});
    expect(fetch).not.toHaveBeenCalled();expect(countTable("sales_receipts")).toBe(0);assertNoActions();
  });
});

describe("independent buyer non-payment navigation and stale assets",()=>{
 it("uses only FAQ/accounting/back when payment integration is unavailable",async()=>{
   await enableNewJourney();env.NEDARIM_PHONE_ENABLED="false";
   const j=journey("no-provider");
   const m=await j.send();
   expect(new Set(m.enabledKeys.split(","))).toEqual(new Set(["0","6","7"]));
   expect(audioText(m)).not.toContain("retired-owner-");
   const stale=await j.send("sales","/3",{[m.name]:"1"});
   expect(stale.type).not.toBe("creditCard");
   expect(countTable("payment_orders")).toBe(0);expect(fetch).not.toHaveBeenCalled();assertNoActions();
 });
 it("keeps accounting/FAQ branch keys scoped and does not write a purchase",async()=>{
   await enableNewJourney();Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
   const j=journey("acct");await j.send();
   const account=await j.key("7");expect(account).toMatchObject({name:"isaacBuyerAccounting",enabledKeys:"0,1,2"});
   expect(await j.key("1")).toMatchObject({goTo:"/4"});
   j.reset();await j.send(); // accounting may resume after return; use separate call for FAQ
   const fq=journey("faq-journey");await fq.send();
   expect(await fq.key("6")).toMatchObject({name:"isaacBuyerFaq",enabledKeys:"0,1,2,3,4"});
   const info=await fq.key("1");expect(info.name).toBe("isaacBuyerFaqBack");
   expect(audioText(info)).toContain("חמישים ותשעה");expect(audioText(info)).toContain("מאה ושמונים");
   for(const phrase of ["מקס","מאסטר","שישה חודשים","שנים עשר חודשים","שש מאות ותשעים שקלים","אלף ארבע מאות ותשעים שקלים","מאה וחמישים דקות","אינם מתחדשים"])expect(audioText(info)).toContain(phrase);
   expect(audioText(info)).not.toMatch(/תוספת זמן|לאישור|הקישו אחת/);
   expect(await fq.key("0")).toMatchObject({name:"isaacBuyerFaq"});
   expect(await fq.key("4")).toMatchObject({goTo:"/7"});
   expect(await consumeServiceVoiceAdmission(env,parseStartFrame(JSON.stringify({type:"start",token:"router-synthetic",format:"pcm16;rate=8000;ch=1",callId:"faq-journey",caller:"0500000001"}),"router-synthetic"))).toMatchObject({kind:"accepted",admission:{source:"sales"}});
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);expect(fetch).not.toHaveBeenCalled();assertNoActions();
 });
 it("backs out from the preview without a reservation or provider action",async()=>{
   await enableNewJourney();const j=journey("quote-back");await j.send();const d=await j.key("1");
   expect(d.type).toBe("simpleMenu");expect(countTable("payment_orders")).toBe(0);
   expect(await j.key("0")).toMatchObject({name:"isaacBuyerPackage"});
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);expect(fetch).not.toHaveBeenCalled();assertNoActions();
 });
});

it("accepts duplicate confirmation callbacks at most once for the chosen quote",async()=>{
  await enableNewJourney();const j=journey("double-yes");await j.send();
  const preview=await j.key("1");expect(preview.type).toBe("simpleMenu");
  const consent={ [preview.name]:"1" };
  const results=await Promise.all([j.send("sales","/3",consent),j.send("sales","/3",consent),j.send("sales","/3",consent)]);
  expect(results.filter(r=>r.type==="creditCard")).toHaveLength(1);
  expect(countTable("payment_orders")).toBe(1);expect(countTable("start_intro_quotes")).toBe(1);
  expect(fetch).not.toHaveBeenCalled();expect(countTable("sales_receipts")).toBe(0);assertNoActions();
});

describe("independent cross-branch help and audio guards",()=>{
 it("authentic fault -> central /4 -> record/voice/native voicemail fallback without new orders or reservations",async()=>{
   await enableNewJourney();Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
   const j=journey("actual-fault");
   const unavailable=vi.spyOn(BusinessStore.prototype,"setting").mockRejectedValue(new Error("synthetic DB outage"));
   expect(await j.send()).toMatchObject({type:"goTo",goTo:"/4"});
   unavailable.mockRestore();j.reset();
   const m=await j.send("service","/4");
   expect(m).toMatchObject({name:"isaacServiceMode",enabledKeys:"0,1,2"});
   expect(audioText(m)).toContain("נציג שירות וירטואלי");
   expect(audioText(m)).not.toContain("service-menu-fc41a5d41d75");
   expect(await j.key("1","service","/4")).toMatchObject({type:"record"});
   j.reset();await j.send("service","/4");expect(await j.key("2","service","/4")).toMatchObject({goTo:"/7"});
   const direct=journey("native-fallback");
   await b.saveContext("native-fallback",{service_voice_failed:true});
   expect(await direct.send("service","/4/2")).toMatchObject({goTo:"/4/1"});
   env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON="";
   expect(await journey("native-no-provider").send("service","/4/2")).toMatchObject({goTo:"/4/1"});
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("forces current personal/main keys instead of misleading saved or reviewed audio",async()=>{
   await enableNewJourney();
   await b.putSetting("ivr-copy",{welcome:"ברוכים הבאים לספיקול. לכניסה לשיעור הקישו 1. לאזור האישי הקישו 2.",
     options:"לבחירת מורה הקישו 1. לבחירת סוג השיעור 2. לחבילות ותשלום 3. להשארת הודעה 4. לחזרה 0."});
   const j=journey("copy-guard");
   const root=await j.send("main","/");expect(root.enabledKeys).toBe("1,2,3,4");
   expect(audioText(root)).toContain("להצטרפות ורכישת מנוי הקישו שלוש");
   expect(audioText(root)).not.toContain("ivr-main-6f54d316005a");
   const personal=await j.send("options","/2");
   expect(personal.enabledKeys).toBe("0,1,2,3,4,5");
   expect(audioText(personal)).toContain("לבחירת רמה ונושא הקישו שתיים");
   expect(audioText(personal)).toContain("להסרה משיווק הקישו חמש");
   expect(audioText(personal)).not.toMatch(/ivr-options-f714f5738b45|ivr-options-optout-098d53ab1f30|options_all|הקישו תשע/);
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);assertNoActions();
 });
 it("interprets actual provider DTMF clearing sequence for personal learning root, level and topic",async()=>{
   await enableNewJourney();
   await new ProgressStore(env.DB).createBot({ id:"student",label:"Synthetic teacher",role:"teacher",description:"",audience:"general",channel_id:"test-channel",phone_enabled:true,web_enabled:true,enabled:true },controlsFromSettings(false));
   const j=journey("provider-personal");
   const personal=await j.send("options","/2");
   expect(personal.name).toBe("isaacOptions");
   expect(await j.key("2","options","/2")).toMatchObject({goTo:"/2/2"});
   j.reset();
   expect(await j.send("mode","/2/2")).toMatchObject({name:"isaacLearningPref",enabledKeys:"0,1,2,3"});
   expect(await j.key("1","mode","/2/2")).toMatchObject({name:"isaacLearningLevel",enabledKeys:"0,1,2"});
   expect(await j.key("2","mode","/2/2")).toMatchObject({name:"isaacLearningPref"});
   expect(await j.key("2","mode","/2/2")).toMatchObject({name:"isaacLearningTopic"});
   expect(await j.key("1","mode","/2/2")).toMatchObject({name:"isaacLearningPref"});
   expect(await j.key("0","mode","/2/2")).toMatchObject({goTo:"/2"});
   expect((await b.loadContext("preferences:c1")).level).toBe("intermediate");
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("accepts actual provider quota key four and clears the quota field on transition to support",async()=>{
   await enableNewJourney();
   Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
   const j=journey("provider-quota");
   const offer=await j.send("quota","/88");
   expect(offer).toMatchObject({name:"isaacQuota",enabledKeys:"0,1,4"});
   expect(offer.removeParams??[]).not.toContain("isaacQuota");
   const route=await j.key("4","quota","/88");
   expect(route).toMatchObject({type:"goTo",goTo:"/4"});
   expect(route.removeParams).toContain("isaacQuota");
   const service=await j.send("service","/4");
   expect(service).toMatchObject({name:"isaacServiceMode"});
   expect(await j.key("1","service","/4")).toMatchObject({type:"record"});
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("bounds blank callbacks after level or topic offer and routes to independent native voicemail when support input also fails",async()=>{
   await enableNewJourney();
   Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
   await new ProgressStore(env.DB).createBot({id:"student",label:"Synthetic teacher",role:"teacher",description:"",audience:"general",channel_id:"test-channel",phone_enabled:true,web_enabled:true,enabled:true},controlsFromSettings(false));
   for (const [selection,offerName] of [["1","isaacLearningLevel"],["2","isaacLearningTopic"]]) {
     const j=journey("provider-blank-"+selection);
     expect(await j.send("mode","/2/2")).toMatchObject({name:"isaacLearningPref"});
     expect(await j.key(selection,"mode","/2/2")).toMatchObject({name:offerName});
     j.reset(); // Real provider omitted ALL isaac keys, not an ERROR value.
     expect(await j.send("mode","/2/2")).toMatchObject({name:offerName});
     expect(await j.send("mode","/2/2")).toMatchObject({type:"goTo",goTo:"/4"});
     expect(await j.send("service","/4")).toMatchObject({name:"isaacServiceMode"});
     expect(await j.send("service","/4")).toMatchObject({name:"isaacServiceMode"});
     expect(await j.send("service","/4")).toMatchObject({type:"goTo",goTo:"/4/1"});
   }
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);assertNoActions();
   expect((await b.loadContext("preferences:c1")).level).toBeUndefined();expect(fetch).not.toHaveBeenCalled();
 });
 it("never starts a payment on missing quote callback and returns support after a single re-prompt",async()=>{
   await enableNewJourney();
   const j=journey("missing-quote");await j.send();const quote=await j.key("1");expect(quote.name).toMatch(/^isaacBuyerQuote/);
   j.reset();
   expect(await j.send()).toMatchObject({name:quote.name});
   expect(await j.send()).toMatchObject({type:"goTo",goTo:"/4"});
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("logs only known parameter names, no raw hidden form keys/values or credentials for provider diagnosis",async()=>{
   await enableNewJourney();
   const query=new URLSearchParams({key:"cb",PBXnum:"0765673575",PBXextensionPath:"/2",unknownQuerySecret:"synthetic-secret"});
   const form=new URLSearchParams({PBXphone:"0500000001",PBXcallId:"profile-synthetic",PBXcallStatus:"CALL",isaacUnused:"secret-value",unknownBodySecret:"synthetic-other",callback_key:"never-log"});
   await handleCallback(new Request("https://example.test/v1/technoline/ivr/options?"+query,{method:"POST",body:form}),env,settings(env),"options");
   const event=(await b.list("ivr-events")).find(e=>e.call_id==="profile-synthetic");
   expect(event?.request_key_profile).toEqual({query:{known:["PBXextensionPath","PBXnum"],other_count:1},form:{known:["PBXcallId","PBXcallStatus","PBXphone","isaacUnused"],other_count:1}});
   expect(JSON.stringify(event?.request_key_profile)).not.toContain("secret");expect(JSON.stringify(event?.request_key_profile)).not.toContain("0500000001");
 });
 it("uses new first-module native POST steps for level and topic, with no stale first-arrival selection",async()=>{
   await enableNewJourney();env.PERSONAL_PREF_NATIVE_STEPS="on";
   await new ProgressStore(env.DB).createBot({id:"student",label:"Synthetic teacher",role:"teacher",description:"",audience:"general",channel_id:"test-channel",phone_enabled:true,web_enabled:true,enabled:true},controlsFromSettings(false));
   const j=journey("native-pref","0500000001",true);
   expect(await j.send("mode","/2/2")).toMatchObject({name:"isaacLearningPref",enabledKeys:"0,1,2,3"});
   expect(await j.key("1","mode","/2/2")).toMatchObject({type:"goTo",goTo:"/2/2/1"});
   const first=await j.send("mode","/2/2/1",{isaacLearningLevel:"2"});
   expect(first).toMatchObject({name:"isaacLearningLevel",enabledKeys:"0,1,2"});
   expect(first).not.toHaveProperty("removeParams");
   expect((await b.loadContext("preferences:c1")).level).toBeUndefined();
   expect(await j.key("2","mode","/2/2/1")).toMatchObject({type:"goTo",goTo:"/2/2"});
   const after=await j.send("mode","/2/2");
   expect(after.name).toBe("isaacLearningPref");expect(audioText(after)).toContain("הרמה");
   expect((await b.loadContext("preferences:c1")).level).toBe("intermediate");
   expect(await j.key("2","mode","/2/2")).toMatchObject({type:"goTo",goTo:"/2/2/2"});
   const topic=await j.send("mode","/2/2/2");expect(topic.name).toBe("isaacLearningTopic");expect(topic).not.toHaveProperty("removeParams");
   expect(await j.key("1","mode","/2/2/2")).toMatchObject({type:"goTo",goTo:"/2/2"});
   expect((await j.send("mode","/2/2")).name).toBe("isaacLearningPref");
   expect((await b.loadContext("preferences:c1")).topic).toBe("recommended");
   expect(await j.key("0","mode","/2/2")).toMatchObject({goTo:"/2"});assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("keeps paid topic pagination in different native steps and rechecks entitlements at selection",async()=>{
   await enableNewJourney();env.PERSONAL_PREF_NATIVE_STEPS="on";
   await new ProgressStore(env.DB).createBot({id:"student",label:"Synthetic teacher",role:"teacher",description:"",audience:"general",channel_id:"test-channel",phone_enabled:true,web_enabled:true,enabled:true},controlsFromSettings(false));
   db.sql.exec("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('native-paid','c1','school-pace','school','native-paid',119,0,200,'2999-01-01','2020-01-01')");
   const j=journey("native-paid","0500000001",true);await j.send("mode","/2/2");
   await j.key("1","mode","/2/2");expect(await j.send("mode","/2/2/1")).toMatchObject({enabledKeys:"0,1,2,3"});
   await j.key("3","mode","/2/2/1");await j.send("mode","/2/2");await j.key("2","mode","/2/2");
   const first=await j.send("mode","/2/2/2");expect(first.enabledKeys).toContain("9");
   expect(await j.key("9","mode","/2/2/2")).toMatchObject({goTo:"/2/2/3"});
   expect(await j.send("mode","/2/2/3")).toMatchObject({name:"isaacLearningTopic",enabledKeys:"0,1,2,3,9"});
   db.sql.exec("DELETE FROM sales_receipts WHERE id='native-paid'");
   expect(await j.key("1","mode","/2/2/3")).toMatchObject({goTo:"/2/2/2"});
   const renewed=await j.send("mode","/2/2/2");expect(renewed.enabledKeys).not.toContain("9");
   expect((await b.loadContext("preferences:c1")).topic).toBeUndefined();
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("declines direct native child or unauthorized gate, and preserves original bounded flow for ordinary callers",async()=>{
   await enableNewJourney();env.PERSONAL_PREF_NATIVE_STEPS="owner-qa";
   const j=journey("direct-gate","0500000001",true);
   expect(await j.send("mode","/2/2/1",{isaacLearningLevel:"3"})).toMatchObject({goTo:"/2/2"});
   env.PERSONAL_PREF_NATIVE_STEPS="on";j.reset();
   expect(await j.send("mode","/2/2/2",{isaacLearningTopic:"1"})).toMatchObject({goTo:"/2/2"});
   expect((await b.loadContext("preferences:c1")).topic).toBeUndefined();expect(fetch).not.toHaveBeenCalled();
 });
 it("enables native learning steps on the public system DID without granting private owner access",async()=>{
   await enableNewJourney();env.PERSONAL_PREF_NATIVE_STEPS="on";
   await new ProgressStore(env.DB).createBot({id:"student",label:"Synthetic teacher",role:"teacher",description:"",audience:"general",channel_id:"test-channel",phone_enabled:true,web_enabled:true,enabled:true},controlsFromSettings(false));
   // SIP QA may present the shared public DID. It must follow ordinary public
   // learning, never be treated as owner authorization for the /0 subtree.
   const j=journey("public-did","0765673575",true);
   expect(await j.send("mode","/2/2")).toMatchObject({name:"isaacLearningPref"});
   expect(await j.key("1","mode","/2/2")).toMatchObject({goTo:"/2/2/1"});
   expect(await j.send("mode","/2/2/1")).toMatchObject({name:"isaacLearningLevel"});
   expect(await j.key("1","mode","/2/2/1")).toMatchObject({goTo:"/2/2"});
   expect(await j.send("options","/0/1")).toMatchObject({goTo:"/"});
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("returns quote-zero through a fresh native main instead of reusing the lost chained DTMF field",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const j=journey("buyer-native","0765673575",true);
   expect(await j.send()).toMatchObject({name:"isaacBuyerPackage"});
   const first=await j.key("1");expect(audioText(first)).toContain("25");expect(countTable("payment_orders")).toBe(0);
   const back=await j.key("0");expect(back).toMatchObject({type:"goTo",goTo:"/3/8"});expect(back.removeParams).toContain(first.name);
   // A first new native entry may contain an old chain field; do not
   // treat it as a new offered package selection.
   const fresh=await j.send("sales","/3/8",{isaacBuyerPackage:"5"});
   expect(fresh).toMatchObject({name:"isaacBuyerPackage"});expect(countTable("payment_orders")).toBe(0);
   const pro=await j.key("3","sales","/3/8");expect(pro.name).toMatch(/^isaacBuyerQuote/);expect(pro.name).not.toBe(first.name);
   expect(audioText(pro)).toContain("199");expect(countTable("payment_orders")).toBe(0);
   expect(await j.key("0","sales","/3/8")).toMatchObject({type:"goTo",goTo:"/3"});
   const root=await j.send();expect(root.name).toBe("isaacBuyerPackage");
   expect(countTable("payment_orders")).toBe(0);expect(countTable("start_intro_quotes")).toBe(0);
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("requires a new exact quote key after switching packages and only issues the selected simulated payment module",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const j=journey("buyer-native-consent","0500000001",true);
   await j.send();const old=await j.key("1");await j.key("0");await j.send("sales","/3/8");
   const pro=await j.key("3","sales","/3/8");
   expect(await j.send("sales","/3/8",{[old.name]:"1"})).toMatchObject({name:pro.name});
   expect(countTable("payment_orders")).toBe(0);
   const stale=await j.send("sales","/3",{[pro.name]:"1"});expect(stale).toMatchObject({goTo:"/3/8"});
   expect(countTable("payment_orders")).toBe(0);
   const module=await j.send("sales","/3/8",{[pro.name]:"1"});
   expect(module).toMatchObject({type:"creditCard",sum:199});
   expect(countTable("payment_orders")).toBe(1);expect(countTable("sales_receipts")).toBe(0);expect(fetch).not.toHaveBeenCalled();
 });
 it("uses fresh native FAQ, answer and return modules, admitting voice only after explicit first-offer key",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   Object.assign(env,{AI:{run:vi.fn()} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"});
   const j=journey("buyer-native-faq","0500000001",true);
   await j.send();expect(await j.key("6")).toMatchObject({goTo:"/3/8"});
   const first=await j.send("sales","/3/8",{isaacBuyerFaq:"4"});
   expect(first).toMatchObject({name:"isaacBuyerFaq",enabledKeys:"0,1,2,3,4"});assertNoActions();
   expect(await j.key("1","sales","/3/8")).toMatchObject({goTo:"/3"});
   const info=await j.send();expect(info.name).toBe("isaacBuyerFaqBack");
   expect(await j.key("0")).toMatchObject({goTo:"/3/8"});
   expect(await j.send("sales","/3/8")).toMatchObject({name:"isaacBuyerFaq"});
   expect(await j.key("4","sales","/3/8")).toMatchObject({goTo:"/7"});
   expect(countTable("payment_orders")).toBe(0);assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("uses fresh native accounting and cancellation-menu entry, with no action on stale initial cancel key",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const j=journey("buyer-native-accounting","0500000001",true);
   await j.send();expect(await j.key("7")).toMatchObject({goTo:"/3/8"});
   expect(await j.send("sales","/3/8",{isaacBuyerAccounting:"2"})).toMatchObject({name:"isaacBuyerAccounting"});
   expect(await j.key("2","sales","/3/8")).toMatchObject({goTo:"/3"});
   const cancel=await j.send("sales","/3",{isaacCancelSubscription:"1"});
   expect(cancel).toMatchObject({name:"isaacCancelSubscription",enabledKeys:"0"});
   expect(await j.key("0")).toMatchObject({goTo:"/4"});
   expect(countTable("payment_orders")).toBe(0);assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
 it("never cancels an active synthetic standing subscription on initial native cancel entry carrying stale key",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const id="s".repeat(32),now=new Date().toISOString(),pkg=(await b.record("packages","school-fluent"))!;
   await new SubscriptionStore(env.DB).create("c1","school-fluent",now,undefined,{id,priceAgorot:pkg.price_ils*100,monthlyMinutes:pkg.minutes,termMonths:null});
   db.sql.prepare("INSERT INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,subscription_id,entitlement_id) VALUES (?,?,?,?,?,?,0,'paid',?,?,?,?)").run(id,"synthetic-old","c1","school-fluent",JSON.stringify(pkg),pkg.price_ils*100,now,now,id,id);
   db.sql.prepare("INSERT INTO standing_orders(id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,keva_id,entitlement_id,created_at,updated_at) VALUES (?,?,?,?,?,?,'active','12345',?,?,?)").run(id,"c1","school-fluent",JSON.stringify(pkg),pkg.price_ils*100,id,id,now,now);
   const j=journey("native-active-cancel","0500000001",true);
   await j.send();await j.key("7");await j.send("sales","/3/8");await j.key("2","sales","/3/8");
   const first=await j.send("sales","/3",{isaacCancelSubscription:"1"});
   expect(first).toMatchObject({name:"isaacCancelSubscription",enabledKeys:"0,1"});
   expect(await j.key("0")).toMatchObject({goTo:"/3/8"});
   expect(await j.send("sales","/3/8")).toMatchObject({name:"isaacBuyerAccounting"});
   expect(await j.key("0","sales","/3/8")).toMatchObject({goTo:"/3"});
   expect(await j.send()).toMatchObject({name:"isaacBuyerPackage"});
   expect(db.sql.prepare("SELECT status FROM subscriptions WHERE id=?").get(id)?.status).toBe("active");
   expect(db.sql.prepare("SELECT state FROM standing_orders WHERE id=?").get(id)?.state).toBe("active");
   expect(fetch).not.toHaveBeenCalled();expect(countTable("payment_orders")).toBe(1);
 });
 it.each(["paid","failed"])("bounds repeated %s results when status is retained without the exit key", async state=>{
   await enableNewJourney();
   const id="exit-missing-"+state,j=journey(id);
   await j.send();await j.key("4");expect(await j.key("1")).toMatchObject({type:"creditCard"});
   db.sql.prepare("UPDATE payment_orders SET state=? WHERE call_id=?").run(state,id);
   const repeat=()=>j.send("sales","/3",{isaacPayStatus:"OK"});
   expect(await repeat()).toMatchObject({name:"isaacPayExit"});
   expect(await repeat()).toMatchObject({name:"isaacPayExit"});
   expect(await repeat()).toMatchObject({type:"goTo",goTo:"/4",removeParams:expect.arrayContaining(["isaacPayStatus","isaacPayExit"])});
   expect((await store.orderForCall(id))?.state).toBe(state);
   expect(countTable("payment_orders")).toBe(1);expect(fetch).not.toHaveBeenCalled();
 });
 it.each([["0","/"],["9","/4"],["ERROR","/"]])("honors explicit exit %s after one missing callback", async (exit,target)=>{
   await enableNewJourney();
   const j=journey("exit-key-"+exit);
   await j.send();await j.key("4");expect(await j.key("1")).toMatchObject({type:"creditCard"});
   const params={isaacPayStatus:"ERROR"};
   for(let i=0;i<2;i++)expect(await j.send("sales","/3",params)).toMatchObject({name:"isaacPayExit"});
   expect(await j.send("sales","/3",{...params,isaacPayExit:exit})).toMatchObject({type:"goTo",goTo:target});
   expect(fetch).not.toHaveBeenCalled();
 });
 it("preserves authentic issued-payment status across a late native path change, without retrying capture",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const j=journey("buyer-native-late-status","0500000001",true);
   await j.send();await j.key("1");await j.key("0");await j.send("sales","/3/8");await j.key("3","sales","/3/8");
   expect(await j.key("1","sales","/3/8")).toMatchObject({type:"creditCard",sum:199});
   const initial=await store.orderForCall("buyer-native-late-status");expect(initial?.state).toBe("issued");
   expect(await j.send("sales","/3",{isaacPayStatus:"ERROR"})).not.toMatchObject({goTo:"/3/8"});
   expect((await store.orderForCall("buyer-native-late-status"))?.state).toBe("failed");
   expect(countTable("payment_orders")).toBe(1);expect(countTable("sales_receipts")).toBe(0);expect(fetch).not.toHaveBeenCalled();
 });
 it("records native-alias hangup and late failure during emergency gate rollback without starting a new payment",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const j=journey("buyer-native-rollback","0500000001",true);
   await j.send();await j.key("1");await j.key("0");await j.send("sales","/3/8");await j.key("3","sales","/3/8");
   expect(await j.key("1","sales","/3/8")).toMatchObject({type:"creditCard"});
   const issued=await store.orderForCall("buyer-native-rollback");expect(issued?.state).toBe("issued");
   env.BUYER_NATIVE_REENTRY="off";
   expect(await j.send("sales","/3/8",{PBXcallStatus:"HANGUP"})).toEqual({type:"hangup"});
   expect(db.sql.prepare("SELECT count(*) n FROM console_audit WHERE action='payment:pbx_no_result' AND entity_id=?").get(issued!.id)?.n).toBe(1);
   await j.send("sales","/3/8",{isaacPayStatus:"ERROR"});
   expect((await store.orderForCall("buyer-native-rollback"))?.state).toBe("issued");
   expect(countTable("payment_orders")).toBe(1);expect(countTable("sales_receipts")).toBe(0);expect(fetch).not.toHaveBeenCalled();
 });
 it("refuses direct unbound alternate entry, and disabled native reentry returns canonical public menu",async()=>{
   await enableNewJourney();env.BUYER_NATIVE_REENTRY="on";
   const direct=journey("direct-alternate","0765673575",true);
   expect(await direct.send("sales","/3/8",{isaacBuyerPackage:"1"})).toMatchObject({goTo:"/3"});
   env.BUYER_NATIVE_REENTRY="off";
   expect(await direct.send("sales","/3/8",{isaacBuyerPackage:"1"})).toMatchObject({goTo:"/3"});
   expect(countTable("payment_orders")).toBe(0);expect(fetch).not.toHaveBeenCalled();
 });
 it("denies nonowner private alias before identifying or saving a customer",async()=>{
   await enableNewJourney();
   const c0=Number(db.sql.prepare("SELECT COUNT(*) n FROM customers").get()?.n);
   const cc0=Number(db.sql.prepare("SELECT COUNT(*) n FROM call_customers").get()?.n);
   const j=journey("private-ordinary","0500000007");
   expect(await j.send("options","/0/1")).toMatchObject({goTo:"/"});
   expect(Number(db.sql.prepare("SELECT COUNT(*) n FROM customers").get()?.n)).toBe(c0);
   expect(Number(db.sql.prepare("SELECT COUNT(*) n FROM call_customers").get()?.n)).toBe(cc0);
   assertNoActions();expect(fetch).not.toHaveBeenCalled();
 });
});
