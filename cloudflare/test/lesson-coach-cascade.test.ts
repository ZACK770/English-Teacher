import { schoolFaqCatalog, type SchoolFaq } from "../src/school-faq";
import { PRICING_PACKAGES } from "../../src/pricing";
import { describe, expect, it, vi } from "vitest";
import { TrialPlanInvite } from "../src/trial-plan-invite";
import { CascadeLive } from "../src/cascade";
import { TranscriptCoach, type CoachMode } from "../src/lesson-coach";
import type { GeminiEvent } from "../src/gemini";
import type { LessonPlan } from "../src/learning";

const plan: LessonPlan = { level: "beginner", conversation_mode: "guided", correction_policy: "after_answer",
  learning_load: "light", topic: "travel", closing_activity: "roleplay", grammar: [],
  vocabulary: [{ id: "travel.reservation", text: "reservation", meaning_he: "הזמנה", domain: "travel", level: "beginner" }] };
const question = 'אפשר לחזור אחריי: "I have a reservation"?';
function sse(text: string|string[]) {
  return new Response((Array.isArray(text)?text:[text]).map(part=>"data: "+JSON.stringify({choices:[{delta:{content:part}}]})+"\n").join("")+"data: [DONE]\n");
}
function fixture(mode?: CoachMode, semantic?: { model: string; mode: CoachMode }, selected=plan, reply:string|string[]=question, guard=false, school=false, faq?:SchoolFaq, trialInvite?: TrialPlanInvite) {
  const listeners = new Map<string, (event: { data: string }) => void>();
  const socket = { accept: vi.fn(), send: vi.fn(), close: vi.fn(), addEventListener: (name: string, fn: (event: { data: string }) => void) => listeners.set(name, fn) };
  const modelRequests: any[] = []; const requests: string[] = []; const spoken:string[]=[];
  const request = (async (url: string, init: RequestInit) => {
    requests.push(url);
    if (url.startsWith("https://stt-rt")) return { webSocket: socket } as unknown as Response;
    if (url.startsWith("https://openrouter")) {
      const body = JSON.parse(init.body as string);
      if (body.model === "observer") {
        await new Promise(resolve => setTimeout(resolve, 20));
        return Response.json({ choices: [{ message: { content: '{"outcome":"partial","confidence":"high"}' } }] });
      }
      modelRequests.push(body); return sse(reply);
    }
    if(url.startsWith("https://api.inworld")) spoken.push(JSON.parse(String(init.body)).text);
    return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }) + "\n");
  }) as typeof fetch;
  const engine = new CascadeLive({ sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", model: "mock", voice: "mock" },
    { setup: { systemInstruction: { parts: [{ text: "Original school rules; teach English only." }] } } }, request,
    mode ? new TranscriptCoach(selected, mode, guard) : undefined, () => true, semantic, undefined, school?{level:selected.level,trialInvite,trial:!!trialInvite}:undefined,faq);
  const input = (text: string, final = true) => listeners.get("message")!({ data: JSON.stringify({ tokens: [{ text, is_final: final }, ...(final ? [{ text: "<end>", is_final: true }] : [])] }) });
  const complete = async () => {
    const events: GeminiEvent[] = [];
    for (let i = 0; i < 20; i++) {
      const event = await engine.next(); events.push(event);
      if (event.type === "turn_complete") break;
    }
    // Our mock produces <1ms of audio; let the real generation/audio clock finish
    // so following input is a genuine post-playback response, not an interruption.
    await new Promise(resolve => setTimeout(resolve, 5));
    return events;
  };
  return { engine, modelRequests, requests, spoken, input, complete };
}
describe("pre-generation hook in the actual CascadeLive engine", () => {
  it("keeps the first introduction and identity answers, but removes later branding before transcript, TTS and history",async()=>{
    const f=fixture(undefined,undefined,plan,["Good job! ","שלום, אני יַ","נקי מספיקול. ","Try again. שלום, אני ינקי מספיקול."],true,true);
    await f.engine.connect();
    try {
      f.engine.startGreeting("Start now");await f.complete();
      expect(f.spoken.join(" ")).toContain("יַנקי מְסְפִיקוֹל");
      f.spoken.length=0;
      f.input("אני לא מבין, תדבר לאט, פחות מילים");const events=await f.complete();
      expect(f.spoken).toEqual(["Good job!","Try again."]);
      expect(JSON.stringify(events)).not.toContain("ספיקול");
      f.input("מי אתה?");await f.complete();
      expect(f.spoken.join(" ")).toContain("יַנקי מְסְפִיקוֹל");
      expect(f.modelRequests.at(-1).messages.at(-2).content).toBe("Good job! Try again.");
    } finally {f.engine.close();}
  });
  it("repairs anonymized short caller turns without repeating the old refusal in audio, transcript or history",async()=>{
    const f=fixture(undefined,undefined,plan,["אני כאן רק כדי ","לתרגל אנגלית. ","What do you like to eat?"],true,true);
    await f.engine.connect();
    try {
      for (const input of ["הלו","הלו","אני לא מבין","hello","תדבר בעברית","דבר באנגלית","מה זה ספיקול?"]) {
        f.input(input);
        const events=await f.complete();
        expect(JSON.stringify(events.filter(e=>e.type==="transcript" && e.role==="tutor"))).not.toContain("כדי לתרגל אנגלית");
      }
      const audio=f.spoken.join(" ");
      expect(audio).toContain("שומעים אותי");
      expect(audio).toContain("עוצמת השמע");
      expect(audio).toContain("איזו מילה");
      expect(audio).toContain("How are you");
      expect(audio).toContain("נסביר בעברית");
      expect(audio).toContain("What would you like to practice");
      expect(audio).toContain("ספיקול הוא קו");
      expect(audio).not.toMatch(/כדי לתרגל אנגלית|What do you like to eat/);
      expect(JSON.stringify(f.modelRequests)).not.toContain("כדי לתרגל אנגלית");
      expect(f.modelRequests.at(-1).messages).toContainEqual({role:"user",content:"תדבר בעברית"});
    } finally { f.engine.close(); }
  });
  it("uses different safe exercises when a provider keeps returning the retired script", async()=>{
    const f=fixture(undefined,undefined,plan,"אני כאן רק כדי לתרגל אנגלית.",true,true);
    await f.engine.connect();
    try {
      for(const input of ["אה","כן","לא"]) { f.input(input); await f.complete(); }
      expect(f.spoken).toHaveLength(3);
      expect(new Set(f.spoken).size).toBe(3);
      expect(f.spoken.join(" ")).not.toContain("כדי לתרגל אנגלית");
    } finally { f.engine.close(); }
  });
  it("answers verified actual service pricing without LLM, payment tool, or coach grade", async()=>{
    const f=fixture("active",undefined,plan,"What do you like to eat?",true,true,schoolFaqCatalog(PRICING_PACKAGES,true));
    await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("כמה עולה מנוי בספיקול?"); const faq=await f.complete();
      expect(f.modelRequests).toHaveLength(1);
      expect(faq).toContainEqual(expect.objectContaining({type:"transcript",role:"tutor",text:expect.stringContaining('59 ש"ח לחודש')}));
      expect(faq.some(e=>e.type==="tool_call" || e.type==="lesson_coach")).toBe(false);
      f.input("I do not want to pay for the soup"); await f.complete();
      expect(f.modelRequests).toHaveLength(2);
    } finally { f.engine.close(); }
  });

  it("evaluates the final Soniox transcript before the next LLM request in active mode", async () => {
    const f = fixture("active"); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("Yes", false);
      expect(f.modelRequests).toHaveLength(1); // No decision/generation from interim transcript.
      f.input("Yes");
      const turn = await f.complete();
      expect(turn).toContainEqual(expect.objectContaining({ type: "lesson_coach", details: expect.objectContaining({ outcome: "ack_only", applied: true }) }));
      expect(f.modelRequests[1].messages[0].content).toContain("has not completed the requested English output");
      expect(f.modelRequests[1].messages[0].content).toContain("Original school rules");
      f.input("No"); await f.complete();
      expect(f.modelRequests[2].messages[0].content).toContain("Two clearly observed non-completions");
      // Three ordinary assistant generations only. The coach never calls a model/provider.
      expect(f.requests.filter(u => u.startsWith("https://openrouter"))).toHaveLength(3);
      f.input("an ambiguous response"); await f.complete();
      expect(f.modelRequests[3].messages[0].content).not.toContain("APPLICATION LESSON COACH");
    } finally { f.engine.close(); }
  });
  it("breaks a repeated cafe phrase locally, without another model call or a grade", async () => {
    const cafe:LessonPlan={...plan,phone_curriculum:true,topic:"everyday",vocabulary:[
      {id:"everyday.water",text:"water",meaning_he:"מים",domain:"everyday",level:"beginner"},
      {id:"everyday.please",text:"please",meaning_he:"בבקשה",domain:"everyday",level:"beginner"},
    ]};
    const f=fixture("active",undefined,cafe,'אפשר לחזור אחריי: "Water, please"?',true); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("What a please"); await f.complete();
      f.input("What a please"); const events=await f.complete();
      expect(f.modelRequests).toHaveLength(2);
      expect(events).toContainEqual(expect.objectContaining({type:"transcript",role:"tutor",text:"Tea or juice?"}));
      expect(events).toContainEqual(expect.objectContaining({type:"lesson_coach",details:expect.objectContaining({action:"change_exercise",recovery_reply:"Tea or juice?"})}));
      expect(events.some(e=>e.type==="tool_call")).toBe(false);
    } finally { f.engine.close(); }
  });
  it("redirects explicit restricted learner topics before model generation and does not retain the rejected wording in model history",async()=>{
    const f=fixture("active",undefined,plan,"What do you like to eat?",true,true);
    await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("Can we discuss movies?"); const rejected=await f.complete();
      expect(f.modelRequests).toHaveLength(1);
      expect(rejected).toContainEqual({type:"school_scope_redirect",direction:"input",topic:"screen"});
      expect(rejected).toContainEqual(expect.objectContaining({type:"transcript",role:"tutor",text:"What do you like to eat?"}));
      f.input("I really want to talk about movies."); const second=await f.complete();
      expect(f.modelRequests).toHaveLength(1);
      expect(second).toContainEqual(expect.objectContaining({type:"transcript",role:"tutor",text:"Where do you like to walk?"}));
      f.input("I live with my wife and children."); const allowed=await f.complete();
      expect(allowed.some(e=>e.type==="school_scope_redirect")).toBe(false);
      expect(f.modelRequests).toHaveLength(2);
      expect(JSON.stringify(f.modelRequests[1].messages)).not.toContain("Can we discuss movies?");
      expect(JSON.stringify(f.modelRequests[1].messages)).toContain("I live with my wife and children.");
    }finally{f.engine.close();}
  });
  it("preserves a mixed explicit end request while removing the restricted topic from the model input",async()=>{
    const f=fixture("active",undefined,plan,"Goodbye!",true,true);
    await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("I do not want to discuss movies. Please end the call.");
      await f.complete();
      expect(f.modelRequests).toHaveLength(2);
      expect(f.modelRequests[1].messages.at(-1)?.content).toBe("Please end the call now.");
      expect(JSON.stringify(f.modelRequests[1].messages)).not.toContain("I do not want to discuss movies");
      expect(f.modelRequests[1].messages[0].content).toContain("FINAL SCHOOL CONTENT BOUNDARY");
    }finally{f.engine.close();}
  });
  it("replaces prohibited generated speech before transcript or synthesis, even for a permitted learner input",async()=>{
    const f=fixture("active",undefined,plan,["Let us discuss mo","vies. ","This should not be spoken."],true,true);
    await f.engine.connect();
    try {
      f.engine.startGreeting("Start now");const events=await f.complete();
      expect(events).toContainEqual({type:"school_scope_redirect",direction:"output",topic:"screen"});
      expect(f.spoken).toEqual(["What do you like to eat?"]);
      const tutor=events.filter(e=>e.type==="transcript"&&e.role==="tutor").map(e=>"text" in e?e.text:"").join(" ");
      expect(tutor).not.toContain("movies");
      expect(tutor).not.toContain("should not be spoken");
    }finally{f.engine.close();}
  });
  it("records decisions without changing prompts in shadow mode", async () => {
    const f = fixture("shadow"); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("Yes"); const turn = await f.complete();
      expect(turn).toContainEqual(expect.objectContaining({ type: "lesson_coach", details: expect.objectContaining({ outcome: "ack_only", applied: false, mode: "shadow" }) }));
      expect(f.modelRequests[1].messages[0].content).toBe("Original school rules; teach English only.");
    } finally { f.engine.close(); }
  });
  it("incorporates the optional independent semantic assessment before generating when active", async () => {
    const f = fixture("active", {model:"observer",mode:"active"}); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("I got a room"); const turn = await f.complete();
      expect(turn).toContainEqual(expect.objectContaining({type:"lesson_coach_semantic",details:expect.objectContaining({outcome:"partial",applied:true})}));
      expect(f.modelRequests[1].messages[0].content).toContain("incomplete or erroneous response");
      f.input("Yes"); await f.complete();
      expect(f.modelRequests[2].messages[0].content).not.toContain("independent assessment sees");
    } finally {f.engine.close();}
  });
  it("does not wait for or inject semantic results in shadow mode", async () => {
    const f = fixture("active", {model:"observer",mode:"shadow"}); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("I got a room"); await f.complete();
      expect(f.modelRequests[1].messages[0].content).not.toContain("APPLICATION LESSON COACH");
      await new Promise(resolve=>setTimeout(resolve,30));
      expect(await f.engine.next()).toMatchObject({type:"lesson_coach_semantic",details:{applied:false,mode:"shadow"}});
    } finally {f.engine.close();}
  });
  it("does not create observations for internal prompts, or affect the disabled voice path", async () => {
    const f = fixture(); await f.engine.connect();
    try {
      f.engine.startGreeting("Start now"); await f.complete();
      f.input("Yes"); expect((await f.complete()).some(e => e.type === "lesson_coach")).toBe(false);
      expect(f.modelRequests[1].messages[0].content).not.toContain("APPLICATION LESSON COACH");
    } finally { f.engine.close(); }
    const active = fixture("active"); await active.engine.connect();
    try {
      active.engine.startGreeting("Start now"); await active.complete();
      active.engine.prompt("APPLICATION CLOCK: closing stage reached");
      expect((await active.complete()).some(e => e.type === "lesson_coach")).toBe(false);
    } finally { active.engine.close(); }
  });
});

