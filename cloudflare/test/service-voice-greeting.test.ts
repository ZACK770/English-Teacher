import {afterEach, expect, it, vi} from "vitest";
import {ServiceChat} from "../src/service-chat";
import {SERVICE_VOICE_GREETING} from "../src/service-voice-conversation";
import type {Env} from "../src/env";

vi.mock("../src/gemini-budget",()=>({acquireGeminiBudget:async()=>async()=>{}}));
afterEach(()=>{ vi.unstubAllGlobals(); });

const response=(text:string)=>Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text}]}}]});
function chat(ai?:unknown) {
  return new ServiceChat({GEMINI_API_KEY:"synthetic",AI:ai} as Env,
    async()=>({plans:[],phoneCheckout:true}),new AbortController().signal);
}

it("removes a repeated spoken welcome and remembers only the useful answer",async()=>{
  const answer="לשיעור אנגלית הקישו אחת בתפריט הראשי.";
  const request=vi.fn().mockResolvedValueOnce(response(SERVICE_VOICE_GREETING+" "+answer))
    .mockResolvedValueOnce(response("שלום! "+answer));
  vi.stubGlobal("fetch",request);
  const c=chat();
  expect((await c.respond("איך מתחילים שיעור?")).text).toBe(answer);
  expect((await c.respond("עוד פעם בבקשה")).text).toBe(answer);
  expect(request).toHaveBeenCalledOnce();
  await c.respond("ואחר כך?");
  const payload=JSON.parse(request.mock.calls[1][1].body);
  expect(payload.systemInstruction.parts[0].text).toContain("ברכת הפתיחה כבר הושמעה");
  expect(payload.contents[1].parts[0].text).toBe(answer);
});

it("keeps the conversation open if the model only repeated the welcome",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(response(SERVICE_VOICE_GREETING)));
  expect(await chat().respond("שלום")).toEqual({text:"אני מקשיב. מה השאלה?"});
});

it("never passes an outage to the free-form backup model",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(null,{status:503})));
  const run=vi.fn().mockResolvedValue({response:"שלום שוב! איך אפשר לעזור לך היום? באיזה שלב נתקעתם?"});
  expect((await chat({run}).respond("משהו לא עובד")).text).toContain("להשארת הודעה");
  expect(run).not.toHaveBeenCalled();
});

it("preserves ordinary questions and does not bypass safety checks",async()=>{
  const answer="באיזה שלב נתקעתם?";
  vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(response(answer)).mockResolvedValueOnce(response("שלום, ביטלתי את המנוי.")));
  const c=chat();
  expect((await c.respond("יש לי תקלה")).text).toBe(answer);
  expect((await c.respond("ומה עם הביטול?")).text).toContain("להשארת הודעה");
});
