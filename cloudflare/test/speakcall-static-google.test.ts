import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {URL as FileURL} from "node:url";
import {afterEach,expect,it,vi} from "vitest";
import {BasicTranslator} from "../src/basic";
import {BusinessStore} from "../src/business";
import {settings,type Env} from "../src/env";
import {fixedGoogleDownload,googleOnlyIvr} from "../src/speakcall-google-ivr";

const config={...settings({} as Env),projectPath:"/",publicBaseUrl:"https://line.example"};
const fixed="לא ניתן לאמת כרגע את מצב הגישה. לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס.";
afterEach(()=>vi.restoreAllMocks());

it("preserves caller-specific and conversational text verbatim with zero synthesis or storage",async()=>{
  const original={type:"simpleMenu",name:"isaacBotChoice",enabledKeys:"1",files:[{text:"לבחירת המורה רחל הקישו אחת."}]};
  const spy=vi.spyOn(BasicTranslator.prototype,"speak");
  expect(await googleOnlyIvr(original,{} as Env,config,"/2/1",true)).toEqual(original);
  expect(spy).not.toHaveBeenCalled();
});
it("serves the reviewed hidden-caller Google file without external dependencies",async()=>{
  const name="hidden_caller-84c1d772f23b.wav";
  expect(createHash("sha256").update(readFileSync(new FileURL("../../public/brand/phone/"+name,import.meta.url))).digest("hex")).toBe("757a088ff8df3d7cc7f9ca1c2120f1bdc14134c2a89941c50d81121d73130b51");
  const result=await googleOnlyIvr({type:"simpleMenu",name:"hiddenCallerEnd",files:[{fileLink:"https://line.example/brand/phone/"+name}]},{} as Env,config,"/",false);
  expect(result.files[0].fileLink).toContain(name);
});
it("renders an authored fixed script once, retains DTMF and verifies media on GET and HEAD",async()=>{
  let row:null|{narration_id:string;text_hash:string;wav:Uint8Array}=null;
  const db={prepare:()=>({bind:(id:string,hash:string,bytes:Uint8Array)=>({run:async()=>{row??={narration_id:id,text_hash:hash,wav:bytes};}})})};
  const env={DB:db} as unknown as Env;
  const say=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(640).fill(2));
  vi.spyOn(BusinessStore.prototype,"getAudio").mockImplementation(async()=>row);
  const original={type:"simpleMenu",enabledKeys:"0,4",files:[{text:fixed}]};
  const first=await googleOnlyIvr(original,env,config,"/88",true);
  expect(first.enabledKeys).toBe("0,4");expect(first.files[0].text).toBeUndefined();
  expect(say).toHaveBeenCalledWith(fixed,"he-IL","Chirp3-HD-Charon",false);
  expect(await googleOnlyIvr(original,env,config,"/88",true)).toEqual(first);
  expect(say).toHaveBeenCalledTimes(1);
  const [,a,b]=first.files[0].fileLink.match(/fixed-google\/([a-f0-9]{64})\/([a-f0-9]{64})\.wav$/);
  for(const method of ["GET","HEAD"])expect((await fixedGoogleDownload(new Request("https://line.example",{method}),env,a,b)).status).toBe(200);
  await expect(fixedGoogleDownload(new Request("https://line.example"),env,a,"d".repeat(64))).rejects.toThrow();
});
it("never substitutes classic speech for a missing fixed recording, or edits a verified invoice quote",async()=>{
  const noGoogle=vi.spyOn(BasicTranslator.prototype,"speak").mockRejectedValue(new Error("unavailable"));
  vi.spyOn(BusinessStore.prototype,"getAudio").mockResolvedValue(null);
  const res=await googleOnlyIvr({type:"simpleMenu",files:[{text:fixed}]},{} as Env,config,"/88",true);
  expect(res).toMatchObject({type:"goTo",goTo:"/4"});
  const quote={type:"simpleMenu",name:"isaacBuyerQuoteaaaaaaaaaaaaaaaa",enabledKeys:"0,1",files:[{fileLink:"https://line.example/v1/technoline/sales-audio/signed.wav"}]};
  expect(await googleOnlyIvr(quote,{} as Env,config,"/3",true)).toEqual(quote);
  expect(noGoogle).toHaveBeenCalledTimes(1);
});
