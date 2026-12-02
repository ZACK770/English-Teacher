import { TutorSession } from "../src/session";
import { AsyncQueue } from "../src/async";
import { buildSetupPayload } from "../src/prompt";
import { controlsFromSettings } from "../src/controls";
import { settings } from "../src/env";
import { describe,it,expect,vi } from "vitest";
import { DIRECT_VOICE_TOOL,digitText,explicitDirectTestRequest,affirmativeDirect,runDirectVoicePayment } from "../src/direct-voice-payment";
import type { Env } from "../src/env";
describe("direct payment voice QA",()=>{
  it("diverts private audio from the recorder and ordinary ASR queue",async()=>{
    const env={} as Env;
    const session=new TutorSession({send:vi.fn()} as unknown as WebSocket,env,settings(env),"owner") as any;
    const privateQueue=new AsyncQueue<Uint8Array>(x=>x.byteLength);
    session.privatePaymentAudio=privateQueue;
    const recorder={receive:vi.fn()};session.recorder=recorder;
    const bytes=new Uint8Array([1,2,3,4]);
    session.receive(bytes.buffer);
    expect(privateQueue.size).toBe(4);
    expect(session.input.size).toBe(0);
    expect(recorder.receive).not.toHaveBeenCalled();
    expect(await privateQueue.next()).toEqual(bytes);
  });
  it("does not advertise the direct tool in ordinary lessons",()=>{
    const env={} as Env,s=settings(env),c={...controlsFromSettings(false),phone_lesson:true,lesson:{topic:"everyday",level:"beginner",conversation_mode:"guided",correction_policy:"after_answer",learning_load:"light",closing_activity:"roleplay",grammar:[],vocabulary:[]} as any};
    const tools=(directVoiceTest:boolean)=>buildSetupPayload(c,"test","isaac-basic",s,{directVoiceTest}).setup.tools[0].functionDeclarations;
    expect(tools(false).some(t=>t.name==="direct_payment_test")).toBe(false);
    expect(tools(true).some(t=>t.name==="direct_payment_test")).toBe(true);
  });
  it("never exposes card fields in the teacher tool",()=>{expect(DIRECT_VOICE_TOOL.parameters.properties).toEqual({});});
  it("parses only exact numbers, not arbitrary recognizer text",()=>{
    expect(digitText("אחת שתיים שלוש ארבע",4)).toBe("1234");
    expect(digitText("12/29",4)).toBe("1229");
    expect(digitText("המספר הוא 1234",4)).toBeNull();
    expect(digitText("123456",4)).toBeNull();
    expect(affirmativeDirect("כן אבל לא עכשיו")).toBe(false);
    expect(affirmativeDirect("כן")).toBe(true);
    expect(explicitDirectTestRequest("אני רוצה בדיקת חיוב")).toBe(true);
    expect(explicitDirectTestRequest("לא רוצה לעשות בדיקת חיוב")).toBe(false);
    expect(explicitDirectTestRequest("I want a coffee")).toBe(false);
  });
  it.each([["הצלחה","simulation_accepted"],["סירוב","simulation_declined"],["תקלה","simulation_unknown"]] as const)("speaks through a synthetic direct test: %s",async(s,status)=>{
    const capture=vi.fn().mockResolvedValueOnce("כן").mockResolvedValueOnce(s);
    const result=await runDirectVoicePayment({} as Env,"qa","simulation",capture,new AbortController().signal);
    expect(result).toEqual({saved:true,status});
    expect(capture).toHaveBeenCalledTimes(2);
  });
  it("does not proceed without explicit consent",async()=>{
    const capture=vi.fn().mockResolvedValue("לא");
    expect(await runDirectVoicePayment({} as Env,"qa","simulation",capture,new AbortController().signal)).toEqual({saved:false,status:"cancelled"});
    expect(capture).toHaveBeenCalledTimes(1);
  });
});
