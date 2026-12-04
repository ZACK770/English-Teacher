import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {URL as FileURL} from "node:url";
import {BasicTranslator} from "../src/basic";
import {BusinessStore} from "../src/business";
import {settings,sha256Hex,type Env} from "../src/env";
import * as preview from "../src/ivr-menu-preview";
import {wav} from "../src/audio";
import {buyerQuoteText, PaymentStore} from "../src/payments";
import {seedApprovedBuyerAudio} from "./buyer-audio-fixture";
import {PackageSchema} from "../src/business";
import {markPublicSalesMenu,publicPackageForSalesAudio,salesAudioChunks,withPublicSalesGoogleAudio} from "../src/sales-menu-audio";
import {enableStartIntro} from "./start-intro-fixture";
import worker from "../src/index";
import {processBuyerQuoteAudioWarmQueue} from "../src/buyer-quote-audio-admin";
import {buyerQuoteSpeech} from "../src/buyer-quote-speech";

class DB {
  sql=new DatabaseSync(":memory:");
  constructor(){for(const file of readdirSync(new FileURL("../migrations/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort())this.sql.exec(readFileSync(new FileURL("../migrations/"+file,import.meta.url),"utf8"));}
  prepare(query:string){
    let args:any[]=[];
    const statement={bind:(...values:any[])=>{args=values;return statement;},first:async()=>this.sql.prepare(query).get(...args)??null,
      all:async()=>({results:this.sql.prepare(query).all(...args),success:true}),run:async()=>({success:true,meta:{changes:Number(this.sql.prepare(query).run(...args).changes)}})};
    return statement;
  }
  async batch(statements:any[]){this.sql.exec("BEGIN");try{const result=[];for(const s of statements)result.push(await s.all());this.sql.exec("COMMIT");return result;}catch(e){this.sql.exec("ROLLBACK");throw e;}}
}
let db:DB,env:Env,b:BusinessStore;
let jobs:Promise<unknown>[],ctx:ExecutionContext;
const pcm=new Uint8Array(3200).fill(1);
beforeEach(async()=>{
  db=new DB();jobs=[];ctx={waitUntil:(p:Promise<unknown>)=>jobs.push(p)} as unknown as ExecutionContext;
  env={DB:db,TLIVR_CALLBACK_SECRET:"synthetic-callback-token",TLIVR_PROJECT_ENABLED:"true",TLIVR_SYSTEM_PHONE:"0765673575",TLIVR_PROJECT_PATH:"/",
    TLIVR_ROUTER_CHANNEL:"synthetic-router",PUBLIC_BASE_URL:"https://example.test",SALES_MENU_MODE:"single",SALES_GOOGLE_AUDIO_MODE:"on",
    NEDARIM_PHONE_ENABLED:"true",NEDARIM_PHONE_TERMINAL:"synthetic",NEDARIM_MOSAD_ID:"7019554",NEDARIM_API_KEY:"synthetic",NEDARIM_WEBHOOK_SECRET:"synthetic",GOOGLE_TTS_SERVICE_ACCOUNT_JSON:"synthetic"} as unknown as Env;
  b=new BusinessStore(env.DB);await b.save("customers",{name:"Synthetic caller account",phone:"0500000001"},"synthetic-customer");
  // Keep the prior explicitly approved/recorded route available for rollback
  // transport regression. The replacement buyer copy awaits owner's review.
  enableStartIntro(db.sql);
  db.sql.exec("UPDATE start_intro_policy SET enabled=0");
  vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(pcm);
  vi.spyOn(preview,"renderBuyerQuoteGemini").mockResolvedValue(pcm);
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();db.sql.close();});
const url=(call:string,params:Record<string,string>={})=>"https://example.test/v1/technoline/ivr/sales?"+new URLSearchParams({
  key:"synthetic-callback-token",PBXnum:env.TLIVR_SYSTEM_PHONE!,PBXextensionPath:"/3",PBXphone:"0500000001",PBXcallId:call,...params
});
async function callback(call:string,params:Record<string,string>={}){
  const response=await worker.fetch(new Request(url(call,params)),env,ctx);
  expect(response.status).toBe(200);
  return response.json() as Promise<Record<string,any>>;
}
const legacySystem=()=>{env.TLIVR_SYSTEM_PHONE="0760000001";};
const count=(table:string)=>Number(db.sql.prepare("SELECT COUNT(*) AS n FROM "+table).get()?.n);
const googleLink=(data:Record<string,any>)=>data.files?.find((f:Record<string,any>)=>f.fileLink?.includes("/sales-audio/"));
async function reviewVariants() {
  env.ADMIN_BEARER_SECRET="synthetic-owner-secret";
  const r=await worker.fetch(new Request("https://example.test/v1/admin/buyer-quote-audio",{headers:{Authorization:"Bearer synthetic-owner-secret"}}),env,ctx);
  return (await r.json() as any).variants as Record<string,any>[];
}
async function approve(v:Record<string,any>,wrong=false) {
  expect(v.ready).toBe(true);
  const [, , , , id, audioHash]=new URL(v.wav).pathname.split("/");
  await b.save("buyer-quote-audio-verified",{audio_sha256:wrong?"a".repeat(64):audioHash,text_hash:id.slice("sales-google-".length)},id);
}


describe("protected exact Google public sales audio",()=>{
  it("approved legacy HTTP /3 cold→warm→signed GET and HEAD, actual WAV bytes and unchanged keys",async()=>{
    legacySystem();
    const cold=await callback("cold");
    expect(cold.name).toBe("isaacSinglePackage");
    expect(cold.files[0].text).not.toContain("25 שקלים");
    expect(cold.files[0].text).toContain("59 שקלים");
    expect(cold.files[0].text).toContain("180 דקות");
    expect(cold.files[0].text).toContain("הקישו 1");
    expect(googleLink(cold)).toBeUndefined();
    expect(jobs.length).toBeGreaterThan(0);
    await Promise.all(jobs);
    const synth=vi.mocked(BasicTranslator.prototype.speak);
    expect(synth.mock.calls[0]).toEqual([cold.files[0].text,"he-IL","Chirp3-HD-Charon",false]);
    const warm=await callback("warm");
    expect(warm.enabledKeys).toBe(cold.enabledKeys);
    expect(warm.name).toBe(cold.name);
    const file=googleLink(warm);
    expect(file).toBeTruthy();
    expect(file.fileLink).not.toContain("Synthetic");
    expect(file.fileLink).not.toContain("0500000001");
    expect(file.fileLink).not.toContain("synthetic-customer");
    const get=await worker.fetch(new Request(file.fileLink),env,ctx);
    expect(get.status).toBe(200);
    expect(get.headers.get("Content-Type")).toBe("audio/wav");
    expect(get.headers.get("Cache-Control")).toBe("private, no-store");
    const bytes=new Uint8Array(await get.arrayBuffer());
    expect(String.fromCharCode(...bytes.subarray(0,4))).toBe("RIFF");
    expect(new DataView(bytes.buffer).getUint32(24,true)).toBe(8000);
    expect(bytes.subarray(44)).toEqual(pcm);
    const head=await worker.fetch(new Request(file.fileLink,{method:"HEAD"}),env,ctx);
    expect(head.status).toBe(200);expect((await head.arrayBuffer()).byteLength).toBe(0);
    const changed=file.fileLink.replace(/([a-f0-9])\.wav$/,(_match:string,c:string)=> (c==="a"?"b":"a")+".wav");
    expect((await worker.fetch(new Request(changed),env,ctx)).status).toBe(404);
    // IVR diagnostic records must not retain the signed media capability.
    const log=JSON.parse(String(db.sql.prepare("SELECT body FROM console_records WHERE kind='ivr-events' AND json_extract(body,'$.call_id')='warm'").get()?.body));
    expect(log.output.files[0]).toMatchObject({source:"cached-google-public-menu"});
    expect(JSON.stringify(log)).not.toContain("/sales-audio/");
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date(Date.now()+301000));
    expect((await worker.fetch(new Request(file.fileLink),env,ctx)).status).toBe(404);
    expect(count("payment_orders")).toBe(0);
    expect(count("usage_allocations")).toBe(0);
  });
  it("full sales and FAQ routes use the same exact current public menu rendering",async()=>{
    legacySystem();
    await callback("full");
    const full=await callback("full",{isaacSinglePackage:"9"});
    expect(full.name).toBe("isaacPackage");
    const text=full.files[0].text;
    expect(text).not.toContain("25 שקלים");expect(text).toContain("119 שקלים");expect(text).toContain("199 שקלים");expect(text).toContain("690 שקלים");expect(text).toContain("1490 שקלים");
    expect(text).toContain("הקישו 5");
    await Promise.all(jobs);
    const warmed=await callback("full",{isaacSinglePackage:"9"});
    expect(warmed.enabledKeys).toBe(full.enabledKeys);
    expect(googleLink(warmed)).toBeTruthy();
    await callback("faq");
    expect((await callback("faq",{isaacSinglePackage:"7"})).name).toBe("isaacSalesFaq");
    const faq=await callback("faq",{isaacSalesFaq:"1"});
    expect(faq.name).toBe("isaacSalesFaqBack");
    expect(faq.files[0].text).toContain("180 דקות");
    expect(faq.files[0].text).not.toContain("25 שקלים");
    await Promise.all(jobs);
    const faqWarm=await callback("faq",{isaacSalesFaq:"1"});
    expect(googleLink(faqWarm)).toBeTruthy();
    expect(faqWarm.enabledKeys).toBe(faq.enabledKeys);
    expect(count("payment_orders")).toBe(0);
  });
  it("long exact menu never truncates the last amount/key; same cache miss only renders once",async()=>{
    const text=Array.from({length:15},(_,i)=>"מסלול לימוד "+i+" עולה 119 שקלים כולל מע״מ. לבחירה הקישו "+(i+1)+".").join(" ");
    expect(text.length).toBeGreaterThan(600);
    const chunks=salesAudioChunks(text);
    expect(chunks.join(" ")).toBe(text);
    expect(chunks.every(c=>c.length<=450)).toBe(true);
    const make=()=>markPublicSalesMenu({type:"simpleMenu",name:"isaacPackage",enabledKeys:"0,1,2,3,4,5,9",files:[{text}]});
    const results=await Promise.all([withPublicSalesGoogleAudio(make(),env,settings(env),ctx),withPublicSalesGoogleAudio(make(),env,settings(env),ctx)]);
    expect(results.every(r=>r.files[0].text===text||r.files[0].fileLink?.includes("/sales-audio/"))).toBe(true);
    await Promise.all(jobs);
    expect(vi.mocked(BasicTranslator.prototype.speak).mock.calls.map(c=>c[0])).toEqual(chunks);
    const warm=await withPublicSalesGoogleAudio(make(),env,settings(env),ctx);
    expect(warm.files[0].fileLink).toContain("/sales-audio/");
    const differentKeys=markPublicSalesMenu({...make(),enabledKeys:"0,1,2,9"});
    expect((await withPublicSalesGoogleAudio(differentKeys,env,settings(env))).files[0].text).toBe(text);
  });
  it("private payment/outcome text, custom plans, unmarked inputs and outage never render; old links are preserved",async()=>{
    const privateText="פרטי חשבון פרטיים של לקוח";
    const before=jobs.length;
    const privateMenu=markPublicSalesMenu({type:"simpleMenu",name:"isaacPayConfirm",enabledKeys:"0,1",files:[{text:privateText}]});
    expect((await withPublicSalesGoogleAudio(privateMenu,env,settings(env),ctx)).files[0].text).toBe(privateText);
    expect((await withPublicSalesGoogleAudio({type:"simpleMenu",name:"isaacPackage",enabledKeys:"0,1",files:[{text:privateText}]},env,settings(env),ctx)).files[0].text).toBe(privateText);
    expect(publicPackageForSalesAudio({id:"school-step",product:"school",name:"אדם פרטי"})).toBe(false);
    expect(publicPackageForSalesAudio({id:"private-plan",product:"school",name:"סטארט"})).toBe(false);
    const fixed=markPublicSalesMenu({type:"simpleMenu",name:"isaacSalesFaq",enabledKeys:"0,1",files:[{fileLink:"https://example.test/reviewed.wav",fileName:"reviewed"}]});
    expect((await withPublicSalesGoogleAudio(fixed,env,settings(env),ctx)).files).toEqual(fixed.files);
    expect(jobs.length).toBe(before);
    vi.mocked(BasicTranslator.prototype.speak).mockRejectedValue(new Error("Google unavailable"));
    legacySystem();
    const cold=await callback("outage");
    await Promise.all(jobs);
    expect(count("narration_audio")).toBe(0);
    expect((await callback("still-outage")).files[0].text).toBe(cold.files[0].text);
  });
  it("SpeakCall promotion disabled still requires exact reviewed regular quote and fresh assent",async()=>{
    const main=await callback("offer-disabled");
    expect(main.name).toBe("isaacBuyerPackage");
    const missing=await callback("offer-disabled",{isaacBuyerPackage:"1"});
    expect(missing).toMatchObject({type:"goTo",goTo:"/4"});
    await Promise.all(jobs);
    const regular=(await reviewVariants()).find(v=>v.id==="school-step"&&v.amount===59)!;
    await approve(regular);
    await callback("regular-confirm");
    const quote=await callback("regular-confirm",{isaacBuyerPackage:"1"});
    expect(googleLink(quote)).toBeTruthy();
    expect(count("payment_orders")).toBe(0);
    expect(await callback("regular-confirm",{[quote.name]:"1"})).toMatchObject({type:"creditCard",sum:59});
  });
  it("a selected pre-cutover regular order cannot bypass fresh approved audio with legacy assent",async()=>{
    const store=new PaymentStore(b);
    await seedApprovedBuyerAudio(env);
    await store.create("older-selected","synthetic-customer","school-step",false,env);
    const q=await callback("older-selected",{isaacPayConfirm:"1"});
    expect(q.name).toMatch(/^isaacBuyerQuote/);
    expect(googleLink(q)).toBeTruthy();
    expect((await store.orderForCall("older-selected"))?.state).toBe("selected");
    expect((await callback("older-selected",{isaacPayConfirm:"1"})).name).toBe(q.name);
    expect(await callback("older-selected",{[q.name]:"1"})).toMatchObject({type:"creditCard",sum:59});
  });
  it("current buyer quote renders exact public audio, reused across fresh nonces, never an old quote",async()=>{
    enableStartIntro(db.sql);
    const next=await callback("buyer");
    expect(next).toMatchObject({name:"isaacBuyerPackage",enabledKeys:"0,1,2,3,4,5,6,7"});
    expect(next.files).toEqual([{fileLink:"https://example.test/brand/phone/ivr-approved-packages-b6c4a45d1263.wav",fileName:"ivr-approved-packages-b6c4a45d1263"}]);
    expect(googleLink(next)).toBeUndefined();
    const quote=await callback("buyer",{isaacBuyerPackage:"1"});
    expect(quote).toMatchObject({type:"goTo",goTo:"/4"});
    expect(count("payment_orders")).toBe(0);
    await Promise.all(jobs);
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls[0][2]).toContain("עשרים וחמישה שקלים");
    const introReview=(await reviewVariants()).find(v=>v.amount===25)!;
    await approve(introReview,true);
    await callback("buyer-unapproved");
    const unapproved=await callback("buyer-unapproved",{isaacBuyerPackage:"1"});
    expect(unapproved).toMatchObject({type:"goTo",goTo:"/4"});
    await approve(introReview);
    await callback("buyer-two");
    const repeat=await callback("buyer-two",{isaacBuyerPackage:"1"});
    expect(repeat.name).not.toBe(quote.name);
    const wav=googleLink(repeat);
    expect(wav).toBeTruthy();
    expect(wav.fileLink).not.toContain(repeat.name);
    expect(wav.fileLink).not.toContain("synthetic-customer");
    expect((await worker.fetch(new Request(wav.fileLink),env,ctx)).status).toBe(200);
    expect(count("payment_orders")).toBe(0);
    for(let i=0;i<50;i++){
      const c="cohort-"+i;
      db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)").run(c,"2026-12-03","2026-12-03");
      db.sql.prepare("INSERT INTO start_intro_quotes VALUES (?, ?, 1, 'paid', ?)").run("q-"+i,c,"2026-12-03");
    }
    await callback("buyer-three");
    const regular=await callback("buyer-three",{isaacBuyerPackage:"1"});
    expect(regular).toMatchObject({type:"goTo",goTo:"/4"});
    expect(count("payment_orders")).toBe(0);
    await Promise.all(jobs);
    await approve((await reviewVariants()).find(v=>v.amount===59)!);
    await callback("buyer-four");
    const regularWarm=await callback("buyer-four",{isaacBuyerPackage:"1"});
    expect(googleLink(regularWarm)).toBeTruthy();
    expect(googleLink(regularWarm).fileName).not.toBe(wav.fileName);
    expect(count("payment_orders")).toBe(0);
  });
  it("owner-only prewarms 6 current public price variants and reconfirm prompt without payment or customer action",async()=>{
    enableStartIntro(db.sql);env.ADMIN_BEARER_SECRET="synthetic-owner-secret";
    const admin=(method="GET",auth=true)=>worker.fetch(new Request("https://example.test/v1/admin/buyer-quote-audio",{method,
      headers:auth?{Authorization:"Bearer synthetic-owner-secret"}:{}
    }),env,ctx);
    expect((await admin("POST",false)).status).toBe(401);
    const closed=await (await admin()).json() as any;
    expect(closed.variants).toHaveLength(7);
    expect(closed.variants.every((v:any)=>!v.ready)).toBe(true);
    expect(jobs).toHaveLength(0);
    const queued=await (await admin("POST")).json() as any;
    expect(queued.variants).toHaveLength(7);
    await Promise.all(jobs);
    const ready=await (await admin()).json() as any;
    expect(ready.variants.every((v:any)=>v.ready&&v.model==="gemini-3.8-flash-tts"&&v.voice==="Charon")).toBe(true);
    expect(ready.variants.filter((v:any)=>v.amount!==undefined).map((v:any)=>v.amount)).toEqual([59,25,119,199,690,1490]);
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(7);
    await callback("before-review");
    expect(await callback("before-review",{isaacBuyerPackage:"4"})).toMatchObject({type:"goTo",goTo:"/4"});
    for(const v of ready.variants)await approve(v);
    await callback("prewarmed");const actual=await callback("prewarmed",{isaacBuyerPackage:"4"});
    expect(googleLink(actual)).toBeTruthy();
    const prewarmed=ready.variants.find((v:any)=>v.id==="school-foundations");
    expect(new URL(googleLink(actual).fileLink).pathname.split("/")[4]).toBe(new URL(prewarmed.wav).pathname.split("/")[4]);
    const bytes=new Uint8Array(await (await worker.fetch(new Request(googleLink(actual).fileLink),env,ctx)).arrayBuffer());
    expect(bytes.subarray(44)).toEqual(pcm);
    expect(count("payment_orders")).toBe(0);
    expect(count("start_intro_quotes")).toBe(0);
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(7);
    await callback("drift");
    const intro=await callback("drift",{isaacBuyerPackage:"1"});
    expect(googleLink(intro).fileLink).toContain("/sales-audio/");
    for(let i=0;i<50;i++){
      const c="occupied-"+i;
      db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)").run(c,"2026-12-03","2026-12-03");
      db.sql.prepare("INSERT INTO start_intro_quotes VALUES (?, ?, 1, 'paid', ?)").run("x-"+i,c,"2026-12-03");
    }
    const newQuote=await callback("drift",{[intro.name]:"1"});
    expect(newQuote.name).not.toBe(intro.name);
    expect(newQuote.files).toHaveLength(2);
    const assetId=(url:string)=>new URL(url).pathname.split("/")[4];
    expect(assetId(newQuote.files[0].fileLink)).toBe(assetId(ready.variants.find((v:any)=>v.id==="reconfirm").wav));
    expect(assetId(newQuote.files[1].fileLink)).toBe(assetId(ready.variants.find((v:any)=>v.amount===59).wav));
    expect((await callback("drift",{[intro.name]:"1"})).name).toBe(newQuote.name);
    expect(await callback("drift",{[newQuote.name]:"1"})).toMatchObject({type:"creditCard",sum:59});
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(7);
  });
  it("changed terms without reviewed warning cancels only a still-selected order and cannot issue a card",async()=>{
    enableStartIntro(db.sql);env.ADMIN_BEARER_SECRET="synthetic-owner-secret";
    await worker.fetch(new Request("https://example.test/v1/admin/buyer-quote-audio",{method:"POST",headers:{Authorization:"Bearer synthetic-owner-secret"}}),env,ctx);
    await Promise.all(jobs);
    for(const v of await reviewVariants())if(v.id!=="reconfirm")await approve(v);
    await callback("blocked-drift");
    const initial=await callback("blocked-drift",{isaacBuyerPackage:"1"});
    expect(googleLink(initial)).toBeTruthy();
    for(let i=0;i<50;i++){
      const c="blocked-drift-cap-"+i;
      db.sql.prepare("INSERT INTO customers(id,created_at,updated_at) VALUES (?,?,?)").run(c,"2026-12-03","2026-12-03");
      db.sql.prepare("INSERT INTO start_intro_quotes VALUES (?, ?, 1, 'paid', ?)").run("bd-"+i,c,"2026-12-03");
    }
    expect(await callback("blocked-drift",{[initial.name]:"1"})).toMatchObject({type:"goTo",goTo:"/4"});
    expect(db.sql.prepare("SELECT state,amount_agorot FROM payment_orders WHERE call_id='blocked-drift'").get()).toEqual({state:"cancelled",amount_agorot:5900});
    expect(await callback("blocked-drift",{[initial.name]:"1"})).not.toMatchObject({type:"creditCard"});
    expect(count("sales_receipts")).toBe(0);
  });
  it("renamed/private catalog package never enters the public quote render cache",async()=>{
    enableStartIntro(db.sql);
    await b.save("packages",{...await b.record("packages","school-pace"),name:"שם פרטי לא מאושר"},"school-pace");
    await callback("private");
    const quote=await callback("private",{isaacBuyerPackage:"2"});
    expect(quote).toMatchObject({type:"goTo",goTo:"/4"});
    await Promise.all(jobs);
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(0);
    expect(count("payment_orders")).toBe(0);
  });
  it("a changed catalog quote must not reuse the previous price recording",async()=>{
    enableStartIntro(db.sql);
    await callback("plan-before");
    const before=await callback("plan-before",{isaacBuyerPackage:"3"});
    await Promise.all(jobs);
    expect(before).toMatchObject({type:"goTo",goTo:"/4"});
    await b.save("packages",{...await b.record("packages","school-fluent"),price_ils:209},"school-fluent");
    await callback("plan-after");
    const after=await callback("plan-after",{isaacBuyerPackage:"3"});
    expect(after).toMatchObject({type:"goTo",goTo:"/4"});
    await Promise.all(jobs);
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls.map(c=>c[2])).toEqual([expect.stringContaining("מאה תשעים ותשעה שקלים"),expect.stringContaining("מאתיים ותשעה שקלים")]);
  });

