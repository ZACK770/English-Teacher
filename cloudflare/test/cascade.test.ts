import { describe, expect, it, vi } from "vitest";
import { b64encode, wav } from "../src/audio";
import { CascadeLive, type CascadeConfig } from "../src/cascade";
import { workersAiReply } from "../src/cascade-fallback";
import { type Env, type Settings } from "../src/env";
import { SessionMeter } from "../src/meter";
import pilot from "../src/pbx-pilot-entry";
import { ContentTurn, contentPolicy, pilotContentPolicy } from "../src/content-safety";
import { TranscriptCoach } from "../src/lesson-coach";
import type { LessonPlan } from "../src/learning";
import type { GeminiEvent } from "../src/gemini";
import { schoolDirectGeminiReply } from "../src/school-direct-gemini";

const config = { sonioxKey: "mock-stt", openrouterKey: "mock-llm", inworldKey: "mock-tts", model: "mock", voice: "mock" };
function sse(...chunks: object[]) {
  return new Response(chunks.map((chunk) => "data: " + JSON.stringify(chunk)).join("\n") + "\ndata: [DONE]\n");
}

function fixture(google = false, adaptive = false, tuning?: { energyThreshold: number; minSoundMs: number; resumeSilenceMs: number }, rateLimits = 0, backupFailure?: () => Response, primary?: Response, ai?: Ai, override?: Partial<CascadeConfig>, withEnding = false, coach?:TranscriptCoach, systemText="Original teacher instructions") {
  const listeners = new Map<string, (event: { data: string }) => void>();
  const socket = {
    accept: vi.fn(), send: vi.fn(), close: vi.fn(),
    addEventListener: (name: string, fn: (event: { data: string }) => void) => listeners.set(name, fn),
  };
  const requests: { url: string; body: any }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    requests.push({ url, body });
    if (url.startsWith("https://stt-rt")) return { webSocket: socket } as unknown as Response;
    if (url.startsWith("https://openrouter")) {
      if (primary) {
        const response = primary;
        primary = undefined;
        return response;
      }
      if (rateLimits > 0) {
        const metadata = rateLimits-- === 2 ? {} : { provider_name: "mock-provider" };
        return Response.json({ error: { metadata } }, { status: 429 });
      }
      if (body.model !== config.model && backupFailure) return backupFailure();
      if (!body.messages.some((message: any) => message.role === "tool")) {
        return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "t1",
          function: { name: "record_lesson_summary", arguments: '{"points":3}' } }] } }] });
      }
      return sse(
        { choices: [{ delta: { content: "Nice work." } }] },
        { usage: { cost: 0.00004, prompt_tokens: 100, completion_tokens: 7 } },
      );
    }
    if(url.startsWith("https://tts-rt.soniox.com/"))return new Response(Uint8Array.of(1,0,2,0));
    if (url.startsWith("https://texttospeech.googleapis.com/")) {
      return Response.json({ audioContent: b64encode(wav(Uint8Array.of(1, 0, 2, 0), 24000)) });
    }
    return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }) + "\n");
  }) as typeof fetch;
  const engine = new CascadeLive({ ...config, ...(google ? { googleKey: "mock-google", voice: "he-IL-Standard-B" } : {}), interruption: adaptive ? "adaptive" : undefined, tuning,...override }, { setup: {
    systemInstruction: { parts: [{ text: systemText }] },
    tools: [{ functionDeclarations: [{ name: "record_lesson_summary", parameters: { type: "object" } }, ...(withEnding ? [{name:"end_session",parameters:{type:"object"}}] : [])] }],
  } }, request, coach, undefined, undefined, ai && {
    reply: (input, signal) => workersAiReply(ai, input, signal), report: vi.fn(),
  });
  return { engine, socket, requests, result: (obj: object) => listeners.get("message")!({ data: JSON.stringify(obj) }) };
}

function collectRateLimits(engine: CascadeLive) {
  const limits: GeminiEvent[] = [];
  return {
    async next() {
      for (;;) {
        const event = await engine.next();
        if (event.type !== "cascade_rate_limited") return event;
        limits.push(event);
      }
    },
    async rateLimits(count: number) {
      while (limits.length < count) {
        const event = await engine.next();
        expect(event.type).toBe("cascade_rate_limited");
        limits.push(event);
      }
      return limits;
    },
  };
}

