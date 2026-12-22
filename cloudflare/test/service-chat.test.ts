import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {Env} from "../src/env";
import {ServiceChat} from "../src/service-chat";
import {serviceGuide} from "../src/service-guide";
import {acquireGeminiBudget} from "../src/gemini-budget";
import {ServiceVoiceSession} from "../src/service-voice-session";
import {serviceBlue} from "../src/service-blue";
import {reserveBlue} from "../src/blue-slots";
import {ProgressStore} from "../src/progress";
import {BasicTranslator} from "../src/basic";
import type {SchoolFaq} from "../src/school-faq";

vi.mock("../src/gemini-budget", async importOriginal => ({
  ...await importOriginal<typeof import("../src/gemini-budget")>(),
  acquireGeminiBudget:vi.fn(),
}));
vi.mock("../src/blue-slots",()=>({reserveBlue:vi.fn()}));
vi.mock("../src/service-blue",()=>({serviceBlue:vi.fn()}));
const env={GEMINI_API_KEY:"synthetic",SERVICE_BLUE_TTS:"on",SERVICE_CHAT:"on"} as Env;
const faq:SchoolFaq={phoneCheckout:true,plans:[{name:"spoof",id:"school-step",billing:"monthly",price_ils:59,max_payments:1,minutes:180,validity_days:30}]};
const release=vi.fn(async()=>{});
const request=vi.fn();
const result=(text:string)=>Response.json({candidates:[{finishReason:"STOP",content:{parts:[{thought:true,text:"internal"},{text}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:20}});
const chat=(signal=new AbortController().signal)=>new ServiceChat(env,async()=>faq,signal);
beforeEach(()=>{
  vi.stubGlobal("fetch",request);
  vi.mocked(acquireGeminiBudget).mockResolvedValue(release);
});
afterEach(()=>{vi.restoreAllMocks();vi.resetAllMocks();vi.unstubAllGlobals();});

it("only includes public plans and verified promotions",()=>{
  const guide=serviceGuide({...faq,plans:[...faq.plans,{...faq.plans[0],id:"private",price_ils:888}]});
  expect(guide).toContain("סטארט");
  expect(guide).not.toMatch(/spoof|888|25 שקלים/);
  expect(serviceGuide({...faq,startIntroAvailable:true})).toContain("25 שקלים");
  expect(serviceGuide({...faq,phoneCheckout:false})).not.toContain("שלוש בתפריט הראשי");
});

it("answers freely from the service sheet with bounded masked history and metering",async()=>{
  const c=chat();
  const answer="באיזה שלב נתקעתם?";
  let turn=0;
  request.mockImplementation(async()=>result(turn++%2 ? answer : "מה ניסיתם לעשות?"));
  for(let i=0;i<6;i++)expect(await c.respond("אני לא מסתדר 0501234567 me@example.com")).toEqual({text:i%2 ? answer : "מה ניסיתם לעשות?"});
  const body=JSON.parse(request.mock.calls[5][1].body);
  expect(body.contents).toHaveLength(7);
  expect(body.systemInstruction.parts[0].text).toContain("ספיקול");
  expect(JSON.stringify(body)).not.toMatch(/internal|0501234567|me@example|synthetic/);
  expect(body.tools).toBeUndefined();
  expect(vi.mocked(acquireGeminiBudget).mock.calls[0][1]()).toBeCloseTo(0.00033,7);
  expect(release).toHaveBeenCalledTimes(6);
});

it("leaves service by voice even when budget is unavailable",async()=>{
  expect((await chat().respond("חזרה לתפריט!")).returnTo).toBe("service");
  expect((await chat().respond("חזרה לתפריט החבילות")).returnTo).toBe("sales");
  expect(acquireGeminiBudget).not.toHaveBeenCalled();
  vi.mocked(acquireGeminiBudget).mockRejectedValueOnce(Error());
  expect((await chat().respond("אפשר הסבר?")).text).toContain("להשארת הודעה");
  expect(request).not.toHaveBeenCalled();
});
it.each(["ביטלתי את המנוי","הפנייה נפתחה","נחזור אליכם","המנוי עולה 999 שקלים",""])("rejects an unsafe or empty response %s",async text=>{
  request.mockResolvedValueOnce(result(text));
  expect((await chat().respond("יש לי שאלה")).text).toContain("להשארת הודעה");
  expect(release).toHaveBeenCalledOnce();
});
it("releases the budget on disconnect",async()=>{
  const controller=new AbortController();
  request.mockImplementationOnce(async()=>{controller.abort();throw Error();});
  await expect(chat(controller.signal).respond("שלום")).rejects.toThrow();
  expect(release).toHaveBeenCalledOnce();
});
it.each([["service",true],["service",false],["sales",true]] as const)("isolates %s and pins off after failure or slot denial (slot %s)",async(source,slot)=>{
  vi.mocked(serviceBlue).mockResolvedValue(null);
  vi.mocked(reserveBlue).mockResolvedValue(slot);
  vi.spyOn(ProgressStore.prototype,"claimCall").mockResolvedValue(true);
  vi.spyOn(ProgressStore.prototype,"releaseCall").mockResolvedValue();
  const speak=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(320));
  const socket={send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const config={...env,AI:{run:vi.fn(async()=>({text:"חזרה לתפריט"}))}} as unknown as Env;
  const session=new ServiceVoiceSession(socket,config,{} as never,"synthetic",{callId:"fake",caller:""} as never,{source,base:"/"} as never);
  const run=session.run("",null,true);
  await vi.waitFor(()=>expect(speak).toHaveBeenCalledOnce());
  await new Promise(resolve=>setTimeout(resolve,40));
  session.receive(new Int16Array(3200).fill(2000).buffer);
  session.receive(new Uint8Array(12800).buffer);
  await run;
  expect(reserveBlue).toHaveBeenCalledTimes(1);
  expect(serviceBlue).toHaveBeenCalledTimes(slot?1:0);
  expect(speak).toHaveBeenCalledTimes(2);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type:"transfer_extension",target:source==="service"?"/4":"/3"}));
});
it("routes a provider outage once and keeps the next service turn on backup",async()=>{
  request.mockResolvedValueOnce(new Response(null,{status:503}));
  const ai={run:vi.fn().mockResolvedValue({response:"באזור האישי בוחרים מורה."})};
  const c=new ServiceChat({...env,AI:ai} as unknown as Env,async()=>faq,new AbortController().signal);
  expect((await c.respond("איך מתחילים שיעור באנגלית?")).text).toContain("הקישו אחת");
  expect((await c.respond("איך מחליפים מורה?")).text).toContain("באזור האישי");
  expect(request).toHaveBeenCalledOnce();
});
it("accepts menu key one written as a digit",async()=>{
  request.mockResolvedValueOnce(result("לשיעור הקישו 1."));
  expect((await chat().respond("איך מתחילים?")).text).toContain("הקישו 1");
});