  it("explicit private operations queue warms only the currently approved exact manifest",async()=>{
    enableStartIntro(db.sql);env.ADMIN_BEARER_SECRET="synthetic-owner-secret";
    const manifest=await (await worker.fetch(new Request("https://example.test/v1/admin/buyer-quote-audio",{
      headers:{Authorization:"Bearer synthetic-owner-secret"}
    }),env,ctx)).json() as any;
    const requested=(hash:string)=>b.save("buyer-quote-audio-warm-jobs",{state:"pending",manifest_sha256:hash,lease_until:0,attempts:0},"current-catalog-v3");
    await processBuyerQuoteAudioWarmQueue(env);
    expect(vi.mocked(preview.renderBuyerQuoteGemini)).not.toHaveBeenCalled();
    await requested("a".repeat(64));
    await processBuyerQuoteAudioWarmQueue(env);
    expect(await b.record("buyer-quote-audio-warm-jobs","current-catalog-v3")).toMatchObject({state:"failed",failure:"catalog_changed"});
    expect(vi.mocked(preview.renderBuyerQuoteGemini)).not.toHaveBeenCalled();
    await requested(manifest.manifest_sha256);
    await Promise.all([processBuyerQuoteAudioWarmQueue(env),processBuyerQuoteAudioWarmQueue(env)]);
    const warmed=await b.record("buyer-quote-audio-warm-jobs","current-catalog-v3");
    if(!warmed)throw new Error("Missing warm queue result");
    expect(warmed).toMatchObject({state:"ready",attempts:1,failure:""});
    expect(warmed.assets).toHaveLength(7);
    expect(warmed.assets.every((v:any)=>v.ready&&/^sales-google-[a-f0-9]{64}$/.test(v.cache_id)&&/^[a-f0-9]{64}$/.test(v.audio_sha256))).toBe(true);
    expect(JSON.stringify(warmed)).not.toContain("/sales-audio/");
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(7);
    expect(count("payment_orders")).toBe(0);
    expect(count("start_intro_quotes")).toBe(0);
  });

