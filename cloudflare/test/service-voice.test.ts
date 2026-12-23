import {ServiceMinutes} from "../src/service-minutes";
import {googleOnlyIvr} from "../src/speakcall-google-ivr";
import { menuRecording } from "./menu-recording-fixture";
import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {URL as FileURL} from "node:url";
import {BusinessStore} from "../src/business";
import {type Env,settings} from "../src/env";
import {CH14_OWNER_PHONE,handleCallback} from "../src/pbx";
import {consumeServiceVoiceAdmission} from "../src/service-voice-admission";
import {ServiceVoiceConversation} from "../src/service-voice-conversation";
import {ServiceVoiceSession} from "../src/service-voice-session";
import {BasicTranslator} from "../src/basic";
import {schoolFaqCatalog} from "../src/school-faq";
import {PRICING_PACKAGES} from "../../src/pricing";
import {recordServiceIntake} from "../src/service-intake";
import {parseStartFrame} from "../src/technoline";
import {enqueueVoicemail,processVoicemail} from "../src/voicemails";

class DB {
 sql=new DatabaseSync(":memory:");
 constructor(){for(const n of readdirSync(new FileURL("../migrations/",import.meta.url)).filter(n=>n.endsWith(".sql")).sort())this.sql.exec(readFileSync(new FileURL("../migrations/"+n,import.meta.url),"utf8"));}
 prepare(q:string){let args:any[]=[];const s={bind:(...a:any[])=>{args=a;return s},first:async(column?:string)=>{const row=this.sql.prepare(q).get(...args);return (column?row?.[column]:row)??null;},all:async()=>({results:this.sql.prepare(q).all(...args)}),run:async()=>({success:true,meta:{changes:Number(this.sql.prepare(q).run(...args).changes)}})};return s;}
 async batch(queries:any[]){this.sql.exec("BEGIN");try{const rows=[];for(const q of queries)rows.push(await q.all());this.sql.exec("COMMIT");return rows;}catch(e){this.sql.exec("ROLLBACK");throw e;}}
}
let db:DB,env:Env,b:BusinessStore;
const phone="0500000001";
const rows=PRICING_PACKAGES.map(p=>p.id==="school-step"?{...p,minutes:180,monthly_minutes:180}:p);
const faq=async()=>schoolFaqCatalog(rows,true,true);
beforeEach(async()=>{db=new DB();env={DB:db as unknown as D1Database,AI:{run:vi.fn(async()=>({text:"חזרה לתפריט"}))} as any,GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic",TLIVR_PROJECT_ENABLED:"true",TLIVR_CALLBACK_SECRET:"cb",TLIVR_SYSTEM_PHONE:"0765673575",TLIVR_PROJECT_PATH:"/",TLIVR_ROUTER_CHANNEL:"router-synthetic",SALES_MENU_MODE:"single",BUYER_NATIVE_REENTRY:"on",NEDARIM_PHONE_ENABLED:"true",NEDARIM_PHONE_TERMINAL:"synthetic",NEDARIM_MOSAD_ID:"7019554",NEDARIM_API_VALID:"synthetic",NEDARIM_API_KEY:"synthetic",NEDARIM_WEBHOOK_SECRET:"synthetic"} as Env;b=new BusinessStore(env.DB);await b.save("customers",{name:"Synthetic",phone},"service-owner");for(const row of rows)await b.save("packages",{...await b.record("packages",row.id),...row,phone_enabled:true},row.id);});
afterEach(()=>{vi.restoreAllMocks();db.sql.close();});
const callback=(route:string,callId:string,params:Record<string,string>={})=>{
 const q=new URLSearchParams({key:"cb",PBXnum:"0765673575",PBXextensionPath:route==="sales"?"/3":route==="service"?"/4":"/1",PBXphone:phone,PBXcallId:callId,...params});
 return handleCallback(new Request("https://example.test/v1/technoline/ivr/"+route+"?"+q),env,settings(env),route);
};
const callFrame=(callId:string,caller=phone)=>parseStartFrame(JSON.stringify({type:"start",token:"router-synthetic",format:"pcm16;rate=8000;ch=1",callId,caller}),"router-synthetic");
const count=(t:string)=>Number(db.sql.prepare(`SELECT COUNT(*) n FROM ${t}`).get()?.n);

describe("dedicated inbound information and service admission",()=>{
 it("uses current /3→6→fresh FAQ→4→/7 and one-time admission with caller binding; no order or quota",async()=>{
  expect(await callback("sales","info")).toMatchObject({name:"isaacBuyerPackage",enabledKeys:expect.stringContaining("6")});
  expect(await callback("sales","info",{isaacBuyerPackage:"6"})).toMatchObject({goTo:"/3/8"});
  expect(await callback("sales","info",{PBXextensionPath:"/3/8"})).toMatchObject({name:"isaacBuyerFaq",enabledKeys:"0,1,2,3,4"});
  expect(await callback("sales","info",{PBXextensionPath:"/3/8",isaacBuyerFaq:"4"})).toMatchObject({type:"goTo",goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("info","0500000002"))).toMatchObject({kind:"denied"});
  const good=await consumeServiceVoiceAdmission(env,callFrame("info")); expect(good).toMatchObject({kind:"accepted",admission:{source:"sales"}});
  expect(await consumeServiceVoiceAdmission(env,callFrame("info"))).toMatchObject({kind:"denied"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("ordinary"))).toEqual({kind:"none"});
  expect(count("payment_orders")).toBe(0);expect(count("usage_allocations")).toBe(0);
 });
 it("offers current FAQ voice on /3 and rejects retired direct voice callback names",async()=>{
  const menu=await callback("sales","direct");expect(menu.enabledKeys).toBe("0,1,2,3,4,5,6,7");
  expect(await callback("sales","direct",{isaacSinglePackage:"6"})).toMatchObject({name:"isaacBuyerPackage"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("direct"))).toEqual({kind:"none"});
  expect(await callback("sales","direct",{isaacBuyerPackage:"6"})).toMatchObject({goTo:"/3/8"});
  expect(await callback("sales","direct",{PBXextensionPath:"/3/8"})).toMatchObject({name:"isaacBuyerFaq"});
  expect(await callback("sales","direct",{PBXextensionPath:"/3/8",isaacBuyerFaq:"4"})).toMatchObject({type:"goTo",goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("direct"))).toMatchObject({kind:"accepted",admission:{source:"sales"}});
  env.NEDARIM_PHONE_ENABLED="false";expect(await callback("sales","offline")).toMatchObject({name:"isaacBuyerPackage",enabledKeys:"0,6,7"});
  expect(await callback("sales","offline",{isaacPayExit:"6"})).toMatchObject({goTo:"/4"});
 });
 it("routes the same owner call to Channel 14 after a consumed voice FAQ",async()=>{
  const callId="faq-to-channel14", owner={PBXphone:CH14_OWNER_PHONE};
  env.CH14_RELAY_URL="https://relay.example/ch14";
  db.sql.prepare("INSERT OR REPLACE INTO bots (id,label,role,enabled,phone_enabled,web_enabled,active_version,created_at,updated_at) VALUES ('voice-navigator','Channel 14','custom',1,1,0,1,'2026-12-08','2026-12-08')").run();
  await callback("sales",callId,owner);
  await callback("sales",callId,{...owner,isaacBuyerPackage:"6"});
  await callback("sales",callId,{...owner,PBXextensionPath:"/3/8"});
  expect(await callback("sales",callId,{...owner,PBXextensionPath:"/3/8",isaacBuyerFaq:"4"})).toMatchObject({goTo:"/7"});
  const start=callFrame(callId,CH14_OWNER_PHONE);
  expect(await consumeServiceVoiceAdmission(env,start)).toMatchObject({kind:"accepted"});
  expect(await consumeServiceVoiceAdmission(env,start)).toMatchObject({kind:"denied"});
  expect(await callback("channel14-live",callId,{...owner,PBXextensionPath:"/0/5"})).toMatchObject({goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,start)).toEqual({kind:"none"});
  expect(await b.loadContext(callId)).toMatchObject({selected_bot:"voice-navigator"});
 });
 it("replaces stale welcome and personal recordings with exact approved recordings; quota recording stays safe",async()=>{
  await b.putSetting("ivr-copy",{welcome:"ברוכים הבאים לספיקול. פשוט לדבר. לכניסה לשיעור הקישו 1. לאזור האישי הקישו 2.",options:"לבחירת מורה הקישו 1. לבחירת סוג השיעור 2. לחבילות ותשלום 3. להשארת הודעה 4. לחזרה 0.",quota:"יתרת השימוש הסתיימה. לרכישת חבילה הקישו 1. ללמידה הקישו 2. לחזרה הקישו 0."});
  const main=await callback("main","map-main",{PBXextensionPath:"/"});expect(main.enabledKeys).toBe("1,2,3,4");expect(main.files).toEqual([menuRecording("ivr-approved-root", "https://example.test")]);
  const opts=await callback("options","map-options",{PBXextensionPath:"/2"});expect(opts.enabledKeys).toBe("0,1,2,3,4,5");expect(opts.files).toEqual([menuRecording("ivr-approved-personal", "https://example.test")]);
  const quota=await callback("quota","map-quota",{PBXextensionPath:"/88"});expect(quota.enabledKeys).toBe("0,1,4");expect(quota.files).toEqual([menuRecording("ivr-quota-no-lesson", "https://example.test")]);
  expect(await callback("quota","map-quota",{PBXextensionPath:"/88",isaacQuota:"4"})).toMatchObject({goTo:"/4"});
  expect(await callback("quota","map-quota",{PBXextensionPath:"/88",isaacQuota:"2"})).toMatchObject({type:"simpleMenu",enabledKeys:"0,1,4"});
 });
 it("renders the /4 information prompt through Google and never falls back to the outdated case-filing recording",async()=>{
  const live=(id:string)=>handleCallback(new Request("https://example.test/v1/technoline/ivr/service?key=cb&PBXnum=0765673575&PBXextensionPath=/4&PBXphone="+phone+"&PBXcallId="+id),env,settings(env),"service",undefined,googleOnlyIvr);
  const speak=vi.spyOn(BasicTranslator.prototype,"speak").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(new Uint8Array(640).fill(2));
  expect(await live("audio-down")).toMatchObject({type:"goTo",goTo:"/4/1"});
  const result=await live("audio-up");
  expect(result).toMatchObject({name:"isaacServiceMode",enabledKeys:"0,1,2",files:[{fileLink:expect.stringContaining("/fixed-google/")}]});
  expect(speak).toHaveBeenCalledWith("להשארת הודעה, הקישו אחת. למידע בשיחה עם נציג שירות וירטואלי, הקישו שתיים. לתפריט הראשי, הקישו אפס.","he-IL","Chirp3-HD-Charon",false);
  expect(await callback("service","audio-up",{isaacServiceMode:"0"})).toMatchObject({type:"goTo",goTo:"/"});
 });
 it("retains existing voicemail recording at /4 and provides service conversation on key 2",async()=>{
  expect(await callback("service","vm")).toMatchObject({name:"isaacServiceMode",enabledKeys:"0,1,2",files:[{text:"להשארת הודעה, הקישו אחת. למידע בשיחה עם נציג שירות וירטואלי, הקישו שתיים. לתפריט הראשי, הקישו אפס."}]});
  await b.saveContext("failed-rep",{service_voice_failed:true});
  expect(await callback("service","failed-rep")).toMatchObject({type:"record",name:"isaacMessage"});
  expect(await callback("service","vm",{isaacServiceMode:"1"})).toMatchObject({type:"record",name:"isaacMessage"});
  expect(await callback("service","forged",{isaacServiceMode:"2"})).toMatchObject({name:"isaacServiceMode"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("forged"))).toEqual({kind:"none"});
  const offer = await callback("service","talk");
  expect(offer).toMatchObject({name:"isaacServiceMode"});
  const providerParams:Record<string,string> = {[offer.name]:"2"};
  for (const key of offer.removeParams ?? []) delete providerParams[key];
  expect(providerParams).toEqual({isaacServiceMode:"2"});
  expect(await callback("service","talk",providerParams)).toMatchObject({type:"goTo",goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("talk"))).toMatchObject({kind:"accepted",admission:{source:"service"}});
 });
 it("offers only message and back after two visits and never converts a stale 2 into voicemail or a lesson",async()=>{
  const id="twice";
  for(const runs of [1,2]){
   expect(await callback("service",id)).toMatchObject({enabledKeys:"0,1,2"});
   expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({goTo:"/7"});
   expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"accepted",admission:{runs}});
  }
  const limited={name:"isaacServiceMode",enabledKeys:"0,1",files:[{text:"השיחה עם הנציג הווירטואלי אינה זמינה כרגע. להשארת הודעה, הקישו אחת. לתפריט הראשי, הקישו אפס."}]};
  expect(await callback("service",id)).toMatchObject(limited);
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject(limited);
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"denied"});
  expect(await callback("service",id,{isaacServiceMode:"0"})).toMatchObject({goTo:"/"});
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject(limited);
  expect(await callback("service",id,{isaacServiceMode:"1"})).toMatchObject({type:"record",name:"isaacMessage"});
  expect(await callback("service",id,{PBXextensionPath:"/4/2"})).toMatchObject({goTo:"/4/1"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"denied"});
  expect(count("usage_allocations")).toBe(0);
 });
 it("shares the visit limit with sales, even after the service ticket is cleared",async()=>{
  const id="cross-menu";
  await callback("sales",id);
  await callback("sales",id,{isaacBuyerPackage:"6"});
  await callback("sales",id,{PBXextensionPath:"/3/8"});
  expect(await callback("sales",id,{PBXextensionPath:"/3/8",isaacBuyerFaq:"4"})).toMatchObject({goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"accepted",admission:{source:"sales",runs:1}});
  await callback("service",id);
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"accepted",admission:{source:"service",runs:2}});
  const {clearServiceVoiceAdmission}=await import("../src/service-voice-admission");
  await clearServiceVoiceAdmission(env,id);
  const limited=await callback("service",id);
  expect(limited).toMatchObject({name:"isaacServiceMode",enabledKeys:"0,1"});
  const speak=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(640).fill(2));
  const rendered=await googleOnlyIvr(limited,env,{...settings(env),publicBaseUrl:"https://example.test"},"/4",true);
  expect(rendered).toMatchObject({enabledKeys:"0,1",files:[{fileLink:expect.stringContaining("/fixed-google/")}]});
  expect(speak).toHaveBeenCalledWith(limited.files[0].text,"he-IL","Chirp3-HD-Charon",false);
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({enabledKeys:"0,1"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toEqual({kind:"none"});
 });
 it("requires a fresh displayed 2 after back and after returning from the first visit",async()=>{
  const id="replay";
  await callback("service",id);
  expect(await callback("service",id,{isaacServiceMode:"0"})).toMatchObject({goTo:"/"});
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({name:"isaacServiceMode"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toEqual({kind:"none"});
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"accepted"});
  expect(await callback("service",id,{isaacServiceMode:"2"})).toMatchObject({name:"isaacServiceMode"});
  expect(await consumeServiceVoiceAdmission(env,callFrame(id))).toMatchObject({kind:"denied"});
 });
 it("admits a selection from native /4/2 and sends an unavailable representative to native voicemail",async()=>{
  const entry={PBXextensionPath:"/4/2"};
  expect(await callback("service","native-talk",entry)).toMatchObject({type:"goTo",goTo:"/7"});
  expect(await consumeServiceVoiceAdmission(env,callFrame("native-talk"))).toMatchObject({kind:"accepted",admission:{source:"service"}});
  await b.saveContext("native-failed",{service_voice_failed:true});
  expect(await callback("service","native-failed",entry)).toMatchObject({type:"goTo",goTo:"/4/1"});
  expect(await callback("service","native-ended",{...entry,PBXcallStatus:"HANGUP"})).toMatchObject({type:"hangup"});
 });
 it("retires old /33 and dedicated month advertisements without consuming cap or opening payment",async()=>{
    const {enableStartIntro} = await import("./start-intro-fixture");
    enableStartIntro(db.sql);
    expect(await callback("sales","old",{PBXextensionPath:"/33"})).toMatchObject({type:"goTo",goTo:"/3"});
    env.PHONE_PROMOTIONS="on";
    expect(await callback("offer-month","legacy-month",{PBXextensionPath:"/34"})).toMatchObject({type:"goTo",goTo:"/3"});
    expect(count("payment_orders")).toBe(0);expect(count("start_intro_quotes")).toBe(0);
  });
  it("does not grant a service admission without the menu and its explicit key sequence",async()=>{
    const result=await callback("sales","unbound",{isaacSalesFaq:"4"});
    expect(result.goTo).not.toBe("/7");expect(await consumeServiceVoiceAdmission(env,callFrame("unbound"))).toEqual({kind:"none"});
  });
 it("synthetic PCM provider conversation returns to /3 without creating lesson usage or progress",async()=>{
  await callback("sales","transport");await callback("sales","transport",{isaacBuyerPackage:"6"});await callback("sales","transport",{PBXextensionPath:"/3/8"});await callback("sales","transport",{PBXextensionPath:"/3/8",isaacBuyerFaq:"4"});
  const taken=await consumeServiceVoiceAdmission(env,callFrame("transport")); if(taken.kind!=="accepted")throw Error("admission missing");
  vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(320));
  const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const session=new ServiceVoiceSession(socket,env,settings(env),"synthetic-do",callFrame("transport"),taken.admission);
  const done=session.run("",null,true);
  await new Promise(r=>setTimeout(r,100));
  const voice=new Int16Array(3200);voice.fill(2000); session.receive(voice.buffer);session.receive(new Uint8Array(12800).buffer);
  await done;
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type:"transfer_extension",target:"/3"}));
  expect(count("usage_allocations")).toBe(0);expect(count("sessions")).toBe(0);expect(count("active_calls")).toBe(0);
 },5000);
 it.each([false,true])("uses Microsoft for the service menu and keeps a Whisper fallback (%s)",async fail=>{
  const id="service-microsoft";
  env.MICROSOFT_TRANSCRIPTION_MODE="service";
  env.OPENROUTER_TRANSCRIPTION_API_KEY="synthetic-test-key";
  await callback("service",id);await callback("service",id,{isaacServiceMode:"2"});
  const taken=await consumeServiceVoiceAdmission(env,callFrame(id));if(taken.kind!=="accepted")throw Error("admission missing");
  vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(320));
  const request=vi.spyOn(globalThis,"fetch").mockImplementation(async input=>{
    expect(String(input)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    return fail?new Response(null,{status:503}):Response.json({text:"חזרה לתפריט"});
  });
  const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const session=new ServiceVoiceSession(socket,env,settings(env),"synthetic-microsoft",callFrame(id),taken.admission);
  const done=session.run("",null,true);
  await new Promise(r=>setTimeout(r,100));
  const voice=new Int16Array(3200);voice.fill(2000);session.receive(voice.buffer);session.receive(new Uint8Array(12800).buffer);
  await done;
  expect(request).toHaveBeenCalledOnce();
  expect(env.AI!.run).toHaveBeenCalledTimes(fail?1:0);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type:"transfer_extension",target:"/4"}));
  expect(count("sessions")).toBe(0);
 },5000);
 it("asks the caller to repeat after a transient transcription failure instead of failing the call",async()=>{
  await callback("service","asr-retry");await callback("service","asr-retry",{isaacServiceMode:"2"});
  const taken=await consumeServiceVoiceAdmission(env,callFrame("asr-retry"));if(taken.kind!=="accepted")throw Error("admission missing");
  vi.mocked(env.AI!.run).mockRejectedValueOnce(new DOMException("timeout","TimeoutError")).mockResolvedValue({text:"חזרה לתפריט"} as any);
  const spoken:string[]=[];
  vi.spyOn(BasicTranslator.prototype,"speak").mockImplementation(async text=>{spoken.push(text);return new Uint8Array(320);});
  const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const session=new ServiceVoiceSession(socket,env,settings(env),"synthetic-asr",callFrame("asr-retry"),taken.admission);
  const done=session.run("",null,true);
  const voice=new Int16Array(3200);voice.fill(2000);
  await new Promise(r=>setTimeout(r,100));session.receive(voice.buffer);session.receive(new Uint8Array(12800).buffer);
  await vi.waitFor(()=>expect(spoken.some(t=>t.includes("לא שמעתי טוב"))).toBe(true));
  await new Promise(r=>setTimeout(r,50));session.receive(voice.buffer);session.receive(new Uint8Array(12800).buffer);
  await done;
  expect((await b.loadContext("asr-retry")).service_voice_failed).toBeUndefined();
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type:"transfer_extension",target:"/4"}));
 },5000);
  it("persists an explicit cancellation before interrupted spoken receipt and never self-cancels",async()=>{
    await callback("service","interrupt");await callback("service","interrupt",{isaacServiceMode:"2"});
    const taken=await consumeServiceVoiceAdmission(env,callFrame("interrupt"));if(taken.kind!=="accepted")throw Error("admission missing");
    vi.mocked(env.AI!.run).mockResolvedValue({text:"אני רוצה לבטל את המנוי"} as any);
    let active:ServiceVoiceSession;
    vi.spyOn(BasicTranslator.prototype,"speak").mockImplementation(async text=>{
      if(text.includes("בקשת הביטול נקלטה"))active.pbxClosed();
      return new Uint8Array(320);
    });
    const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
    active=new ServiceVoiceSession(socket,env,settings(env),"synthetic-disconnect",callFrame("interrupt"),taken.admission);
    const done=active.run("",null,true);
    await new Promise(r=>setTimeout(r,100));
    const voice=new Int16Array(3200);voice.fill(2000);active.receive(voice.buffer);active.receive(new Uint8Array(12800).buffer);
    await done;
    expect(Number(db.sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind='crm-care' AND json_extract(body,'$.service_kind')='cancel_request'").get()?.n)).toBe(1);
    expect(count("callback_requests")).toBe(0);expect(count("usage_allocations")).toBe(0);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("transfer_extension"));
  },5000);
});
describe("spoken FAQ and durable service intake",()=>{
 it("answers contextual plan questions and never invents an unavailable offer",async()=>{
  let enabled=true;const save=vi.fn(async()=>({id:"case",state:"open" as const,callbackQueued:false}));
  const c=new ServiceVoiceConversation(async()=>schoolFaqCatalog(rows,true,enabled),save,phone,"sales");
  expect((await c.respond("כמה עולה מנוי סטארט?")).text).toContain("25 שקלים");
  expect((await c.respond("וכמה דקות?")).text).toContain("180 דקות");
  enabled=false;expect((await c.respond("ומה אחרי חודש?")).text).toContain("59");
  expect((await c.respond("יש לכם מבצע?")).text).not.toContain("25 שקלים");
  expect((await c.respond("מה מזג האוויר?")).text).toContain("אין לי תשובה מאומתת");expect(save).not.toHaveBeenCalled();
 });
 it("records explicit cancellation immediately before optional reason even on interruption",async()=>{
  await b.identifyCall(phone,"cancel","ivr");const id=await b.customerForPhone(phone);if(!id)throw Error("missing caller");
  const c=new ServiceVoiceConversation(faq,input=>recordServiceIntake(env.DB,{...input,customerId:id,callId:"cancel"}),phone,"service");
  expect((await c.respond("אני רוצה לבטל את המנוי")).text).toContain("המנוי עדיין לא בוטל");
  expect(Number(db.sql.prepare("SELECT COUNT(*) n FROM console_records WHERE kind='crm-care'").get()?.n)).toBe(1);
  // No follow-up is required: the customer disconnects here, the case persists.
  expect(count("subscriptions")).toBe(0);expect(count("callback_requests")).toBe(0);
 });
 it("does not interpret negation, conditional questions or third-party cancellation/callback as consent",async()=>{
  const save=vi.fn(async()=>({id:"case",state:"open" as const,callbackQueued:false}));const c=new ServiceVoiceConversation(faq,save,phone,"service");
  for(const phrase of ["I don't want to cancel my subscription","Can I cancel my subscription?","אני לא מבקש לבטל את המנוי","אם אני רוצה לבטל את המנוי מה עושים","אני רוצה לבטל את המנוי של אבא שלי","I don't want a callback","לא צריך שיחה חוזרת","אפשר שיחה חוזרת?"]){await c.respond(phrase);expect(save,phrase).not.toHaveBeenCalled();}
 });
 it.each(["פנייה","פניה"])("persists a spoken %s immediately and keeps the separate no-callback instruction",async noun=>{
   const callId="intake-test",details="אני רוצה להשאיר "+noun+" לשירות. זאת פנייה לבדיקת הקו בלבד. אין צורך לחזור אליי.";
   await b.identifyCall(phone,callId,"ivr");
   const customerId=(await b.customerForPhone(phone))!;
   const c=new ServiceVoiceConversation(faq,input=>recordServiceIntake(env.DB,{...input,customerId,callId}),phone,"service");
   const reply=await c.respond(details);
   expect(reply.text).toContain("בקשת השירות נקלטה");
   expect(reply.text).toContain("לא נרשמה בקשת חזרה");
   const rows=db.sql.prepare("SELECT body FROM console_records WHERE kind='crm-care'").all().map(r=>JSON.parse(String(r.body)));
   expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({service_kind:"service",details});
   expect(count("callback_requests")).toBe(0);
 });
 it("opens only affirmative service requests, including natural ASR synonyms",async()=>{
   const save=vi.fn(async()=>({id:"case",state:"open" as const,callbackQueued:false}));
   for(const words of ["איך משאירים פנייה לשירות?", "האם אפשר לפתוח בקשת שירות?", "אני לא רוצה להשאיר פנייה לשירות", "אני רוצה להשאיר פנייה לשירות?", "אם אני רוצה לפתוח פניה לשירות מה עושים", "אני לא צריך עזרה", "אני רוצה לפתוח פניה אם יש צורך"]){
     await new ServiceVoiceConversation(faq,save,phone,"service").respond(words);expect(save,words).not.toHaveBeenCalled();
   }
   for(const words of ["אני מבקשת לפתוח פניה לשירות","אני רוצה להשאיר פנייה לשירות","אני מעוניינת לשלוח פנייה לשירות"]){
     await new ServiceVoiceConversation(faq,save,phone,"service").respond(words);expect(save).toHaveBeenLastCalledWith({kind:"service",details:words});
   }
 });
 it("withdraws only an explicit same-call retraction and reports the actual durable result",async()=>{
   const save=vi.fn(async()=>({id:"case",state:"open" as const,callbackQueued:false}));
   const withdraw=vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
   const c=new ServiceVoiceConversation(faq,save,phone,"service",undefined,undefined,withdraw);
   await c.respond("אני רוצה לבטל את המנוי");
   await c.respond("אני לא רוצה לבטל בגלל המחיר אלא בגלל השמע");
   expect(withdraw).not.toHaveBeenCalled();
   expect((await c.respond("חזרתי בי מבקשת הביטול")).text).toContain("לא הצלחתי לאמת");
   expect((await c.respond("אל תבטלו לי את המנוי")).text).toContain("נרשם שחזרתם בכם");
   expect((await c.respond("אני רוצה לבטל את המנוי")).text).toContain("לבקשה חדשה");
   expect(withdraw).toHaveBeenCalledTimes(2);
 });
 it("opens complaint, adds optional reason and requires exact callback number confirmation",async()=>{
  const save=vi.fn(async(input:any)=>({id:"case",state:"open" as const,callbackQueued:!!input.callback}));
  const withdraw=vi.fn(async()=>true);
  const c=new ServiceVoiceConversation(faq,save,phone,"service",undefined,withdraw);
  expect((await c.respond("יש לי תלונה")).text).toContain("התלונה נקלטה");
  await c.respond("השמע נקטע כל פעם");expect(save.mock.calls.at(-1)?.[0]).toMatchObject({kind:"complaint",details:"השמע נקטע כל פעם"});
  await c.respond("תחזרו אליי למספר אחר");await c.respond("0520000000");expect(save.mock.calls.some(([v])=>v.callback)).toBe(false);
  expect((await c.respond("כן")).text).toContain("נרשמה לצוות השירות");expect(save.mock.calls.at(-1)?.[0]).toMatchObject({callback:true,callbackPhone:"0520000000"});
  expect((await c.respond("אל תחזרו אליי")).text).toContain("בקשת החזרה בוטלה");expect(withdraw).toHaveBeenCalledTimes(1);
 });
});

