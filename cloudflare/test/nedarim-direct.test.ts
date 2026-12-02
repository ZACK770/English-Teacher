import { runDirectVoicePayment,directVoiceMode } from "../src/direct-voice-payment";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { BusinessStore } from "../src/business";
import { handleWebhook } from "../src/payments";
import type { Env } from "../src/env";
import { directLab } from "../src/nedarim-direct-lab";
import { interpretDirectResult,submitDirectNedarim,validCard,type DirectOrder } from "../src/nedarim-direct";
const card={number:"4242424242424242",expiry:"1229",cvv:"123"};
const config={mosad:"1234567",apiPassword:"synthetic",terminal:"synthetic"};
const order:DirectOrder={id:"a".repeat(32),amountAgorot:100,clientName:"Synthetic",phone:"",kind:"regular",installments:1};
const accepted={Status:"OK",Amount:"1.00",TransactionId:"12345",Confirmation:"54321",Currency:"1"};
describe("independent Nedarim gateway",()=>{
  it("routes regular and standing to distinct APIs without following redirects",async()=>{
    const send=vi.fn(async(url:string,init:RequestInit)=>{
      expect(init.redirect).toBe("error");expect(init.method).toBe("POST");
      const form=new URLSearchParams(String(init.body));
      expect(form.get("Amount")).toBe("1.00");expect(form.get("MasofId")).toBe("synthetic");expect(form.get("Groupe")).toBe("dibura-"+order.id);
      expect(form.get("AjaxId")).toBe("dibura-direct-"+order.id);
      if(url.endsWith("/DebitCard.aspx")){expect(form.get("Tashloumim")).toBe("1");return Response.json(accepted);}
      expect(url.endsWith("/DebitKeva.aspx")).toBe(true);expect(form.get("Tashloumim")).toBe("3");
      return Response.json({Status:"OK",KevaId:"77777",Amount:"1.00"});
    });
    expect(await submitDirectNedarim(config,order,card,send as unknown as typeof fetch)).toMatchObject({state:"accepted",transactionId:"12345"});
    expect(await submitDirectNedarim(config,{...order,kind:"standing",renewalDay:15,renewalCount:3},card,send as unknown as typeof fetch)).toMatchObject({state:"accepted",kevaId:"77777"});
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("matches the documented CRM regular request for 20 ILS without management API key",async()=>{
    const send=vi.fn(async(url:string,init:RequestInit)=>{
      expect(url).toBe("https://www.matara.pro/nedarimplus/V6/Files/WebServices/DebitCard.aspx");
      const form=new URLSearchParams(String(init.body));
      expect(form.get("Mosad")).toBe("7019554");
      expect(form.get("Amount")).toBe("20.00");
      expect(form.get("Currency")).toBe("1");
      expect(form.get("Tashloumim")).toBe("1");
      expect(form.has("MasofId")).toBe(false);
      expect(form.has("ApiPassword")).toBe(false);
      return Response.json({...accepted,Amount:"20.00"});
    });
    expect(await submitDirectNedarim({mosad:"7019554"},{...order,amountAgorot:2000},card,send as unknown as typeof fetch)).toMatchObject({state:"accepted",amountAgorot:2000});
  });
  it("does not guess ambiguous or mismatched successes; never returns provider text",()=>{
    expect(interpretDirectResult({...accepted,Amount:"2"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({...accepted,Groupe:"wrong"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({Status:"Error",MosadId:"7654321"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({...accepted,TransactionId:"0"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({Status:"Error",Message:"sensitive provider echo"},order,config.mosad)).toEqual({state:"declined"});
    expect(interpretDirectResult({Status:"Error",Message:".שגיאת מערכת, נסה שנית",ErrorCode:"",Source:"Transaction",MosadNumber:config.mosad,MasofId:config.mosad,Amount:"1.00"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({Status:"Error",Message:"סירוב - מסגרת מלאה או תוקף שגוי",ErrorCode:"004",Source:"Transaction",MosadNumber:config.mosad,MasofId:"Online",Amount:"1.00",LastNum:"0000",Tokef:"1229"},order,config.mosad)).toEqual({state:"declined"});
    expect(interpretDirectResult({Status:"Error",TransactionId:"12345"},order,config.mosad)).toEqual({state:"unknown"});
    expect(interpretDirectResult({Status:"OK",Amount:"1",KevaId:"987"},order,config.mosad)).toEqual({state:"unknown"});
    expect(validCard({...card,number:"1111111111111111"})).toBe(false);
  });
  it("does not submit ambiguous open ended standing parameters or retry network failure",async()=>{
    const send=vi.fn(async()=>{throw new Error("provider offline");});
    await expect(submitDirectNedarim(config,{...order,kind:"standing",renewalDay:15},card,send as unknown as typeof fetch)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await submitDirectNedarim(config,order,card,send as unknown as typeof fetch)).toEqual({state:"unknown"});
    expect(send).toHaveBeenCalledTimes(1);
  });
});
class SqlD1 {
  sql=new DatabaseSync(":memory:");
  constructor(){for(const n of readdirSync(new FileURL("../migrations/",import.meta.url)).filter(n=>n.endsWith(".sql")).sort())this.sql.exec(readFileSync(new FileURL("../migrations/"+n,import.meta.url),"utf8"));}
  prepare(q:string){let a:any[]=[];const st={bind:(...v:any[])=>{a=v;return st;},first:async()=>this.sql.prepare(q).get(...a)??null,all:async()=>({results:this.sql.prepare(q).all(...a),success:true}),run:async()=>({success:true,meta:{changes:Number(this.sql.prepare(q).run(...a).changes)}})};return st;}
  async batch(st:any[]){this.sql.exec("BEGIN");try{const out=[];for(const s of st)out.push(await s.all());this.sql.exec("COMMIT");return out;}catch(e){this.sql.exec("ROLLBACK");throw e;}}
}
let db:SqlD1,env:Env;
const path="/v1/admin/nedarim/direct-lab";
const call=(tail:string,body?:unknown,owner=true,provider?:typeof fetch)=>directLab(new Request("https://example.test"+path+tail,{method:body===undefined?"GET":"POST",...(body===undefined?{}:{body:JSON.stringify(body)})}),env,(path+tail).split("?")[0],owner,provider);
const requestId="b".repeat(32);
beforeEach(async()=>{
  db=new SqlD1();env={DB:db,NEDARIM_DIRECT_TEST_ENABLED:"on",NEDARIM_DIRECT_TERMINAL:"synthetic",NEDARIM_MOSAD_ID:config.mosad,NEDARIM_API_KEY:"synthetic",NEDARIM_WEBHOOK_SECRET:"test"} as unknown as Env;
  const b=new BusinessStore(env.DB);await b.save("customers",{name:"QA",phone:"0500000001"},"qc");
  db.sql.exec("UPDATE customers SET source='qa-test' WHERE id='qc'");
  await b.save("packages",{name:"Hidden QA",product:"school",minutes:1,price_ils:1,active:true,phone_enabled:false,billing:"one_time",validity_days:30},"qa");
});
afterEach(()=>db.sql.close());
describe("owner-only direct lab state machine",()=>{
  it("simulates both endpoints without external calls or DB changes even while real mode is disabled",async()=>{
    env.NEDARIM_DIRECT_TEST_ENABLED="off";
    const network=vi.fn(async()=>{throw Error("Unexpected network");});
    for(const kind of ["regular","standing"])for(const scenario of ["accepted","declined","unknown"]){
      const result=await call("/simulate",{kind,scenario},true,network as unknown as typeof fetch);
      expect(await result!.json()).toMatchObject({simulation:true,state:scenario,external_request:false,settled:false});
    }
    expect(network).not.toHaveBeenCalled();
    expect(db.sql.prepare("SELECT COUNT(*) n FROM payment_orders").get()!.n).toBe(0);
    await expect(call("/simulate",{kind:"regular",scenario:"accepted"},false)).rejects.toThrow("Forbidden");
    await expect(call("/prepare",{customer_id:"qc",package_id:"qa",request_id:requestId})).rejects.toThrow("disabled");
  });
  it("rejects a non-QA account and a non-hidden package before creating orders",async()=>{
    const b=new BusinessStore(env.DB);
    await b.save("customers",{name:"Regular",phone:"0500000002"},"real");
    await expect(call("/prepare",{customer_id:"real",package_id:"qa",request_id:requestId})).rejects.toThrow("QA customer required");
    await expect(call("/prepare",{customer_id:"qc",package_id:"school-step",request_id:requestId})).rejects.toThrow("hidden one-time");
    expect(db.sql.prepare("SELECT COUNT(*) n FROM payment_orders").get()!.n).toBe(0);
  });
  it("claims once, returns pending after provider acceptance, finalizes only through verified settlement",async()=>{
    const payload={customer_id:"qc",package_id:"qa",request_id:requestId};
    const first=await (await call("/prepare",payload))!.json() as any;
    expect(await (await call("/prepare",payload))!.json()).toEqual(first);
    const provider=vi.fn(async(url:string)=>Response.json(url.includes("Manage3.aspx")?[]:accepted));
    const submit={order_id:first.order_id,card,confirm_charge:true};
    const res=await (await call("/charge",submit,true,provider as unknown as typeof fetch))!.json() as any;
    expect(res).toMatchObject({provider_state:"accepted",state:"awaiting_settlement",receipt_id:null});
    expect((await call("/charge",submit,true,provider as unknown as typeof fetch))!.status).toBe(409);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM sales_receipts").get()!.n).toBe(0);
    const event={...accepted,MosadNumber:config.mosad,Groupe:"dibura-"+first.order_id};
    const raw=JSON.stringify(event),ts=String(Math.floor(Date.now()/1000));
    const key=await crypto.subtle.importKey("raw",new TextEncoder().encode("test"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const hex=[...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(ts+"."+raw)))].map(x=>x.toString(16).padStart(2,"0")).join("");
    const webhook=()=>new Request("https://example.test/v1/payments/nedarim/webhook",{method:"POST",body:raw,headers:{"x-nedarim-timestamp":ts,"x-nedarim-signature":"v1="+hex}});
    await expect(handleWebhook(new Request("https://example.test/v1/payments/nedarim/webhook",{method:"POST",body:raw}),env)).rejects.toThrow("Invalid signature");
    expect(await handleWebhook(webhook(),env)).toMatchObject({paid:true});
    expect(await handleWebhook(webhook(),env)).toMatchObject({paid:true,duplicate:true});
    const status=await (await call("/order?id="+first.order_id))!.json();
    expect(status).toMatchObject({state:"paid"});
    expect(db.sql.prepare("SELECT COUNT(*) n FROM sales_receipts").get()!.n).toBe(1);
  });
  it("returns paid immediately only after matching authenticated history",async()=>{
    const p=await (await call("/prepare",{customer_id:"qc",package_id:"qa",request_id:requestId}))!.json() as any;
    const event={...accepted,Groupe:"dibura-"+p.order_id,MosadNumber:config.mosad};
    const provider=vi.fn(async(url:string,init:RequestInit)=>{
      if(url.includes("DebitCard.aspx"))return Response.json(event);
      expect(url).toContain("Manage3.aspx");
      const fields=new URLSearchParams(String(init.body));
      expect(fields.get("Action")).toBe("GetHistoryJson");
      expect(fields.get("LastId")).toBe("12344");
      return Response.json([event]);
    });
    const res=await (await call("/charge",{order_id:p.order_id,card,confirm_charge:true},true,provider as unknown as typeof fetch))!.json();
    expect(res).toMatchObject({state:"paid",provider_state:"accepted"});
    expect(db.sql.prepare("SELECT COUNT(*) n FROM sales_receipts").get()!.n).toBe(1);
    expect(provider).toHaveBeenCalledTimes(2);
  });
  it("never grants access on explicit refusal, and does not read history to retry it",async()=>{
    const p=await (await call("/prepare",{customer_id:"qc",package_id:"qa",request_id:requestId}))!.json() as any;
    const provider=vi.fn(async()=>Response.json({Status:"Error",ErrorCode:"004",Message:"סירוב - מסגרת מלאה או תוקף שגוי"}));
    const res=await (await call("/charge",{order_id:p.order_id,card,confirm_charge:true},true,provider as unknown as typeof fetch))!.json();
    expect(res).toMatchObject({state:"failed",provider_state:"declined",receipt_id:null});
    expect(db.sql.prepare("SELECT COUNT(*) n FROM sales_receipts").get()!.n).toBe(0);
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("allows only the specifically configured owner to test the inactive hidden package without publishing it",async()=>{
    Object.assign(env,{NEDARIM_DIRECT_VOICE_MODE:"live",NEDARIM_DIRECT_QA_CAPTURE_ALLOWED:"on",NEDARIM_DIRECT_VOICE_PACKAGE_ID:"qa",NEDARIM_DIRECT_TEST_PHONE:"0500000001"});
    db.sql.exec("UPDATE customers SET source='' WHERE id='qc'");
    const b=new BusinessStore(env.DB);
    await b.save("packages",{...await b.record("packages","qa"),active:false},"qa");
    expect(await directVoiceMode(env,"qc","0500000001",false,true)).toBe("live");
    expect(await directVoiceMode(env,"qc","0500000001",false,false)).toBeNull();
    const p=await (await call("/prepare",{customer_id:"qc",package_id:"qa",request_id:requestId}))!.json() as any;
    expect(p).toMatchObject({state:"selected",amount_ils:1});
    expect((await b.record("packages","qa"))?.active).toBe(false);
    const provider=vi.fn(async(url:string)=>Response.json(url.includes("Manage3.aspx")?[]:accepted));
    expect(await (await call("/charge",{order_id:p.order_id,card,confirm_charge:true},true,provider as unknown as typeof fetch))!.json()).toMatchObject({state:"awaiting_settlement",provider_state:"accepted"});
    expect(provider).toHaveBeenCalledTimes(2);
  });
  it("voice QA sends a direct gateway request only after private final consent; no Technoline path",async()=>{
    Object.assign(env,{NEDARIM_DIRECT_VOICE_MODE:"live",NEDARIM_DIRECT_CAPTURE_APPROVED:"yes",NEDARIM_DIRECT_VOICE_PACKAGE_ID:"qa",QA_PHONE_TRIAL_CALLER:"0500000001"});
    expect(await directVoiceMode(env,"qc","0500000001",true)).toBe("live");
    expect(await directVoiceMode(env,"qc","0500000002",true)).toBeNull();
    expect(await directVoiceMode(env,"qc","0500000001",false)).toBeNull();
    const send=vi.fn(async(url:string)=>{if(url.includes("Manage3.aspx"))return Response.json([]);expect(url).toContain("/DebitCard.aspx");return Response.json(accepted);});
    vi.stubGlobal("fetch",send);
    try {
      const capture=vi.fn().mockResolvedValueOnce("כן").mockResolvedValueOnce(card.number).mockResolvedValueOnce(card.expiry).mockResolvedValueOnce(card.cvv).mockResolvedValueOnce("כן");
      expect(await runDirectVoicePayment(env,"qc","live",capture,new AbortController().signal)).toEqual({saved:true,status:"accepted_pending"});
      expect(send).toHaveBeenCalledTimes(2);
      expect(capture.mock.calls.flat().join(" ")).not.toContain(card.number);
      const row=db.sql.prepare("SELECT state,channel FROM payment_orders").get();
      expect(row).toMatchObject({state:"awaiting_settlement",channel:"direct"});
    } finally { vi.unstubAllGlobals(); }
  });
  it("voice QA never charges on final refusal or absent capture approval",async()=>{
    Object.assign(env,{NEDARIM_DIRECT_VOICE_MODE:"live",NEDARIM_DIRECT_CAPTURE_APPROVED:"yes",NEDARIM_DIRECT_VOICE_PACKAGE_ID:"qa"});
    const send=vi.fn(async()=>Response.json(accepted));vi.stubGlobal("fetch",send);
    try {
      const capture=vi.fn().mockResolvedValueOnce("כן").mockResolvedValueOnce(card.number).mockResolvedValueOnce(card.expiry).mockResolvedValueOnce(card.cvv).mockResolvedValueOnce("לא");
      expect(await runDirectVoicePayment(env,"qc","live",capture,new AbortController().signal)).toMatchObject({status:"cancelled"});
      expect(send).not.toHaveBeenCalled();
      env.NEDARIM_DIRECT_CAPTURE_APPROVED="no";
      expect(await runDirectVoicePayment(env,"qc","live",capture,new AbortController().signal)).toMatchObject({status:"unavailable"});
      expect(send).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();}
  });
  it("does not retry or create another outstanding charge after a timeout",async()=>{
    const p=await (await call("/prepare",{customer_id:"qc",package_id:"qa",request_id:requestId}))!.json() as any;
    const provider=vi.fn(async()=>{throw Error("timeout");});
    expect(await (await call("/charge",{order_id:p.order_id,card,confirm_charge:true},true,provider as unknown as typeof fetch))!.json()).toMatchObject({state:"awaiting_settlement",provider_state:"unknown"});
    const p2=await (await call("/prepare",{customer_id:"qc",package_id:"qa",request_id:"c".repeat(32)}))!.json() as any;
    await expect(call("/charge",{order_id:p2.order_id,card,confirm_charge:true},true,provider as unknown as typeof fetch)).rejects.toThrow("another payment needs review");
    expect(provider).toHaveBeenCalledTimes(1);
  });
});