  it("speaks exact approved amounts, durations and minutes as words; unsupported decimals retain authoritative text",()=>{
    expect(buyerQuoteSpeech("180 דקות. 25 שקלים, 59 שקלים. כולל מע״מ.")).toBe("מאה ושמונים דקות. עשרים וחמישה שקלים, חמישים ותשעה שקלים. כולל מס ערך מוסף.");
    expect(buyerQuoteSpeech("200 דקות, 119 שקלים.")).toBe("מאתיים דקות, מאה ותשעה עשר שקלים.");
    expect(buyerQuoteSpeech("300 דקות, 199 שקלים.")).toBe("שלוש מאות דקות, מאה תשעים ותשעה שקלים.");
    expect(buyerQuoteSpeech("6 חודשים, 150 דקות, 690 שקלים, עד 6 תשלומים.")).toBe("שישה חודשים, מאה וחמישים דקות, שש מאות ותשעים שקלים, עד שישה תשלומים.");
    expect(buyerQuoteSpeech("12 חודשים, 1490 שקלים, עד 12 תשלומים.")).toBe("שנים עשר חודשים, אלף ארבע מאות ותשעים שקלים, עד שנים עשר תשלומים.");
    expect(buyerQuoteSpeech("59.50 שקלים")).toBeNull();
    expect(buyerQuoteSpeech("10000 שקלים")).toBeNull();
  });