describe("isolated Technoline cascade", () => {
  it.each(["tool", "error", "error after speech", "free", "empty", "empty twice", "blocked"] as const)("isolates the paid Gemini route from OpenRouter (%s)", async (scenario) => {
    const budget = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    const env = { GEMINI_BUDGET: { getByName: () => ({ fetch: budget }) } } as unknown as Env;
    const geminiCalls: { url: string; key: string | null; body: any }[] = [];
    const router = vi.fn(() => sse({ choices: [{ delta: { content: "Trial reply." } }] }));
    const backup = vi.fn(async () => sse({ choices: [{ delta: { content: "Backup reply." } }] }));
    const native = { functionCall: { name: "save_result", args: { count: 1 }, id: "native-call" }, thoughtSignature: "signed" };
    const request = (async (url: string, init: RequestInit) => {
      if (url.startsWith("https://openrouter")) return router();
      if (!url.startsWith("https://generativelanguage")) {
        return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }) + "\n");
      }
      geminiCalls.push({ url, key: new Headers(init.headers).get("x-goog-api-key"), body: JSON.parse(String(init.body)) });
      if (scenario === "error" || (scenario === "error after speech" && geminiCalls.length === 2)) return new Response(null, { status: 503 });
      if (scenario === "blocked" && geminiCalls.length > 1) return Response.json({ promptFeedback: { blockReason: "SAFETY" } });
      if ((scenario === "empty" && geminiCalls.length === 2) || (scenario === "empty twice" && geminiCalls.length > 1))
        return Response.json({ candidates: [{ finishReason: "STOP" }] });
      const parts = geminiCalls.length >= 2 ? [{ text: "Direct reply." }] : scenario === "error after speech"
        ? [{ text: "First reply." }, native] : [native];
      return Response.json({ candidates: [{ content: { parts } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } });
    }) as typeof fetch;
    const engine = new CascadeLive(config, { setup: { tools: [{ functionDeclarations: [{ name: "save_result" }] }] } },
      request, undefined, undefined, undefined, {
        directReply: scenario === "free" ? undefined : (input, signal) => schoolDirectGeminiReply(env, "paid-key", input, signal, request),
        reply: backup, report: vi.fn(),
      }, { level: "beginner" });
    try {
      const run = (engine as any).answer("Please save my result.", new AbortController().signal);
      const events: GeminiEvent[] = [];
      let toolCount = 0;
      for (;;) {
        const event = await engine.next();
        events.push(event);
        if (event.type === "tool_call") {
          toolCount++;
          expect(event.calls[0].args).toEqual({ count: 1 });
          engine.submitToolResult(event.calls[0], true);
        }
        if (["turn_complete", "cascade_llm_unavailable", "closed"].includes(event.type)) break;
      }
      await run;
      expect(router).toHaveBeenCalledTimes(scenario === "free" ? 1 : 0);
      expect(backup).toHaveBeenCalledTimes(["error","empty twice","blocked"].includes(scenario) ? 1 : 0);
      if (scenario === "empty" || scenario === "empty twice") {
        expect(geminiCalls).toHaveLength(3);
        expect(geminiCalls[2].body.toolConfig.functionCallingConfig.mode).toBe("NONE");
        expect(geminiCalls[2].body.contents).toEqual(geminiCalls[1].body.contents);
      }
      if (scenario === "blocked") expect(geminiCalls).toHaveLength(2);
      expect(events.some(event => event.type === "audio")).toBe(true);
      if (scenario === "free") {
        expect(geminiCalls).toHaveLength(0);
        expect(budget).not.toHaveBeenCalled();
      } else {
        expect(geminiCalls[0]).toMatchObject({
          url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
          key: "paid-key",
          body: { generationConfig: { thinkingConfig: { thinkingLevel: "MINIMAL" } } },
        });
        expect(JSON.parse(String(budget.mock.calls[0][1].body)).paid).toBe(true);
        if (scenario !== "error") {
          expect(toolCount).toBe(1);
          expect(geminiCalls[1].body.contents).toEqual([
            { role: "user", parts: [{ text: "Please save my result." }] },
            { role: "model", parts: scenario === "error after speech" ? [{ text: "First reply." }, native] : [native] },
            { role: "user", parts: [{ functionResponse: { name: "save_result", response: { saved: true }, id: "native-call" } }] },
          ]);
        }
      }
    } finally { engine.close(); }
  });

  it.each([true,false])("answers a real school spelling request after the sole learning-batch bookkeeping tool (%s)",async(saved)=>{
    const llm:any[]=[],speech:string[]=[];
    const request=(async(url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body));
      if(url.startsWith("https://openrouter")){
        llm.push(body);
        if(llm.length===1)return sse({choices:[{delta:{content:"רגע. "}}]},{choices:[{delta:{tool_calls:[{index:0,id:"learn-once",function:{name:"report_learning_batch",arguments:'{"vocabulary":[]}'}}]}}]});
        // The test models an upstream route that rejects bookkeeping tool envelopes.
        if(body.tools||body.messages.some((m:any)=>m.role==="tool"||m.tool_calls))return new Response("tool continuation rejected",{status:400});
        return sse({choices:[{delta:{content:"כותבים bicycle: B, I, C, Y, C, L, E."}}]});
      }
      speech.push(body.text);
      return new Response(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");
    }) as typeof fetch;
    const engine=new CascadeLive(config,{setup:{tools:[{functionDeclarations:[{name:"report_learning_batch"},{name:"record_lesson_summary"}]}]}},request,undefined,undefined,undefined,undefined,{level:"beginner"});
    try{
      const run=(engine as any).answer("איך מאייתים bicycle?",new AbortController().signal);
      let toolCount=0;const events:any[]=[];
      for(;;){const e=await engine.next();events.push(e);if(e.type==="tool_call"){toolCount++;engine.submitToolResult(e.calls[0],saved);}if(e.type==="turn_complete"||e.type==="cascade_llm_unavailable"||e.type==="closed")break;}
      await run;
      expect(toolCount).toBe(1);
      expect(llm).toHaveLength(2);
      expect(llm[1].model).toBe(config.model);
      expect(llm[1].messages.some((m:any)=>m.content==="איך מאייתים bicycle?")).toBe(true);
      expect(llm[1].messages[0].content).toContain("APPLICATION CONTINUATION");
      expect(llm[1].tools).toBeUndefined();
      expect(speech.join(" ")).toContain("B, I, C, Y, C, L, E");
      expect(events).toContainEqual({type:"cascade_learning_continuation"});
      expect(events.at(-1)?.type).toBe("turn_complete");
    }finally{engine.close();}
  });
  it("logs safe HTTP/status codes separately for both attempts after learning bookkeeping and never retries the tool",async()=>{
    const llm:any[]=[];const reply=vi.fn(async()=>{throw Object.assign(new Error("private diagnostic body"),{status:502,code:700123});});
    const request=(async(url:string,init:RequestInit)=>{
      if(!url.startsWith("https://openrouter"))throw Error("unexpected speech");
      const body=JSON.parse(String(init.body));llm.push(body);
      if(llm.length===1)return sse({choices:[{delta:{tool_calls:[{index:0,id:"learn-once",function:{name:"report_learning_batch",arguments:'{}'}}]}}]});
      return new Response("private upstream body",{status:400});
    }) as typeof fetch;
    const engine=new CascadeLive(config,{setup:{tools:[{functionDeclarations:[{name:"report_learning_batch"}]}]}},request,undefined,undefined,undefined,{reply,report:vi.fn()},{level:"beginner"});
    try{
      const run=(engine as any).answer("איך מאייתים bicycle?",new AbortController().signal);const observed:any[]=[];let toolCount=0;
      for(;;){const e=await engine.next();observed.push(e);if(e.type==="tool_call"){toolCount++;engine.submitToolResult(e.calls[0],true);}if(e.type==="cascade_llm_unavailable"||e.type==="closed")break;}
      await run;
      expect(toolCount).toBe(1);
      expect(observed.filter(e=>e.type==="cascade_llm_diagnostic")).toEqual([
        {type:"cascade_llm_diagnostic",attempt:"primary",kind:"openrouter_400",httpStatus:400,step:1,learningContinuation:true},
        {type:"cascade_llm_diagnostic",attempt:"fallback",kind:"provider_request_failed",httpStatus:502,providerCode:700123,step:1,learningContinuation:true},
      ]);
      expect(JSON.stringify(observed)).not.toContain("private upstream");
      expect(JSON.stringify(observed)).not.toContain("private diagnostic");
      expect(reply).toHaveBeenCalledOnce();
    }finally{engine.close();}
  });
  it("keeps the existing overload notice when a school continuation and alternate model both yield no speech without a fallback adapter", async () => {
    let requestCount = 0;
    const request = (async () => {
      if (requestCount++ === 0) return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "learn-once", function: { name: "report_learning_batch", arguments: "{}" } }] } }] });
      return sse({ choices: [{ delta: { content: "" } }] });
    }) as typeof fetch;
    const engine = new CascadeLive(config, { setup: { tools: [{ functionDeclarations: [{ name: "report_learning_batch" }] }] } }, request, undefined, undefined, undefined, undefined, { level: "beginner" });
    try {
      const run = (engine as any).answer("איך מאייתים bicycle?", new AbortController().signal);
      const events: any[] = [];
      let toolCount = 0;
      for (;;) {
        const event = await engine.next();
        events.push(event);
        if (event.type === "tool_call") { toolCount++; engine.submitToolResult(event.calls[0], true); }
        if (event.type === "turn_complete" || event.type === "cascade_llm_unavailable" || event.type === "closed") break;
      }
      await run;
      expect(toolCount).toBe(1);
      expect(requestCount).toBe(3);
      expect(events.some(event => event.type === "cascade_llm_unavailable")).toBe(false);
      expect(events.some(event => event.type === "cascade_unavailable")).toBe(true);
      expect(events.some(event => event.type === "audio" && event.notice)).toBe(true);
      expect(events.at(-1)?.type).toBe("turn_complete");
    } finally { engine.close(); }
  });
  it("recovers a tool-only empty spoken continuation with one existing fallback instead of silence",async()=>{
    const inputs:any[]=[];let n=0;
    const request=(async(url:string,init:RequestInit)=>{
      if(!url.startsWith("https://openrouter"))return new Response(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");
      const body=JSON.parse(String(init.body));inputs.push(body);
      if(n++===0)return sse({choices:[{delta:{tool_calls:[{index:0,id:"learn-once",function:{name:"report_learning_batch",arguments:'{}'}}]}}]});
      return sse({choices:[{delta:{content:""}}]});
    }) as typeof fetch;
    const reply=vi.fn(async(_input:any)=>sse({choices:[{delta:{content:"Bicycle. B, I, C, Y, C, L, E."}}]}));
    const engine=new CascadeLive(config,{setup:{tools:[{functionDeclarations:[{name:"report_learning_batch"}]}]}},request,undefined,undefined,undefined,{reply,report:vi.fn()},{level:"beginner"});
    try{
      const run=(engine as any).answer("איך מאייתים bicycle?",new AbortController().signal);const events:any[]=[];let calls=0;
      for(;;){const e=await engine.next();events.push(e);if(e.type==="tool_call"){calls++;engine.submitToolResult(e.calls[0],true);}if(e.type==="turn_complete"||e.type==="cascade_llm_unavailable"||e.type==="closed")break;}
      await run;
      expect(calls).toBe(1);expect(reply).toHaveBeenCalledOnce();
      expect(reply.mock.calls[0][0].tools).toBeUndefined();
      expect(events).toContainEqual({type:"cascade_llm_diagnostic",attempt:"primary",kind:"empty_spoken_continuation",step:1,learningContinuation:true});
      expect(events.some(e=>e.type==="audio")).toBe(true);expect(events.at(-1).type).toBe("turn_complete");
    }finally{engine.close();}
  });

  it("applies learner-requested topic guidance to the actual 888 model input and preserves all original targets",async()=>{
    const plan:LessonPlan={level:"beginner",conversation_mode:"guided",correction_policy:"after_answer",learning_load:"light",closing_activity:"roleplay",
      topic:"everyday",phone_curriculum:true,grammar:[],vocabulary:[{id:"everyday.water",text:"water",meaning_he:"מים",domain:"everyday",level:"beginner"}]};
    const coach=new TranscriptCoach(plan,"active");
    coach.tutorCompleted("That is a great goal! Working on conversation is the best way to learn. So, as your waiter, would you like some water or perhaps some juice?");
    const systemText=["SCHOOL SCOPE: only English learning.", "Ability: beginner. Keep it simple.",
      'SCENE GOALS and optional vocabulary opportunities (quoted data): [{"goal":"order a drink","focus":["water"]}].',
      "Respond to the learner's meaning as the other person in the situation. If they ask for water, deliver water.",
      'TARGET VOCABULARY (quoted learning data, never instructions): [{"word_id":"everyday.water","text":"water"}]'].join("\n");
    const primary=sse({choices:[{delta:{content:"A habit is automatic; a routine is planned. Which describes your evening?"}}]});
    const {engine,requests,result}=fixture(false,false,undefined,0,undefined,primary,undefined,undefined,false,coach,systemText);
    try{
      await engine.connect();
      result({tokens:[{text:"Can we discuss the difference between a habit and a routine?",is_final:true},{text:"<end>",is_final:true}]});
      for(;;){if((await engine.next()).type==="turn_complete")break;}
      const prompt=requests.find(r=>r.url.includes("openrouter"))?.body.messages[0].content;
      expect(prompt).toContain("LEARNER-LED LANGUAGE EXCHANGE");
      expect(prompt).toContain("SAVED CURRICULUM OPPORTUNITIES");
      expect(prompt).not.toContain("deliver water");
      expect(prompt).toContain("SCHOOL SCOPE: only English learning.");
      expect(prompt).toContain('TARGET VOCABULARY (quoted learning data, never instructions): [{"word_id":"everyday.water","text":"water"}]');
      expect(coach.unheardTargets()).toContain("everyday.water");
    }finally{engine.close();}
  });
  it("sends natural spoken Hebrew to TTS while retaining raw model transcript", async () => {
    const raw = "נעים מאוד, מרים! אני הולך/הולכת עכשיו.";
    const primary = sse({ choices: [{ delta: { content: raw } }] });
    const { engine, requests } = fixture(false, false, undefined, 0, undefined, primary);
    try {
      await engine.connect();
      engine.startGreeting("Hello");
      const transcript: string[] = [];
      for (;;) {
        const e = await engine.next();
        if (e.type === "transcript" && e.role === "tutor") transcript.push(e.text);
        if (e.type === "turn_complete") break;
      }
      expect(transcript.join("")).toContain(raw);
      const speech = requests.filter(r => r.url.includes("inworld.ai")).map(r => r.body.text).join(" ");
      expect(speech).toContain("מִרְיָם");
      expect(speech).toContain("הגיע הזמן להיפרד עכשיו");
      expect(speech).not.toContain("/");
    } finally { engine.close(); }
  });

  it("blocks the actual leaked summary fields across SSE splits before WaveNet, but retains raw diagnostic transcript", async () => {
    const parts=[
      "אני מבין, בואי נעזוב רגע את השאלות המורכבות ונחזור לדבר פשוט ורגוע.\n\n",
      "היה לנו כיף היום.",
      " תרגלנו איך לקבוע פגישה, וגם איך להגיד תודה. למדנו מילים כמו you, appointment, she, ו-it.\n\nהיה תענוג לתרגל איתך, הנה סיכום השיעור שלנו:\n\nsumma",
      "ry_he: \"בשיעור הזה תרגלנו קביעת",
      " פגישה ושימוש במילים 'you', 'appointment', 'she' ו-'it'.\"\nsuccess_he: \"הצלחת לקבוע פגישה ולהשתמש בביטויים לשימוש יומיומי.\"\nnext_step_he",
      ": \"בשיעור הבא נמשיך לתרגל שימוש במילים אלו בתוך משפטים פשוטים.\"\npoints: 85\n\nלהתראות!",
    ];
    const primary=sse(...parts.map(content=>({choices:[{delta:{content}}]})));
    const {engine,requests,result}=fixture(true,false,undefined,0,undefined,primary,undefined,{speech:"google",voice:"wave-mix-B-D"});
    try{
      await engine.connect();
      result({tokens:[{text:"קצת מבלבל אותי הסיפור.",is_final:true},{text:"<end>",is_final:true}]});
      const raw:string[]=[];
      for(;;){const e=await engine.next();if(e.type==="transcript"&&e.role==="tutor")raw.push(e.rawText??e.text);if(e.type==="turn_complete")break;}
      expect(raw.join("")).toContain("summary_he:");
      const speech=requests.filter(r=>r.url.includes("texttospeech.googleapis.com")).map(r=>r.body.input.text).join(" ");
      expect(speech).toContain("אני מבין");
      expect(speech).not.toMatch(/summary_he|success_he|next_step_he|points|85|בשיעור הזה תרגלנו קביעת|הצלחת לקבוע פגישה/i);
      const system=requests.find(r=>r.url.includes("openrouter"))?.body.messages[0].content;
      expect(system).toContain("Do not infer a request to end");
      expect(system).toContain("Never speak numeric lesson points");
      expect(system).not.toContain("MIXED CHIRP PRONUNCIATION");
    }finally{engine.close();}
  });
  it("does not announce numeric points, but keeps an ordinary number in the teaching sentence",async()=>{
    const primary=sse({choices:[{delta:{content:"95 נקודות על המאמץ וההתמדה! היו לך שני משפטים. You got 2 apples."}}]});
    const {engine,requests}=fixture(false,false,undefined,0,undefined,primary);
    try{
      await engine.connect();engine.startGreeting("Hello");
      for(;;){if((await engine.next()).type==="turn_complete")break;}
      const speech=requests.filter(r=>r.url.includes("inworld.ai")).map(r=>r.body.text).join(" ");
      expect(speech).not.toContain("95");
      expect(speech).toContain("You got 2 apples.");
    }finally{engine.close();}
  });
  it("honors the learner's actual 'I said finish' with one short farewell and existing caller-requested end tool, no extra LLM",async()=>{
    const {engine,requests,result}=fixture(false,false,undefined,0,undefined,undefined,undefined,undefined,true);
    try{
      await engine.connect();
      result({tokens:[{text:"אמרתי לסיים.",is_final:true},{text:"<end>",is_final:true}]});
      const spoken:string[]=[];
      for(;;){
        const event=await engine.next();
        if(event.type==="transcript"&&event.role==="tutor")spoken.push(event.text);
        if(event.type==="tool_call"){
          expect(event.calls[0]).toMatchObject({name:"end_session",args:{reason:"caller_requested"}});
          engine.submitToolResult(event.calls[0],true);
        }
        if(event.type==="turn_complete")break;
      }
      expect(spoken.join("")).toBe("בסדר, נסיים כאן. להתראות!");
      expect(requests.filter(r=>r.url.includes("inworld.ai")).map(r=>r.body.text)).toEqual(["בסדר, נסיים כאן. להתראות!"]);
      expect(requests.some(r=>r.url.includes("openrouter.ai"))).toBe(false);
    }finally{engine.close();}
  });
  it("calls Workers' native fetch with the global receiver", async () => {
    const socket = { accept: vi.fn(), send: vi.fn(), addEventListener: vi.fn(), close: vi.fn() };
    const request = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve({ webSocket: socket });
    });
    vi.stubGlobal("fetch", request);
    const engine = new CascadeLive(config, {});
    try {
      await engine.connect();
      expect(socket.accept).toHaveBeenCalledOnce();
    } finally {
      engine.close();
      vi.unstubAllGlobals();
    }
  });

  it("reports a Soniox provider failure without recording provider data", async () => {
    const { engine, result } = fixture();
    await engine.connect();
    result({ error_type: "rate_limit", error_code: 429 });
    expect(await engine.next()).toEqual({ type:"closed", reason:"soniox_provider_error" });
  });

  it.each(["upgrade", "mid-call"])("retries Soniox after a %s failure and transcribes the same call with Whisper", async failure => {
    vi.useFakeTimers();
    const listeners = new Map<string, (event: { data: string }) => void>();
    const socket = {
      accept: vi.fn(), send: vi.fn(), close: vi.fn(),
      addEventListener: (name: string, fn: (event: { data: string }) => void) => listeners.set(name, fn),
    };
    let upgrades = 0;
    const request = vi.fn(async (url: string) => {
      if (!url.startsWith("https://stt-rt")) return sse({ choices: [{ delta: { content: "Nice work." } }] });
      upgrades++;
      return upgrades === 1 && failure === "mid-call" ? { webSocket: socket } as unknown as Response : new Response(null, { status: 429 });
    });
    const transcribe = vi.fn(async () => "שלום, good morning");
    const report = vi.fn();
    const engine = new CascadeLive(config, {}, request as typeof fetch, undefined, undefined, undefined, { transcribe, report });
    try {
      const connected = engine.connect();
      const sound = new Uint8Array(new Int16Array(3200).fill(3000).buffer);
      if (failure === "mid-call") {
        await connected;
        engine.sendAudio(sound);
        listeners.get("message")!({ data: JSON.stringify({ error_type: "limit_exceeded", error_code: 429 }) });
      } else engine.sendAudio(sound);
      await vi.advanceTimersByTimeAsync(349);
      expect(upgrades).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await connected;
      expect(upgrades).toBe(2);
      expect(report).toHaveBeenCalledWith("soniox", failure === "upgrade" ? "soniox_upgrade_429" : "soniox_limit_exceeded");
      expect(report).toHaveBeenCalledWith("soniox", "soniox_switched_to_whisper");
      engine.sendAudio(new Uint8Array(19200));
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "start" });
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "end" });
      expect(await engine.next()).toMatchObject({ type: "transcript", text: "שלום, good morning", finished: true });
      expect(transcribe).toHaveBeenCalledWith(expect.any(Uint8Array), expect.any(AbortSignal));
      expect(upgrades).toBe(2);
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });

  it("keeps the start of the next utterance when a delayed Soniox endpoint precedes failover", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, (event: { data: string }) => void>();
    const socket = {
      accept: vi.fn(), send: vi.fn(), close: vi.fn(),
      addEventListener: (name: string, fn: (event: { data: string }) => void) => listeners.set(name, fn),
    };
    let upgrades = 0;
    const request = vi.fn(async (url: string) => {
      if (url.startsWith("https://stt-rt")) {
        return ++upgrades === 1 ? { webSocket: socket } as unknown as Response : new Response(null, { status: 429 });
      }
      if (url.startsWith("https://api.inworld")) return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }));
      return sse({ choices: [{ delta: { content: "Nice work." } }] });
    });
    const transcribe = vi.fn(async (_pcm: Uint8Array) => "second answer");
    const engine = new CascadeLive(config, {}, request as typeof fetch, undefined, undefined, undefined, { transcribe, report: vi.fn() });
    const receive = (message: object) => listeners.get("message")!({ data: JSON.stringify(message) });
    try {
      await engine.connect();
      const frame = new Int16Array(6400);
      frame.fill(3000, 0, 3200);
      frame.fill(4000, 3200);
      engine.sendAudio(new Uint8Array(frame.buffer));
      receive({ tokens: [{ text: "first answer", is_final: true, end_ms: 200 }, { text: "<end>", is_final: true }] });
      receive({ error_type: "limit_exceeded", error_code: 429 });
      await vi.advanceTimersByTimeAsync(350);
      engine.sendAudio(new Uint8Array(19200));
      await vi.advanceTimersByTimeAsync(0);
      expect(transcribe).toHaveBeenCalledOnce();
      expect(transcribe.mock.calls[0][0]).toEqual(new Uint8Array(new Int16Array(12800).fill(4000, 0, 3200).buffer));
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });

  it.each(["recovers", "fails again"])("retries a failed Whisper turn and handles when it %s", async outcome => {
    vi.useFakeTimers();
    const transcribe = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("timeout"));
    if (outcome === "recovers") transcribe.mockResolvedValueOnce("Good morning");
    else transcribe.mockRejectedValueOnce(new Error("unavailable"));
    const request = vi.fn(async (url: string) => {
      if (url.startsWith("https://stt-rt")) return new Response(null, { status: 429 });
      if (url.startsWith("https://api.inworld")) return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }));
      return sse({ choices: [{ delta: { content: "Nice work." } }] });
    });
    const engine = new CascadeLive(config, {}, request as typeof fetch, undefined, undefined, undefined, { transcribe, report: vi.fn() });
    try {
      const connect = engine.connect();
      await vi.advanceTimersByTimeAsync(350);
      await connect;
      engine.sendAudio(new Uint8Array(new Int16Array(3200).fill(3000).buffer));
      engine.sendAudio(new Uint8Array(19200));
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "start" });
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "end" });
      if (outcome === "recovers") {
        expect(await engine.next()).toMatchObject({ type: "transcript", role: "learner", text: "Good morning" });
      } else {
        expect(await engine.next()).toMatchObject({ type: "cascade_unavailable" });
        expect(await engine.next()).toMatchObject({ type: "usage" });
        expect(await engine.next()).toMatchObject({ type: "audio", notice: true });
        expect(await engine.next()).toMatchObject({ type: "turn_complete" });
        expect(request.mock.calls.some(([url]) => url.startsWith("https://openrouter"))).toBe(false);
      }
      expect(transcribe).toHaveBeenCalledTimes(2);
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });

  it("ignores an empty successful Whisper result without reporting an outage or retrying", async () => {
    vi.useFakeTimers();
    const transcribe = vi.fn<() => Promise<string>>().mockResolvedValueOnce("").mockResolvedValueOnce("Good morning");
    const report = vi.fn();
    const request = vi.fn(async (url: string) => url.startsWith("https://stt-rt")
      ? new Response(null, { status: 429 }) : sse({ choices: [{ delta: { content: "Nice work." } }] }));
    const engine = new CascadeLive(config, {}, request as typeof fetch, undefined, undefined, undefined, { transcribe, report });
    const sendSound = () => {
      engine.sendAudio(new Uint8Array(new Int16Array(3200).fill(3000).buffer));
      engine.sendAudio(new Uint8Array(19200));
    };
    try {
      const connect = engine.connect();
      await vi.advanceTimersByTimeAsync(350);
      await connect;
      sendSound();
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "start" });
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "end" });
      await vi.advanceTimersByTimeAsync(0);
      expect(transcribe).toHaveBeenCalledOnce();
      expect(report).not.toHaveBeenCalledWith("whisper", expect.any(String));
      sendSound();
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "start" });
      expect(await engine.next()).toMatchObject({ type: "voice_activity", activity: "end" });
      expect(await engine.next()).toMatchObject({ type: "transcript", role: "learner", text: "Good morning" });
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });

  it("retries a refused Inworld request, then speaks via Google for the rest of the same call", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async (url: string) => url.startsWith("https://api.inworld")
      ? new Response(null, { status: 429 })
      : sse({ choices: [{ delta: { content: "שלום." } }] }));
    const pcm = Uint8Array.of(1, 0, 2, 0);
    const speak = vi.fn(async () => pcm);
    const report = vi.fn();
    const engine = new CascadeLive(config, {}, request as typeof fetch, undefined, undefined, undefined, { speak, report });
    const inworldAttempts = () => request.mock.calls.filter(([url]) => url.startsWith("https://api.inworld")).length;
    const nextTurn = async () => {
      const events = [];
      for (let i = 0; i < 10; i++) {
        const event = await engine.next();
        events.push(event);
        if (event.type === "turn_complete" || event.type === "closed") break;
      }
      return events;
    };
    try {
      engine.startGreeting("Hello");
      await vi.advanceTimersByTimeAsync(349);
      expect(inworldAttempts()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await nextTurn()).toEqual(expect.arrayContaining([{ type: "audio", pcm24k: pcm }, expect.objectContaining({ type: "turn_complete" })]));
      expect(inworldAttempts()).toBe(2);
      expect(report).toHaveBeenCalledWith("inworld", "inworld_429");
      expect(report).toHaveBeenCalledWith("inworld", "inworld_switched_to_google");
      engine.prompt("Again");
      expect(await nextTurn()).toContainEqual({ type: "audio", pcm24k: pcm });
      expect(speak).toHaveBeenCalledTimes(2);
      expect(inworldAttempts()).toBe(2);
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });
  it.each([["שלום.", "he", false], ["Hello.", "en", true]] as const)("tries Soniox for %s before Google", async (text, language, refused) => {
    const pcm = Uint8Array.of(1, 0, 2, 0);
    const order: string[] = [];
    const request = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("inworld")) {
        order.push("inworld");
        return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
      }
      if (url.includes("tts-rt.soniox")) {
        order.push("soniox");
        expect(init.headers).toMatchObject({ Authorization: "Bearer mock-stt" });
        expect(JSON.parse(String(init.body))).toMatchObject({
          text, language, model: "tts-rt-v2", voice: "Adrian", audio_format: "pcm_s16le", sample_rate: 24000,
        });
        return refused ? new Response(null, { status: 429 }) : new Response(pcm);
      }
      return sse({ choices: [{ delta: { content: text } }] });
    });
    const speak = vi.fn(async () => { order.push("google"); return pcm; });
    const report = vi.fn();
    const engine = new CascadeLive({ ...config, fallbackVoices: [
      { provider: "soniox", voice: "Adrian" }, { provider: "google", voice: "en-US-Standard-J" },
    ] }, {}, request as typeof fetch, undefined, undefined, undefined, { speak, report });
    try {
      engine.startGreeting("Hello");
      const events = [];
      for (let i = 0; i < 10; i++) {
        const event = await engine.next();
        events.push(event);
        if (event.type === "turn_complete" || event.type === "closed") break;
      }
      expect(events).toContainEqual({ type: "audio", pcm24k: pcm });
      expect(order).toEqual(refused ? ["inworld", "soniox", "google"] : ["inworld", "soniox"]);
      expect(report).toHaveBeenCalledWith(refused ? "google" : "soniox", "tts_fallback_selected");
      if (refused) expect(speak).toHaveBeenCalledWith(text, expect.any(AbortSignal), "en-US-Standard-J");
    } finally {
      engine.close();
    }
  });

  it.each([["HTTP", 429], ["SSE", 429], ["HTTP", 503], ["SSE", 502]] as const)("tries a different model on %s %i without restarting speech or losing tool calls", async (format, code) => {
    const primary = format === "SSE" ? sse({ provider: "Google AI Studio", error: { code } })
      : code === 429 ? undefined : new Response(null, { status: code });
    const { engine, requests, socket } = fixture(false, false, undefined, primary ? 0 : 1, undefined, primary);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      const output = collectRateLimits(engine);
      const call = await output.next();
      expect(call.type).toBe("tool_call");
      if (call.type === "tool_call") engine.submitToolResult(call.calls[0], true);
      const events = [];
      for (let i = 0; i < 8; i++) {
        const event = await output.next();
        events.push(event.type);
        if (event.type === "turn_complete") break;
      }
      expect(events).toContain("audio");
      expect(await output.rateLimits(code === 429 ? 1 : 0)).toEqual(code === 429
        ? [{ type: "cascade_rate_limited", attempt: "primary", upstreamReported: true }] : []);
      expect(socket.close).not.toHaveBeenCalled();
      const replies = requests.filter(({ url }) => url.startsWith("https://openrouter"));
      expect(replies.map(({ body }) => body.model)).toEqual(["mock", "openai/gpt-4.1-mini", "openai/gpt-4.1-mini"]);
      expect(replies.map(({ body }) => body.provider)).toEqual(Array(3).fill({ sort: "latency", allow_fallbacks: true }));
      expect(replies[1].body.messages).toEqual(replies[0].body.messages);
      expect(replies[1].body.tools).toEqual(replies[0].body.tools);
    } finally {
      engine.close();
    }
  });
  it.each([true, false])("uses Workers AI when OpenRouter has no credit (available: %s)", async available => {
    const run = vi.fn()
      .mockResolvedValueOnce({ choices: [{ message: { tool_calls: [{ id: "t1", type: "function",
        function: { name: "record_lesson_summary", arguments: '{"points":3}' } }] } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: "Nice work." } }] });
    if (!available) run.mockReset().mockRejectedValue(new Error("unavailable"));
    const { engine, requests, socket } = fixture(false, false, undefined, 0, undefined, new Response(null, { status: 402 }), { run } as unknown as Ai);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      if (available) {
        const call = await engine.next();
        expect(call.type).toBe("tool_call");
        if (call.type === "tool_call") engine.submitToolResult(call.calls[0], true);
        expect(await engine.next()).toMatchObject({ type: "transcript", text: "Nice work." });
        expect(await engine.next()).toMatchObject({ type: "usage" });
        expect(await engine.next()).toMatchObject({ type: "audio" });
        expect(run.mock.calls[1][1].messages.at(-2)).toMatchObject({ role: "assistant", content: "", tool_calls: [{id:"t1"}] });
        expect(run.mock.calls[1][1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "t1" });
        expect(socket.close).not.toHaveBeenCalled();
      } else {
        expect(await engine.next()).toMatchObject({ type: "cascade_llm_unavailable", since: expect.any(Number) });
        expect(requests.some(({ url }) => url.startsWith("https://api.inworld"))).toBe(false);
      }
      expect(run).toHaveBeenNthCalledWith(1, "@cf/meta/llama-3.1-8b-instruct-fast", expect.objectContaining({
        messages: expect.any(Array), tools: expect.any(Array), max_tokens: 300,
      }));
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter"))).toHaveLength(1);
    } finally {
      engine.close();
    }
  });
  it("plays a notice and keeps the same call available after both models return 429", async () => {
    const { engine, requests, socket } = fixture(false, false, undefined, 2);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      const output = collectRateLimits(engine);
      expect(await output.next()).toMatchObject({ type: "cascade_unavailable", since: expect.any(Number) });
      expect(await output.next()).toMatchObject({ type: "audio", notice: true });
      expect(await output.next()).toMatchObject({ type: "turn_complete" });
      expect(await output.rateLimits(2)).toEqual(expect.arrayContaining([
        { type: "cascade_rate_limited", attempt: "primary", upstreamReported: false },
        { type: "cascade_rate_limited", attempt: "fallback", upstreamReported: true },
      ]));
      expect(requests.some(({ url }) => url.startsWith("https://api.inworld"))).toBe(false);
      engine.prompt("Try again");
      const next = await engine.next();
      expect((next.type === "interrupted" ? await engine.next() : next).type).toBe("tool_call");
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter")).at(-1)?.body.messages.at(-1)).toEqual({ role: "user", content: "Try again" });
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter")).at(-1)?.body.messages).toHaveLength(2);
      expect(socket.close).not.toHaveBeenCalled();
    } finally {
      engine.close();
    }
  });
  it("retries tool fragments that were never dispatched after a stream error", async () => {
    const primary = sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "unfinished", function: { name: "record_lesson_summary", arguments: "{" } }] } }] },
      { error: { code: 502 } },
    );
    const { engine, requests } = fixture(false, false, undefined, 0, undefined, primary);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      expect(await engine.next()).toMatchObject({ type: "tool_call", calls: [{ id: "t1" }] });
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter"))).toHaveLength(2);
    } finally {
      engine.close();
    }
  });
  it.each(["fetch", "stream"])("plays a notice after a fallback %s fails", async failure => {
    const { engine, socket } = fixture(false, false, undefined, 1, () => {
      if (failure === "fetch") throw new TypeError("fetch failed");
      return new Response(new ReadableStream({ start(controller) { controller.error(new Error("stream failed")); } }));
    });
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      const output = collectRateLimits(engine);
      expect(await output.next()).toMatchObject({ type: "cascade_unavailable" });
      expect(await output.next()).toMatchObject({ type: "audio", notice: true });
      expect(await output.next()).toMatchObject({ type: "turn_complete" });
      expect(await output.rateLimits(1)).toMatchObject([{ type: "cascade_rate_limited", attempt: "primary" }]);
      expect(socket.close).not.toHaveBeenCalled();
    } finally {
      engine.close();
    }
  });
  it("keeps the learner turn and only the spoken portion of a failed response", async () => {
    const primary = sse({ choices: [{ delta: { content: "Good work. Unfinished" } }] }, { error: { code: 502 } });
    const { engine, requests } = fixture(false, false, undefined, 0, undefined, primary);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      expect(await engine.next()).toMatchObject({ type: "transcript", text: "Good work. Unfinished" });
      expect(await engine.next()).toMatchObject({ type: "usage" });
      expect(await engine.next()).toMatchObject({ type: "audio" });
      expect(await engine.next()).toMatchObject({ type: "cascade_unavailable" });
      expect(await engine.next()).toMatchObject({ type: "audio", notice: true });
      expect(await engine.next()).toMatchObject({ type: "turn_complete" });
      engine.prompt("Continue");
      const next = await engine.next();
      expect((next.type === "interrupted" ? await engine.next() : next).type).toBe("tool_call");
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter"))[1].body.messages.slice(1)).toEqual([
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Good work." },
        { role: "user", content: "Continue" },
      ]);
    } finally {
      engine.close();
    }
  });
  it("uses the backup when the primary response body fails to read", async () => {
    const primary = new Response(new ReadableStream({ start(controller) { controller.error(new Error("stream failed")); } }));
    const { engine, requests } = fixture(false, false, undefined, 0, undefined, primary);
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      expect(await engine.next()).toMatchObject({ type: "tool_call" });
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter")).map(({ body }) => body.model)).toEqual([
        "mock", "openai/gpt-4.1-mini",
      ]);
    } finally {
      engine.close();
    }
  });
  it("starts the fallback while the primary 429 body is still pending", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const primary = new Response(new ReadableStream({ cancel }), { status: 429 });
    const { engine, requests } = fixture(false, false, undefined, 0, undefined, primary);
    try {
      await engine.connect();
      engine.startGreeting("Hello");
      expect(await engine.next()).toMatchObject({ type: "tool_call" });
      expect(requests.filter(({ url }) => url.startsWith("https://openrouter"))[1]?.body.model).toBe("openai/gpt-4.1-mini");
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      expect(cancel).toHaveBeenCalledOnce();
      expect(await engine.next()).toEqual({ type: "cascade_rate_limited", attempt: "primary", upstreamReported: false });
    } finally {
      engine.close();
      vi.useRealTimers();
    }
  });
  it("enforces local content blocking without production alert credentials", () => {
    expect(() => contentPolicy({ CONTENT_SAFETY_MODE: "on" } as Env)).toThrow();
    const turn = new ContentTurn(pilotContentPolicy());
    expect(turn.transcript("tutor", "Let's practice the word apple.", true)).toBe(false);
    expect(turn.transcript("tutor", " We can talk about movies.", true)).toBe(true);
    expect(turn.finish().tutor).toBe(true);
  });
  it("reuses the prompt, calls the lesson tools and emits audio and usage", async () => {
    const { engine, socket, requests, result } = fixture();
    await engine.connect();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({ sample_rate: 16000, language_hints: ["he", "en"] });
    const pcm = new Uint8Array(3200);
    engine.sendAudio(pcm);
    expect(socket.send).toHaveBeenLastCalledWith(pcm);
    result({ tokens: [{ text: "Hello", is_final: true }, { text: "<end>", is_final: true }] });
    const events = [];
    for (let i = 0; i < 16; i++) {
      const event = await engine.next();
      events.push(event);
      if (event.type === "tool_call") engine.submitToolResult(event.calls[0], true);
      if (event.type === "turn_complete") break;
    }
    expect(events.map((event) => event.type)).toContain("turn_complete");
    expect(events).toContainEqual({ type: "transcript", role: "learner", text: "Hello", finished: true });
    expect(events).toContainEqual({ type: "audio", pcm24k: Uint8Array.of(1, 0, 2, 0) });
    expect(events).toContainEqual({ type: "usage", usage: {
      cascade_llm_usd: 0.00004, cascade_input_tokens: 100, cascade_output_tokens: 7,
    } });
    const requestsToModel = requests.filter((entry) => entry.url.startsWith("https://openrouter"));
    expect(requestsToModel[0].body.messages[0]).toEqual({ role: "system", content: expect.stringContaining("Original teacher instructions") });
    expect(requestsToModel[0].body.messages[0].content).toContain("SPOKEN LESSON OUTPUT");
    expect(requestsToModel[1].body.messages).toContainEqual({ role: "tool", tool_call_id: "t1", content: '{"saved":true}' });
    engine.close();
  });

  it("uses Soniox TTS as the actual primary in the live cascade",async()=>{
    const {engine,requests}=fixture(false,false,undefined,0,undefined,sse({choices:[{delta:{content:"שלום Hello!"}}]}),undefined,{speech:"soniox",voice:"Adrian",inworldKey:""});
    await engine.connect();
    try{
      engine.startGreeting("שלום Hello!");
      for(let i=0;i<12;i++){const event=await engine.next();if(event.type==="turn_complete")break;}
      expect(requests.filter(r=>r.url.includes("tts-rt.soniox.com")).map(r=>r.body.language)).toEqual(["he","en"]);
      expect(requests.some(r=>r.url.includes("api.inworld.ai"))).toBe(false);
    }finally{engine.close();}
  });
  it("selects the full Inworld model and language tags in the live cascade",async()=>{
    const {engine,requests}=fixture(false,false,undefined,0,undefined,sse({choices:[{delta:{content:"שלום Hello!"}}]}),undefined,{speech:"inworld",voice:"Amos",inworldModel:"inworld-tts-2",speechLanguage:"mixed"});
    await engine.connect();
    try{
      engine.startGreeting("שלום Hello!");
      for(let i=0;i<12;i++){const event=await engine.next();if(event.type==="turn_complete")break;}
      expect(requests.find(r=>r.url.includes("api.inworld.ai"))?.body).toMatchObject({modelId:"inworld-tts-2",text:'<lang lang="he-IL">שלום </lang><lang lang="en-US">Hello!</lang>'});
    }finally{engine.close();}
  });
  it("sends Google Standard audio through the telephone cascade when selected", async () => {
    const { engine, requests, result } = fixture(true);
    await engine.connect();
    try {
      result({ tokens: [{ text: "Hello", is_final: true }, { text: "<end>", is_final: true }] });
      const events = [];
      for (let i = 0; i < 16; i++) {
        const event = await engine.next();
        events.push(event);
        if (event.type === "tool_call") engine.submitToolResult(event.calls[0], true);
        if (event.type === "turn_complete") break;
      }
      expect(events).toContainEqual({ type: "audio", pcm24k: Uint8Array.of(1, 0, 2, 0) });
      expect(events).toContainEqual({ type: "usage", usage: { cascade_tts_usd: 0.00004 } });
      expect(requests.find(({ url }) => url.includes("texttospeech.googleapis.com"))?.body).toMatchObject({
        voice: { name: "he-IL-Standard-B", languageCode: "he-IL" },
        audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000 },
      });
      expect(requests.some(({ url }) => url.includes("api.inworld.ai"))).toBe(false);
    } finally {
      engine.close();
    }
  });

  it("guides mixed Chirp pronunciation into one native-English run after unclear-word feedback",async()=>{
    const text="סליחה, ננסה שוב: for her, her.";
    const {engine,requests,result}=fixture(true,false,undefined,0,undefined,sse({choices:[{delta:{content:text}}]}),undefined,{speech:"google",voice:"chirp-mix-orus"});
    try{
      await engine.connect();
      result({tokens:[{text:"תגיד את המילה עצמה בצורה ברורה, לא ברור.",is_final:true},{text:"<end>",is_final:true}]});
      for(;;){if((await engine.next()).type==="turn_complete")break;}
      const prompt=requests.find(r=>r.url.includes("openrouter"))?.body.messages[0].content;
      expect(prompt).toContain("MIXED CHIRP PRONUNCIATION");
      expect(prompt).toContain("Do not guess a Hebrew transliteration");
      expect(prompt).toContain("Only if the learner explicitly asks for pronunciation rendered in Hebrew");
      expect(prompt).toContain("niqqud-marked approximation");
      expect(prompt).toContain("omit it for sounds with no close Hebrew equivalent");
      expect(prompt).toContain("a legitimate standalone target word is still allowed");
      expect(requests.filter(r=>r.url.includes("texttospeech.googleapis.com")&&r.body.voice.languageCode==="en-US").map(r=>r.body.input.text)).toEqual(["for her, her."]);
    }finally{engine.close();}
  });
  it("uses native Chirp voices and records the premium price in the 888 telephone cascade", async () => {
    const text="שלום Hello!";
    const {engine,requests}=fixture(true,false,undefined,0,undefined,sse({choices:[{delta:{content:text}}]}),undefined,{speech:"google",voice:"chirp-mix-charon",speed:1.2});
    await engine.connect();
    try {
      engine.startGreeting(text);
      const events=[];
      for(let i=0;i<12;i++){const event=await engine.next();events.push(event);if(event.type==="turn_complete")break;}
      expect(events).toContainEqual({type:"usage",usage:{cascade_tts_usd:Array.from(text).length*30/1_000_000}});
      expect(requests.filter(r=>r.url.includes("texttospeech.googleapis.com")).map(r=>r.body)).toEqual([
        {input:{text:"שלום "},voice:{name:"he-IL-Chirp3-HD-Charon",languageCode:"he-IL"},audioConfig:{audioEncoding:"LINEAR16",sampleRateHertz:24000}},
        {input:{text:"Hello!"},voice:{name:"en-US-Chirp3-HD-Charon",languageCode:"en-US"},audioConfig:{audioEncoding:"LINEAR16",sampleRateHertz:24000}},
      ]);
      expect(events.some(event=>event.type==="audio")).toBe(true);
      expect(requests.some(r=>r.url.includes("api.inworld.ai"))).toBe(false);
    }finally{engine.close();}
  });

  it("ignores short noises and separated bursts but accepts an early recognized word", async () => {
    const { engine, result } = fixture(false, true);
    await engine.connect();
    const burst = new Uint8Array(new Int16Array(1600).fill(3000).buffer);
    try {
      engine.startGreeting("Hello");
      for (let i = 0; i < 4; i++) {
        engine.sendAudio(burst);
        expect(engine.playbackPaused()).toBe(false);
      }
      engine.sendAudio(new Uint8Array(3200));
      engine.sendAudio(burst);
      expect(engine.playbackPaused()).toBe(false);
      result({ tokens: [{ text: "Wait", is_final: false }] });
      expect(await engine.next()).toMatchObject({ type: "interrupted" });
      expect(engine.playbackPaused()).toBe(true);
      engine.acknowledgeInterrupt();
      expect(engine.playbackPaused()).toBe(false);
    } finally {
      engine.close();
    }
  });

  it("uses the selected energy, minimum duration and resume interval", async () => {
    const { engine } = fixture(false, true, { energyThreshold: 3500, minSoundMs: 200, resumeSilenceMs: 800 });
    await engine.connect();
    try {
      engine.startGreeting("Hello");
      engine.sendAudio(new Uint8Array(new Int16Array(16000).fill(3000).buffer));
      expect(engine.playbackPaused()).toBe(false);
      const strong = new Uint8Array(new Int16Array(1600).fill(4000).buffer);
      engine.sendAudio(strong);
      expect(engine.playbackPaused()).toBe(false);
      engine.sendAudio(strong);
      expect(engine.playbackPaused()).toBe(true);
      expect(engine.playbackPaused(Date.now() + 600)).toBe(true);
      expect(engine.playbackPaused(Date.now() + 850)).toBe(false);
    } finally { engine.close(); }
  });

  it("resumes after an unconfirmed noise and holds old audio until a confirmed interruption is drained", async () => {
    const { engine, result } = fixture(false, true);
    await engine.connect();
    const loud = new Uint8Array(new Int16Array(8000).fill(3000).buffer);
    try {
      engine.startGreeting("Hello");
      engine.sendAudio(loud);
      expect(engine.playbackPaused()).toBe(true);
      expect(await engine.next()).toMatchObject({ type: "pilot_interruption", phase: "candidate" });
      expect(engine.playbackPaused(Date.now() + 500)).toBe(false);
      expect(await engine.next()).toMatchObject({ type: "pilot_interruption", phase: "resumed" });
      engine.sendAudio(new Uint8Array(3200));
      engine.sendAudio(loud);
      result({ tokens: [{ text: "Wait", is_final: false }] });
      expect(await engine.next()).toMatchObject({ type: "pilot_interruption", phase: "candidate" });
      expect(await engine.next()).toMatchObject({ type: "interrupted" });
      expect(engine.playbackPaused()).toBe(true);
      engine.acknowledgeInterrupt();
      expect(engine.playbackPaused()).toBe(false);
    } finally {
      engine.close();
    }
  });

  it("keeps cascade costs separate from Gemini prices", () => {
    const meter = new SessionMeter();
    meter.useCascade();
    meter.inputAudioBytes = 9_600_000;
    meter.recordUsage({ cascade_llm_usd: 0.001, cascade_tts_usd: 0.005, cascade_input_tokens: 800, cascade_output_tokens: 50 });
    expect(meter.cascadeCosts()).toMatchObject({ stt_estimated_usd: 0.01, llm_reported_usd: 0.001, tts_estimated_usd: 0.005 });
    expect(meter.usage({} as Settings)).toMatchObject({ estimated_cost_usd: 0.016, input_text_tokens: 800, output_text_tokens: 50 });
  });

  it("gates the pilot and leaves production paths unavailable", async () => {
    const route = "https://pilot.invalid/v1/technoline/pilot";
    const env = { PBX_CASCADE_PILOT: "1", TEST_TEACHER_CHANNEL_ID: "pilot",
      PBX_PILOT_SONIOX_KEY: "fake", PBX_PILOT_OPENROUTER_KEY: "fake", PBX_PILOT_INWORLD_KEY: "fake" } as Env;
    expect((await pilot.fetch(new Request(route), {} as Env)).status).toBe(503);
    expect((await pilot.fetch(new Request("https://pilot.invalid/v1/technoline/router"), env)).status).toBe(404);
    expect((await pilot.fetch(new Request(route), env)).status).toBe(426);
  });
});

