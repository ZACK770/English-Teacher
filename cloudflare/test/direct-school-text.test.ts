import { describe, expect, it, vi } from "vitest";
import { CascadeLive } from "../src/cascade";
import { budgetedDirectGeminiReply, directGeminiInput, directGeminiReply, SCHOOL_DIRECT_MODEL, SCHOOL_DIRECT_BACKUP_MODEL } from "../src/gemini-direct-fallback";
import type { Env } from "../src/env";
import { assessSemanticDirect } from "../src/lesson-semantic-observer";

const config = { sonioxKey: "synthetic", openrouterKey: "exhausted-router", inworldKey: "synthetic", model: "google/"+SCHOOL_DIRECT_MODEL, voice: "Amos" };
const setup = { setup: { systemInstruction: { parts: [{text:"Teacher: answer the learner's question."}] }, tools: [{functionDeclarations:[{name:"save_intake",parameters:{type:"object",properties:{level:{type:"string"}}}}]}] } };
const signal = () => new AbortController().signal;
const result = (parts: unknown[]) => Response.json({ candidates: [{content:{parts}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:20,thoughtsTokenCount:0} });

async function turn(engine: CascadeLive, text = "איך מאייתים bicycle?") {
  const running = (engine as any).answer(text, signal());
  const events: any[] = [];
  for (;;) {
    const event = await engine.next(); events.push(event);
    if(event.type === "tool_call") engine.submitToolResult(event.calls[0], true);
    if (["closed","turn_complete","cascade_llm_unavailable"].includes(event.type)) break;
  }
  await running;
  return events;
}

describe("direct school Gemini text with unchanged cascade speech", () => {
  it("uses native tools exactly once, round-trips genuine provider parts, then speaks the answer without OpenRouter", async () => {
    const requests: {url:string,body:any}[] = [];
    const nativePart = {functionCall:{name:"save_intake",args:{level:"intermediate"}},thoughtSignature:"synthetic-provider-signature"};
    const provider = (async (url:string, init:RequestInit) => {
      const body=JSON.parse(String(init.body)); requests.push({url,body});
      if (url.includes("generativelanguage")) {
        const count = requests.filter(r=>r.url.includes("generativelanguage")).length;
        if (count===1) return result([nativePart]);
        expect(body.contents.some((m:any)=>m.role==="model"&&m.parts.some((p:any)=>p.thoughtSignature===nativePart.thoughtSignature))).toBe(true);
        expect(body.contents.some((m:any)=>m.role==="user"&&m.parts.some((p:any)=>p.functionResponse?.name==="save_intake"&&p.functionResponse.response.saved))).toBe(true);
        return result([{text:"Bicycle. B, I, C, Y, C, L, E."}]);
      }
      if (url.includes("api.inworld.ai")) return new Response('{"result":{"audioContent":"AQACAA=="}}\n');
      throw Error("Unexpected provider");
    }) as typeof fetch;
    const directReply=(input:any,s:AbortSignal,backup:boolean)=>directGeminiReply("synthetic-key",backup?SCHOOL_DIRECT_BACKUP_MODEL:SCHOOL_DIRECT_MODEL,input,s,()=>{},provider);
    const engine=new CascadeLive(config,setup,provider,undefined,undefined,undefined,{directReply,report:vi.fn()},{level:"beginner"});
    try {
      const events=await turn(engine);
      expect(events.filter(e=>e.type==="tool_call")).toHaveLength(1);
      expect(events.some(e=>e.type==="audio")).toBe(true);
      expect(events.at(-1)?.type).toBe("turn_complete");
      expect(requests.some(r=>r.url.includes("openrouter"))).toBe(false);
      expect(requests.filter(r=>r.url.includes("generativelanguage")).map(r=>r.url)).toEqual(Array(2).fill("https://generativelanguage.googleapis.com/v1beta/models/"+SCHOOL_DIRECT_MODEL+":generateContent"));
      expect(requests[0].body.generationConfig.thinkingConfig).toEqual({thinkingBudget:0});
      expect(requests.find(r=>r.url.includes("inworld"))?.body.text).toContain("Bicycle");
    } finally {engine.close();}
  });
  it("uses one Flash backup only on a Lite availability error; voice provider unchanged", async()=>{
    const models:string[]=[];
    const request=vi.fn(async (url:string)=>{
      if (url.includes("generativelanguage")) { models.push(url);return url.includes(SCHOOL_DIRECT_MODEL)?new Response(null,{status:503}):result([{text:"Bicycle: B I C Y C L E."}]); }
      if(url.includes("inworld"))return new Response('{"result":{"audioContent":"AQACAA=="}}\n');
      throw Error("Unexpected provider");
    }) as unknown as typeof fetch;
    const engine=new CascadeLive(config,setup,request,undefined,undefined,undefined,{directReply:(i,s,b)=>directGeminiReply("synthetic",b?SCHOOL_DIRECT_BACKUP_MODEL:SCHOOL_DIRECT_MODEL,i,s,()=>{},request),report:vi.fn()},{level:"beginner"});
    try {const events=await turn(engine);expect(models.map(x=>x.split("/").at(-1))).toEqual([SCHOOL_DIRECT_MODEL+":generateContent",SCHOOL_DIRECT_BACKUP_MODEL+":generateContent"]);expect(events.some(e=>e.type==="audio")).toBe(true);expect(events).toContainEqual(expect.objectContaining({type:"cascade_llm_diagnostic",httpStatus:503,attempt:"primary"}));}finally{engine.close();}
  });
  it.each([401,402,403,429])("does not retry a more expensive model after HTTP %s, or silently route via OpenRouter",async(status)=>{
    const direct=vi.fn(async()=>{throw Object.assign(new Error("gemini_direct_http"),{status});});
    const request=vi.fn() as unknown as typeof fetch;
    const engine=new CascadeLive(config,setup,request,undefined,undefined,undefined,{directReply:direct,reply:vi.fn(),report:vi.fn()},{level:"beginner"});
    try{const events=await turn(engine);expect(direct).toHaveBeenCalledTimes(1);expect(request).not.toHaveBeenCalled();expect(events.at(-1).type).toBe("cascade_llm_unavailable");expect(events).toContainEqual(expect.objectContaining({type:"cascade_llm_diagnostic",httpStatus:status}));}finally{engine.close();}
  });
  it.each(["gemini_direct_unconfigured","gemini_direct_budget_denied"])("fails closed without premium backup when %s",async(kind)=>{
    const direct=vi.fn(async()=>{throw Error(kind);}); const request=vi.fn() as unknown as typeof fetch;
    const engine=new CascadeLive(config,setup,request,undefined,undefined,undefined,{directReply:direct,report:vi.fn()},{level:"beginner"});
    try { const events=await turn(engine);expect(direct).toHaveBeenCalledTimes(1);expect(request).not.toHaveBeenCalled();expect(events.at(-1).type).toBe("cascade_llm_unavailable"); } finally{engine.close();}
  });
  it("normalizes a completed tool from another model without replay or fabricated signature",()=>{
    const input=directGeminiInput({messages:[{role:"user",content:"Question"},{role:"assistant",content:"Wait",tool_calls:[{id:"one",function:{name:"save_intake",arguments:"{}"},directGeminiModel:SCHOOL_DIRECT_MODEL,directGeminiPart:{functionCall:{name:"save_intake",args:{}},thoughtSignature:"other-model"}}]},{role:"tool",tool_call_id:"one",content:'{"saved":true}'}],tools:[{type:"function",function:{name:"save_intake"}}]},SCHOOL_DIRECT_BACKUP_MODEL);
    expect(input.tools).toBeUndefined();expect(JSON.stringify(input)).not.toContain("other-model");expect(JSON.stringify(input)).toContain("already processed");expect(JSON.stringify(input)).toContain("Finish the current spoken response without invoking another tool");
  });
  it("uses the existing budget lease and captured key tier; denied or missing key never contacts provider",async()=>{
    const operations:{op:string,cost:number,paid:boolean}[]=[];
    const guard=vi.fn(async(url:string,init:RequestInit)=>{const body=JSON.parse(String(init.body));operations.push({op:url.split("/").at(-1)!,cost:body.cost,paid:body.paid});return Response.json({});});
    const env={GEMINI_BUDGET:{getByName:()=>({fetch:guard})}} as unknown as Env;
    const request=vi.fn(async()=>result([{text:"Hello"}])) as unknown as typeof fetch;
    const input={messages:[{role:"user",content:"Hello"}],max_tokens:90};
    await budgetedDirectGeminiReply(env,"synthetic",false,SCHOOL_DIRECT_MODEL,input,signal(),request,{key:"synthetic-paid",tier:"paid"});
    expect(operations.map(o=>o.op)).toEqual(["acquire","release"]);expect(operations.at(-1)).toMatchObject({paid:true,cost:0.000018});
    expect(request).toHaveBeenCalledOnce();
    guard.mockImplementation(async()=>Response.json({denial:"gemini_budget_reached"}));
    await expect(budgetedDirectGeminiReply(env,"synthetic",false,SCHOOL_DIRECT_MODEL,input,signal(),request,{key:"synthetic-paid",tier:"paid"})).rejects.toThrow("gemini_direct_budget_denied");
    await expect(budgetedDirectGeminiReply(env,"synthetic",false,SCHOOL_DIRECT_MODEL,input,signal(),request,{key:"",tier:"default"})).rejects.toThrow("gemini_direct_unconfigured");
    expect(request).toHaveBeenCalledOnce();
  });
  it("validates optional coach assessment by direct response, no tools or private fields",async()=>{
    const reply=vi.fn(async()=>new Response('data: {"choices":[{"delta":{"content":"{\\"outcome\\":\\"correct\\",\\"confidence\\":\\"high\\"}"}}]}\n\ndata: [DONE]\n'));
    expect(await assessSemanticDirect({tutor:"Translate hello",learner:"hello",mode:"guided",correction:"after_answer"},reply,signal())).toEqual({outcome:"correct",confidence:"high"});
    const input=(reply.mock.calls as any)[0][0];expect(input.max_tokens).toBe(90);expect(input.response_format).toEqual({type:"json_object"});expect(input.tools).toBeUndefined();
  });
});