describe("Microsoft voicemail transcription",()=>{
 it.each([false,true])("preserves the stored voicemail and selects the expected transcriber (%s)",async fail=>{
  env.MICROSOFT_TRANSCRIPTION_MODE="service";
  env.OPENROUTER_TRANSCRIPTION_API_KEY="synthetic-test-key";
  env.TLIVR_SYSTEM_API_KEY="synthetic-ivr-key";
  const store=vi.fn(async()=>({}));
  env.VOICEMAIL_AUDIO={put:store} as unknown as R2Bucket;
  const frame=new Uint8Array(417);
  frame.set([0xff,0xfb,0x90,0x00]);
  const request=vi.spyOn(globalThis,"fetch").mockImplementation(async (url,init)=>{
    if(new URL(String(url)).hostname==="api.tlivr.com")return new Response(frame,{headers:{"Content-Type":"audio/mpeg"}});
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(JSON.parse(String(init?.body))).toMatchObject({input_audio:{format:"mp3"},language:"he"});
    return fail?new Response(null,{status:503}):Response.json({text:"הודעה סינתטית"});
  });
  const id=await enqueueVoicemail(env,"synthetic-system","service-owner",phone,"synthetic-file","1");
  expect(id).toBeTruthy();
  await processVoicemail(env,id!);
  expect(store).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(2);
  expect(env.AI!.run).toHaveBeenCalledTimes(fail?1:0);
  expect(db.sql.prepare("SELECT status,audio_ready,transcript FROM ivr_voicemails WHERE id=?").get(id!)).toEqual({
    status:"ready",audio_ready:1,transcript:fail?"חזרה לתפריט":"הודעה סינתטית",
  });
 });
});

