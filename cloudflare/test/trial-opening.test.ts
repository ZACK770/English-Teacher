import { expect, it, vi } from "vitest";
import { CascadeLive } from "../src/cascade";
import { trialModel } from "../src/trial-model";
import { lessonSpeechPrefix } from "../src/lesson-speech-guard";

const answer = (content: string, name?: string) => {
  const delta = {content, ...(name ? {tool_calls:[{index:0,id:"id",function:{name,arguments:"{}"}}]} : {})};
  return new Response("data: "+JSON.stringify({choices:[{delta}]})+"\n");
};
const tools = ["end_session","report_learning_batch","start_ad_practice","record_lesson_summary"];
function fixture(responses: Response[], trial = true) {
  const inputs: any[] = [], voice: string[] = [], calls: string[] = [];
  const request = (async (url:string, init:RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.startsWith("https://openrouter")) {
      inputs.push(body);
      return responses.shift() ?? new Response(null,{status:503});
    }
    voice.push(body.text);
    return new Response(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");
  }) as typeof fetch;
  const reply = vi.fn(async()=>answer("Backup."));
  const engine = new CascadeLive({model:trialModel,trialRoute:trial,voice:"mock",inworldKey:"a",sonioxKey:"b",openrouterKey:"c"},
    {setup:{tools:[{functionDeclarations:tools.map(name=>({name}))}]}},request,undefined,undefined,undefined,
    {reply,report:vi.fn()},{level:"beginner",trial});
  async function turn(greeting=false) {
    const events = [];
    if (greeting) engine.startGreeting("Ask one opening question.");
    else (engine as any).launch("Tea, please.",true);
    for (let n=0;n<50;n++) {
      const event=await engine.next();
      events.push(event);
      if (event.type==="tool_call") {
        calls.push(event.calls[0].name!);
        engine.submitToolResult(event.calls[0],true);
      }
      if (event.type==="turn_complete") return events;
      if (event.type==="closed" || event.type==="cascade_llm_unavailable") break;
    }
    throw new Error("no completed response");
  }
  return {turn,engine,inputs,voice,calls,reply};
}

it.each(tools)("keeps %s off the Gemini opening and restores tools on actual input", async name=>{
  const f=fixture([answer("Tea or juice?",name),answer("Sugar?")]);
  try {
    await f.turn(true);
    expect(f.inputs).toHaveLength(1);
    expect(f.inputs[0].tools).toBeUndefined();
    expect(f.calls).toEqual([]);
    expect(f.voice).toEqual(["Tea or juice?"]);
    await f.turn();
    expect(f.inputs[1].tools.map((t:any)=>t.function.name)).toEqual(tools);
    expect(f.reply).not.toHaveBeenCalled();
  } finally { f.engine.close(); }
});

it("does not remove tools from other routes",async()=>{
  const f=fixture([answer("Tea?")],false);
  try {await f.turn(true);expect(f.inputs[0].tools).toHaveLength(tools.length);}
  finally{f.engine.close();}
});

it("a question already spoken with an assessment needs no second completion",async()=>{
  const f=fixture([answer("Would you like sugar?", "report_learning_batch"),answer("Here you go.")]);
  try{
    await f.turn();
    expect(f.inputs).toHaveLength(1);
    expect(f.calls).toEqual(["report_learning_batch"]);
    await f.turn();
    expect(f.inputs[1].messages.at(-2).content).toBe("Would you like sugar?");
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.engine.close();}
});

it("keeps raw assessment JSON away from speech and recovers once without tools",async()=>{
  const raw='{"activity_id":"practice-1","vocabulary":[{"word_id":"everyday.please","score":100}]}';
  expect(lessonSpeechPrefix("Try again. "+raw)).toEqual({text:"Try again.",leaked:true});
  const f=fixture([answer(raw),answer("Tea or juice?")]);
  try{
    const events=await f.turn();
    expect(f.inputs[1].tools).toBeUndefined();
    expect(f.calls).toEqual([]);
    expect(f.voice).toEqual(["Tea or juice?"]);
    expect(JSON.stringify(events)).not.toContain("activity_id");
    expect(f.reply).not.toHaveBeenCalled();
  }finally{f.engine.close();}
});

it("a real empty continuation gets one backup, sticky until disconnect",async()=>{
  const f=fixture([answer("","report_learning_batch"),answer("")]);
  try{
    const events=await f.turn();
    expect(events).toContainEqual(expect.objectContaining({kind:"continuation_empty"}));
    await f.turn();
    expect(f.calls).toEqual(["report_learning_batch"]);
    expect(f.inputs).toHaveLength(2);
    expect(f.reply).toHaveBeenCalledTimes(2);
  }finally{f.engine.close();}
});

it("does not replay earlier practice tools during a Gemini learning continuation", async () => {
  const f = fixture([
    answer("", "start_ad_practice"), answer("Tea or juice?"),
    answer("", "report_learning_batch"), answer("Milk or sugar?"),
    answer("Here you go."),
  ]);
  try {
    await f.turn();
    await f.turn();
    expect(f.calls).toEqual(["start_ad_practice", "report_learning_batch"]);
    const continuation = f.inputs[3];
    expect(continuation.tools).toBeUndefined();
    expect(continuation.tool_choice).toBe("none");
    expect(continuation.messages.slice(1)).toEqual([
      {role:"user",content:"Tea, please."},
      {role:"assistant",content:"Tea or juice?"},
      {role:"user",content:"Tea, please."},
    ]);
    await f.turn();
    expect(f.inputs[4].messages.some((m:any) => m.role === "tool")).toBe(true);
    expect(f.inputs[4].tool_choice).toBeUndefined();
    expect(f.reply).not.toHaveBeenCalled();
  } finally { f.engine.close(); }
});

it("ignores unsolicited tools on a spoken continuation, including when backup is needed", async () => {
  const f = fixture([
    answer("", "start_ad_practice"), answer("Tea or juice?"),
    answer("", "report_learning_batch"), answer("", "end_session"),
  ]);
  try {
    await f.turn();
    const events = await f.turn();
    expect(f.calls).toEqual(["start_ad_practice", "report_learning_batch"]);
    expect(events).toContainEqual(expect.objectContaining({kind:"continuation_tool_only"}));
    expect(f.reply).toHaveBeenCalledOnce();
    expect(f.voice).toEqual(["Tea or juice?", "Backup."]);
  } finally { f.engine.close(); }
});