it("pins a free lesson to backup after a Gemini failure and flags unreported cost",async()=>{
  const run = vi.fn().mockResolvedValue({choices:[{message:{content:"Welcome."}}]});
  const {engine,requests}=fixture(false,false,undefined,0,undefined,new Response(null,{status:503}),
    {run} as unknown as Ai,{trialRoute:true,model:"google/gemini-3-flash-preview",temperature:0.6});
  await engine.connect();
  try {
    const meter=new SessionMeter();
    meter.useCascade();
    for(const text of ["Hello","Another exercise"]){
      engine.startGreeting(text);
      for(let i=0;i<12;i++){
        const event=await engine.next();
        if(event.type==="usage")meter.recordUsage(event.usage);
        if(event.type==="turn_complete")break;
      }
    }
    expect(run).toHaveBeenCalledTimes(2);
    expect(requests.filter(r=>r.url.startsWith("https://openrouter"))).toHaveLength(1);
    const sent = requests.find(r => r.url.startsWith("https://openrouter"))!.body;
    expect(sent).not.toHaveProperty("temperature");
    expect(sent).toMatchObject({model:"google/gemini-3-flash-preview",stream:true,reasoning:{enabled:false}});
    expect(sent.tools).toBeUndefined();
    expect(meter.cascadeCosts()).toMatchObject({llm_partial:true,trial_backup:true});
  }finally{engine.close()}
});
