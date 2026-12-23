import {expect,it} from "vitest";
import {CascadeLive} from "../src/cascade";
import type {GeminiEvent} from "../src/gemini";

const greeting = "שלום, אני יַנקי מספיקול.";
// This test counts spoken greetings independently of TTS vowel marks.
const spokenBrand = (text:string) => text.replace(/\p{M}/gu,"").includes("ספיקול");
const scene = "היום נזמין במסעדה.";
const exercise = "Repeat after me: Water, please.";
const stream = (chunks:string[]) => new Response(chunks.map(content=>
  "data: "+JSON.stringify({choices:[{delta:{content}}]})+"\n").join("")+"data: [DONE]\n");

// Keep TTS open after the first PCM frame. As on a real barge-in, no tutor
// turn has completed when the next Soniox endpoint arrives.
function fixture(chunks=[greeting,scene,exercise]){
  const spoken:string[]=[];
  const requests:{role:string;content:string}[][]=[];
  let hold=true;
  const fetcher=(async (url:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    if(url.startsWith("https://openrouter")){
      requests.push(body.messages);
      return stream(chunks);
    }
    if(!url.startsWith("https://api.inworld")) throw Error("unexpected provider");
    spoken.push(body.text);
    const frame=new TextEncoder().encode(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");
    return new Response(new ReadableStream({
      start(controller){
        controller.enqueue(frame);
        if(!hold) controller.close();
        else init.signal!.addEventListener("abort",()=>controller.close(),{once:true});
      },
    }));
  }) as typeof fetch;
  const engine=new CascadeLive({sonioxKey:"mock",openrouterKey:"mock",inworldKey:"mock",model:"mock",voice:"mock",
    schoolVad:true},{},fetcher,undefined,undefined,undefined,undefined,{level:"beginner"});
  const hear=(text:string)=>engine["transcription"]({tokens:[{text,is_final:true},{text:"<end>",is_final:true}]});
  const read=async(type:"audio"|"turn_complete")=>{
    const events:GeminiEvent[]=[];
    for(let i=0;i<40;i++){
      const event=await engine.next();events.push(event);
      if(event.type===type)return events;
      if(event.type==="closed")break;
    }
    throw Error("missing "+type);
  };
  return {engine,read,spoken,requests,hear,release:()=>{hold=false;}};
}

it("breaks the fragmented greeting loop without dropping a single short learner turn",async()=>{
  const f=fixture();
  try{
    f.engine.startGreeting("Start a lesson");
    await f.read("audio");
    for(const text of ["שלום","אני ינקי","היום נזמין","במסעדה","Water, please."]){
      f.hear(text);
      const events=await f.read("audio");
      expect(events.some(e=>e.type==="interrupted")).toBe(true);
      expect(events.some(e=>e.type==="turn_complete")).toBe(false);
      expect(events).toContainEqual(expect.objectContaining({type:"transcript",role:"learner",text}));
      expect(events.filter(e=>e.type==="transcript" && e.role==="tutor").map(e=>"text" in e?e.text:"").join(" ")).not.toContain("ספיקול");
      expect(f.requests.at(-1)?.[0].content).toContain("opening was interrupted");
      expect(f.requests.at(-1)?.at(-1)?.content).toBe(text);
    }
    expect(f.spoken.filter(spokenBrand)).toHaveLength(1);
    expect(f.spoken.filter(v=>v.includes("במסעדה"))).toHaveLength(1);
    expect(f.spoken.at(-1)).toContain("Water");
    f.release();
    f.hear("מי אתה?");
    await f.read("turn_complete");
    expect(f.spoken.filter(spokenBrand)).toHaveLength(2);
  } finally { f.engine.close(); }
});

it("keeps an explicit request to repeat and carries opening state through a provider reconnect",async()=>{
  const a=fixture(), b=fixture();
  try {
    a.engine.startGreeting("Start a lesson");
    await a.read("audio");
    a.hear("שלום");
    await a.read("audio");
    b.engine.restoreConversation(a.engine);
    b.release();
    b.hear("לא שמעתי, תחזור שוב");
    await b.read("turn_complete");
    expect(b.spoken.some(spokenBrand)).toBe(false);
    expect(b.spoken.join(" ")).toContain("במסעדה");
    expect(b.spoken.join(" ")).toContain("Water");
  } finally {a.engine.close();b.engine.close();}
});

it("does not treat an unplayed opening as heard",async()=>{
  const f=fixture();
  try {
    f.engine.startGreeting("Start");
    f.hear("שלום");
    await f.read("audio");
    expect(f.spoken.at(-1)).toContain("מְסְפִיקוֹל");
    expect(f.requests.at(-1)?.[0].content).not.toContain("opening was interrupted");
  } finally {f.engine.close();}
});