it("uses local Daniel even for the recorded welcome while capacity is reserved",async()=>{
  const asset=vi.fn();
  const config={...env,ASSETS:{fetch:asset}} as unknown as Env;
  const socket={send:vi.fn()} as unknown as WebSocket;
  const session=new ServiceVoiceSession(socket,config,{} as never,"synthetic",{callId:"fake",caller:""} as never,{source:"service",base:"/"} as never);
  const {SERVICE_VOICE_GREETING}=await import("../src/service-voice-conversation");
  vi.mocked(serviceBlue).mockResolvedValue(new Uint8Array(320));
  const synth={speak:vi.fn()};
  Object.assign(session,{blueEnabled:true});
  await session["speak"](synth as never,SERVICE_VOICE_GREETING);
  expect(serviceBlue).toHaveBeenCalledOnce();
  expect(asset).not.toHaveBeenCalled();
  expect(synth.speak).not.toHaveBeenCalled();
  expect(socket.send).toHaveBeenCalledOnce();
});

it("uses the verified catalog for direct pricing comparisons before generation",async()=>{
 const c=chat();
 const result=await c.respond("מה החבילה הכי זולה?");
 expect(result.text).toContain("סטארט");
 expect(result.text).toContain("59");
 expect(result.text).not.toContain("spoof");
 expect(c.route).toBe("catalog");
 expect(request).not.toHaveBeenCalled();
});