  it("retains an independently approved prior Chirp quote and only stages the remaining variants",async()=>{
    enableStartIntro(db.sql);
    const p=PackageSchema.parse(await b.record("packages","school-fluent")),text=buyerQuoteText(p,p.price_ils);
    const hash=await sha256Hex(JSON.stringify(["sales-google-buyer-spoken-v2","Chirp3-HD-Charon","isaacBuyerQuote","0,1",text,buyerQuoteSpeech(text)]));
    const id="sales-google-"+hash,bytes=wav(pcm,8000);
    await b.saveAudio(id,hash,bytes);
    await b.save("buyer-quote-audio-verified",{text_hash:hash,audio_sha256:await sha256Hex(bytes)},id);
    await callback("approved-prior");
    const quote=await callback("approved-prior",{isaacBuyerPackage:"3"});
    expect(googleLink(quote).fileLink).toContain(id);
    expect(vi.mocked(preview.renderBuyerQuoteGemini)).not.toHaveBeenCalled();
    env.ADMIN_BEARER_SECRET="synthetic-owner-secret";
    const manifest=await (await worker.fetch(new Request("https://example.test/v1/admin/buyer-quote-audio",{headers:{Authorization:"Bearer synthetic-owner-secret"}}),env,ctx)).json() as any;
    await b.save("buyer-quote-audio-warm-jobs",{state:"pending",manifest_sha256:manifest.manifest_sha256,lease_until:0,attempts:0},"current-catalog-v3");
    await processBuyerQuoteAudioWarmQueue(env);
    const done=await b.record("buyer-quote-audio-warm-jobs","current-catalog-v3");
    expect(done?.state).toBe("ready");
    expect(done?.assets.find((v:any)=>v.id==="school-fluent")).toMatchObject({cache_id:id,model:"Google Cloud Chirp3-HD-Charon"});
    expect(vi.mocked(preview.renderBuyerQuoteGemini).mock.calls).toHaveLength(6);
  });

});
