import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {URL as FileURL} from "node:url";
import {afterEach,expect,it,vi} from "vitest";
import {BasicTranslator} from "../src/basic";
import {BusinessStore} from "../src/business";
import {settings,type Env} from "../src/env";
import {googleOnlyIvr,incomingGoogleDownload} from "../src/speakcall-google-ivr";

const env={} as Env;
const config={...settings(env),projectPath:"/",publicBaseUrl:"https://line.example"};
const input="לבחירת המורה רחל הקישו אחת.";
const serve=(r:Record<string,any>,path="/2",visible=true)=>googleOnlyIvr(r,env,config,path,visible);
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
it("delivers only the exact Google link for a reviewed menu and keeps its DTMF fields",async()=>{
  const result=await serve({type:"simpleMenu",name:"service",enabledKeys:"0,1,2",files:[{text:"להשארת הודעה, הקישו 1. לבירורים ולהשארת פנייה באמצעות נציג שירות וירטואלי, הקישו 2. לתפריט הראשי, הקישו 0."}]});
  expect(result).toMatchObject({type:"simpleMenu",name:"service",enabledKeys:"0,1,2",files:[{fileLink:expect.stringMatching(/ivr-approved-service-f89950a8a29e\.wav$/)}]});
  expect(result.files[0]).not.toHaveProperty("text");
});
it("renders a private dynamic menu to Google, allows retries, rejects changed bytes and expires the capability",async()=>{
  const say=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(640).fill(2));
  let actual!:Uint8Array;
  vi.spyOn(BusinessStore.prototype,"saveAudio").mockImplementation(async(_id,_hash,bytes)=>{actual=bytes;});
  vi.spyOn(BusinessStore.prototype,"getAudio").mockImplementation(async id=>({narration_id:id,text_hash:"",wav:actual}));
  const result=await serve({type:"simpleMenu",enabledKeys:"0,1",files:[{text:input}]});
  expect(say).toHaveBeenCalledWith(input,"he-IL","Chirp3-HD-Charon",false);
  const url=result.files[0].fileLink;expect(url).not.toContain("רחל");
  const [,id,hash]=url.match(/(scg-\d+-[a-f0-9]{32})\/([a-f0-9]{64})\.wav$/)!;
  for(const method of ["GET","HEAD"]){
    const res=await incomingGoogleDownload(new Request(url,{method}),env,id,hash);
    expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toContain("no-store");
  }
  await expect(incomingGoogleDownload(new Request(url),env,id,"a".repeat(64))).rejects.toThrow();
  vi.useFakeTimers();vi.setSystemTime(Date.now()+610000);
  await expect(incomingGoogleDownload(new Request(url),env,id,hash)).rejects.toThrow();
});
it("retains array command order and blocks any unverified or failed media before payment",async()=>{
  const say=vi.spyOn(BasicTranslator.prototype,"speak").mockRejectedValue(new Error("offline"));
  const go={type:"goTo",goTo:"/4"};
  for(const file of [{text:input},{fileId:"123"},{fileLink:"https://other.example/audio.wav"}]){
    expect(await serve([{type:"simpleMessage",files:[file]},{type:"creditCard"}])).toMatchObject(go);
  }
  expect(await serve({type:"simpleMenu",name:"isaacBuyerQuoteabcd",files:[{text:"מחיר חדש"}]})).toMatchObject(go);
  expect(say).toHaveBeenCalledTimes(1);
  expect(await serve({files:[{text:input}]},"/4")).toMatchObject({type:"goTo",goTo:"/4/1"});
  expect(await serve({files:[{text:input}]},"/4/1")).toEqual({type:"hangup"});
  expect(await serve({files:[{text:input}]},"/",false)).toEqual({type:"hangup"});
});

it("uses verified Google for hidden callers with no database or speech service",async()=>{
  const name="hidden_caller-84c1d772f23b.wav";
  expect(createHash("sha256").update(readFileSync(new FileURL("../../public/brand/phone/"+name,import.meta.url))).digest("hex")).toBe("757a088ff8df3d7cc7f9ca1c2120f1bdc14134c2a89941c50d81121d73130b51");
  expect(await serve({files:[{fileLink:"https://line.example/brand/phone/"+name}]},"/",false)).toMatchObject({files:[{fileLink:expect.stringContaining(name)}]});
});
it("preserves a finalized price menu and provider system-message recordings",async()=>{
  const link="https://line.example/v1/technoline/sales-audio/sales-google-"+"a".repeat(64)+"/"+"b".repeat(64)+"/1234567890/"+"c".repeat(64)+".wav";
  const prompt={fileLink:link,fileName:"verified"};
  const original={type:"simpleMenu",name:"isaacBuyerQuote123456",enabledKeys:"0,1",files:[prompt],systemMessages:{S3007:[prompt]}};
  expect(await serve(original,"/3")).toEqual(original);
});