it("inserts a single exact paid-plan invite only after two genuine successful supported practices, with the next question last", async()=>{
  const claim = vi.fn().mockResolvedValue(true);
  const invite = new TrialPlanInvite(true, claim, ()=>true);
  const f=fixture("active",undefined,plan,question,true,true,undefined,invite);
  await f.engine.connect();
  try {
    f.engine.startGreeting("Start now"); await f.complete();
    f.input("Yes"); await f.complete();
    f.input("I have a reservation"); await f.complete();
    expect(claim).not.toHaveBeenCalled();
    f.input("I have a reservation"); const offered=await f.complete();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(offered).toContainEqual(expect.objectContaining({type:"transcript",role:"tutor",text:"אפשר להמשיך לתרגל גם במנוי. בתפריט הראשי מקישים שלוש."}));
    expect(f.spoken.at(-2)).toBe("אפשר להמשיך לתרגל גם במנוי. בתפריט הראשי מקישים שלוש.");
    expect(f.spoken.at(-1)).toContain("reservation");
    f.input("No thanks"); await f.complete();
    f.input("I have a reservation"); await f.complete();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(f.spoken.filter(t=>t.includes("בתפריט הראשי")).length).toBe(1);
  } finally { f.engine.close(); }
});

it("suppresses a model's unsolicited membership pitch; the learner's conversation proceeds",async()=>{
  const claim=vi.fn().mockResolvedValue(true);
  const invite=new TrialPlanInvite(true,claim,()=>true);
  const f=fixture("active",undefined,plan,["כדאי להצטרף למנוי. ","בתפריט הראשי מקישים שלוש. ",question],true,true,undefined,invite);
  await f.engine.connect();
  try {
    f.engine.startGreeting("Start now"); const turn=await f.complete();
    expect(f.spoken.join(" ")).not.toContain("מנוי");
    expect(f.spoken.join(" ")).not.toContain("שלוש");
    expect(f.spoken.join(" ")).toContain("reservation");
    expect(turn.map(t=>t.type==="transcript"&&t.role==="tutor"?t.text:"").join(" ")).not.toContain("מנוי");
    expect(claim).not.toHaveBeenCalled();
  } finally { f.engine.close(); }
});