import { consumeTutorAdmission, issueTutorAdmission } from "../src/service-voice-admission";
it("requires a fresh same-caller menu transition for each shared lesson stream", async () => {
  const frame = callFrame("lesson");
  expect(await consumeTutorAdmission(env, frame)).toBe(false);
  await issueTutorAdmission(env, frame.callId, phone);
  expect(await consumeTutorAdmission(env, callFrame("other"))).toBe(false);
  expect(await consumeTutorAdmission(env, callFrame("lesson", CH14_OWNER_PHONE))).toBe(false);
  expect(await consumeTutorAdmission(env, frame)).toBe(true);
  expect(await consumeTutorAdmission(env, frame)).toBe(false);
  await issueTutorAdmission(env, frame.callId, phone);
  db.sql.exec("UPDATE console_records SET body=json_set(body,'$.expires',0) WHERE kind='tutor-admission'");
  expect(await consumeTutorAdmission(env, frame)).toBe(false);
});

it("answers real sales comparison and lowest price questions without opening a case",async()=>{
 const save=vi.fn();
 const c=new ServiceVoiceConversation(faq,save,phone,"sales");
 const all=(await c.respond("מה ההבדל בין החבילות?")).text;
 expect(all).toContain("מתחדשים");
 expect(all).toContain("1,490");
 expect(all).toContain("בסך הכול");
 const low=(await c.respond("מה החבילה הכי זולה?")).text;
 for(const word of ["סטארט","25","59","180","מתחדש"])expect(low).toContain(word);
 expect((await c.respond("וכמה דקות?")).text).toContain("180");
 const standard=new ServiceVoiceConversation(async()=>schoolFaqCatalog(rows,true,false),save,phone,"sales");
 expect((await standard.respond("מה החבילה הכי זולה")).text).not.toContain("25");
 expect(save).not.toHaveBeenCalled();
});