it("explains key one without promising personal free access",async()=>{
 const c=chat();
 const a=await c.respond("אם אני נכנסת לשלוחה אחת זה בחינם?");
 expect(a.text).toContain("אם נשאר לכם זמן ניסיון");
 expect(request).not.toHaveBeenCalled();
});
it.each(["אֵין.","כן, אין","אין אין"])("does not speak or remember a hollow answer %s or pin a rejected completion",async response=>{
 const ai={run:vi.fn().mockResolvedValue({response})};
 const c=new ServiceChat({...env,AI:ai} as unknown as Env,async()=>faq,new AbortController().signal);
 request.mockResolvedValueOnce(result("אין.")).mockResolvedValueOnce(result("אפשר לבחור מורה באזור האישי."));
 expect((await c.respond("איך זה עובד?")).text).toContain("להשארת הודעה");
 expect((await c.respond("איך מחליפים מורה?")).text).toContain("באזור האישי");
 expect(JSON.parse(request.mock.calls[1][1].body).contents).toHaveLength(1);
});
it("never voices unverified outage responses and offers a clear exit",async()=>{
 const ai={run:vi.fn().mockResolvedValue({response:"אין לי גישה לחשבון."})};
 const c=new ServiceChat({...env,AI:ai} as unknown as Env,async()=>faq,new AbortController().signal);
 request.mockResolvedValueOnce(new Response(null,{status:503}));
 expect((await c.respond("יש לי מנוי?")).text).toContain("להשארת הודעה");
 expect(ai.run).not.toHaveBeenCalled();
 expect((await c.respond("סליחה?")).returnTo).toBe("service");
 expect(request).toHaveBeenCalledTimes(1);
});

it("answers the free lesson question after a rejected Gemini answer without a backup dialogue",async()=>{
 const ai={run:vi.fn().mockResolvedValue({response:"אין."})};
 const c=new ServiceChat({...env,AI:ai} as unknown as Env,async()=>faq,new AbortController().signal);
 request.mockResolvedValueOnce(result("החיוב בוצע")).mockResolvedValueOnce(result("באיזה שלב נתקעתם?"));
 expect((await c.respond("בדקתם את החשבון?")).text).toContain("להשארת הודעה");
 expect((await c.respond("אם נכנסים לשלוחה אחת האם זה בחינם")).text).toContain("אם נשאר לכם זמן ניסיון");
 expect((await c.respond("עוד פעם בבקשה")).text).toContain("אם נשאר לכם זמן ניסיון");
 expect((await c.respond("עכשיו יש לי בעיה")).text).toContain("באיזה שלב");
 expect(request).toHaveBeenCalledTimes(2);
 expect(ai.run).not.toHaveBeenCalled();
});
it.each([["","empty"],["אין.","fragment"],["החיוב בוצע","unverified"]])("reports only the rejection category for %s",async(answer,reason)=>{
 const c=chat();
 request.mockResolvedValueOnce(result(answer));
 await c.respond("אני צריכה עזרה");
 expect(c.route).toBe(reason+"_voicemail");
});
it("distinguishes a loop from an explicit repeat request",async()=>{
 const c=chat();
 request.mockImplementation(async()=>result("באיזה שלב נתקעתם?"));
 await c.respond("עזרה בבקשה");
 await c.respond("לא הבנתי");
 expect(c.route).toBe("duplicate_voicemail");
});