describe("authenticated service minutes",()=>{
 const id="service-minutes";
 async function prepare(){
  db.sql.exec("INSERT OR REPLACE INTO bots (id,label,role,enabled,phone_enabled,web_enabled,active_version,created_at,updated_at) VALUES ('isaac-basic','Teacher','teacher',1,1,1,1,'2026-12-08','2026-12-08')");
  await b.save("policies",{enabled:true,product:"school",trial_total_seconds:420,opening_seconds:240},"isaac-basic");
  await callback("service",id);
  await callback("service",id,{isaacServiceMode:"2"});
  const taken=await consumeServiceVoiceAdmission(env,callFrame(id));
  if(taken.kind!=="accepted")throw Error("missing admission");
  return {minutes:new ServiceMinutes(b,callFrame(id),taken.admission),admission:taken.admission};
 }
 const question="כמה דקות נשארו לי?";
 const usage=(call:string,product:string,seconds:number,receipt:string|null=null,pending=false)=>
  db.sql.prepare("INSERT INTO usage_allocations VALUES(?,'service-owner',?,?,?,?,?)").run(call,product,receipt,seconds,pending?null:seconds,new Date().toISOString());
 it("reports only active primary-number grants and admits an exhausted caller through the lesson menu",async()=>{
  const {minutes,admission}=await prepare();
  usage("trial","school",420);
  const key="teacher-unmetered:"+admission.callerHash;
  const grant={customer_id:admission.customerId};
  await b.putSetting(key,grant);
  expect(await minutes.answer(question)).toContain("ללא מכסת דקות");
  expect(await minutes.answer(question)).toContain("לכל שיחה יש מגבלת זמן");
  const entry="granted-lesson";
  expect(await callback("school",entry)).toMatchObject({goTo:"/7"});
  expect(await consumeTutorAdmission(env,callFrame(entry))).toBe(true);
  const customer=await b.customerForCall(entry);
  expect(customer).toBe(admission.customerId);
  const {selected_bot}=await b.loadContext(entry);
  expect(await b.reserveCall(customer!,selected_bot,entry,600,"voice",false,phone))
    .toEqual({mode:"unrestricted",seconds:600});
  expect(count("sales_receipts")).toBe(0);
 });
 it("counts the shared opening and trial pool once, down to one usable second",async()=>{
  const {minutes}=await prepare();
  expect(await minutes.answer(question)).toContain("7 דקות");
  usage("opening","school-opening",231.133);
  expect(await minutes.answer("מה היתרה שלי")).toContain("3 דקות ו־8 שניות");
  usage("follow","school",187.867);
  expect(await minutes.answer(question)).toContain("שנייה אחת");
  usage("pending","school",0.01,null,true);
  expect(await minutes.answer(question)).toContain("הסתיים זמן הניסיון");
  db.sql.exec("UPDATE usage_allocations SET billed_seconds=188.867 WHERE call_id='follow'");
  const before=db.sql.prepare("SELECT total_changes() AS n").get();
  for(const text of ["אתם לא מסכימים לפתוח לי את השיעור אנגלית בשלוחה אחד","למה אתם לא מסכימים לפתוח לי את השיעור באנגלית בשלוחה אחת","מהטלפון השני כן אפשר, למה אני לא יכולה להיכנס לשלוחה אחד","למה זה נחסם אחרי כמה זמן","עוד פעם בבקשה"]){
   expect(await minutes.answer(text)).toMatch(/הסתיים זמן הניסיון.*שלוחה אחת/);
  }
  expect(db.sql.prepare("SELECT total_changes() AS n").get()).toEqual(before);
 });
 it("counts only current school receipts, including outstanding reservations, ahead of free access",async()=>{
  const {minutes}=await prepare();
  for(const key of ["valid","expired","reversed","future","translator","other"]){
   db.sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at,valid_from,payment_reversed_at) VALUES (?,?,'school-pace',?,?,119,0,12,?,'2020-01-01',?,?)")
    .run(key,key==="other"?"other":"service-owner",key==="translator"?key:"school",key,key==="expired"?"2021":"2999",key==="future"?"2900":"2020",key==="reversed"?"2021":null);
  }
  usage("allocated","school",60,"valid",true);
  usage("billed","school",75,"valid");
  expect(await minutes.answer(question)).toContain("9 דקות ו־45 שניות בחבילה");
  expect(await minutes.answer("למה שלוחה 1 לא עובדת")).toContain("אם שלוחה אחת עדיין");
 });
 it("does not reveal other numbers, or guess on identity changes, stale calls and read failures",async()=>{
  const {minutes,admission}=await prepare();
  const lookup=vi.spyOn(b,"schoolTimeLeft");
  for(const text of ["כמה דקות נשארו במספר אחר","מה היתרה של אחי","כמה זמן נשאר למספר 0500000002"])expect(await minutes.answer(text)).toContain("רק");
  for(const text of ["כמה דקות במנוי סטארט","איך מתחילים שיעור","הדקות נצברות?"])expect(await minutes.answer(text)).toBeUndefined();
  for(const start of [callFrame(id,""),callFrame(id,"0500000002"),callFrame("other-call")])
   expect(await new ServiceMinutes(b,start,admission).answer(question)).toContain("לא הצלחתי");
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockRejectedValueOnce(Error("internal"));
  expect(await minutes.answer(question)).toContain("לא הצלחתי");
  db.sql.exec("DELETE FROM customer_phones");
  expect(await minutes.answer(question)).toContain("לא הצלחתי");
  expect(lookup).toHaveBeenCalledOnce();
 });
 it.each(["on","off"] as const)("speaks the balance before any model or CRM intake, service chat %s",async chat=>{
  const {admission}=await prepare();
  env.SERVICE_CHAT=chat;
  const speak=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(320));
  const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const session=new ServiceVoiceSession(socket,env,settings(env),"minutes-do",callFrame(id),admission);
  const done=session.run("",null,true);
  try{
   vi.mocked(env.AI!.run).mockResolvedValueOnce({text:question} as never);
   await vi.waitFor(()=>expect(speak).toHaveBeenCalledOnce());
   await new Promise(r=>setTimeout(r,50));
   session.receive(new Int16Array(3200).fill(2000).buffer);
   session.receive(new Uint8Array(12800).buffer);
   await vi.waitFor(()=>expect(speak.mock.calls[1]?.[0]).toContain("7 דקות"));
   expect(env.AI!.run).toHaveBeenCalledOnce();
   expect(count("usage_allocations")).toBe(0);
  }finally{session.pbxClosed();await done;}
 });
});
