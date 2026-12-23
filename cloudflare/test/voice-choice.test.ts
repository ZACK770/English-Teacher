import { describe, expect, it } from "vitest";
import { CascadeLive, type CascadeConfig } from "../src/cascade";
import { teacherVoiceChoice } from "../src/voice-choice";

describe("explicit teacher voice requests", () => {
  it.each([
    ["יש לך עוד קול?", "ask"],
    ["אילו קולות יש?", "ask"],["רוצה לדבר עם אדם","adam"],["אני רוצה לדבר עם דניאל","daniel"],
    ["אפשר לעבור ליונתן?", "jonathan"], ["רוצה לדבר עם Michael", "michael"], ["רוצה לדבר עם נועה", "noa"],
    ["אפשר לדבר עם אריאל?", "ariel"], ["Switch to David", "david"], ["Can I speak to Ethan?", "ethan"],
    ["יש אפשרות לדבר עם בת?", "noa"], ["אפשר לדבר עם בת", "noa"],
    ["אפשר לעבור לנועה", "noa"], ["אני רוצה את נועה", "noa"],
    ["אפשר לדבר עם דניאל", "daniel"], ["אפשר מורה אישה", "noa"],
    ["אפשר לתרגל עם מורה אישה", "noa"],
    ["אפשר בבקשה להחליף את הקול לקול של אישה?", "noa"],
    ["אני רוצה לדבר עם מורה אישה", "noa"],
    ["תעביר אותי למורה גבר", "daniel"],
    ["תשני לקול של גבר", "daniel"],
    ["תוכל לדבר בקול נשי?", "noa"],
    ["החלף את הקול", "toggle"], ["תחליפי את הקול שלך", "toggle"],
    ["תחליף קול בבקשה", "toggle"],
    ["תחליף לקול אחר", "toggle"],
    ["Please switch to a female teacher.", "noa"],
    ["Can you change your voice to male?", "daniel"],
    ["I'd like a man's voice", "daniel"],
    ["Switch to Noa", "noa"],
    ["Could you please switch voices?", "toggle"],
    ["I want a different voice", "toggle"],
    ["Can I speak to a woman?", "noa"],
  ])("%s", (text, choice) => expect(teacherVoiceChoice(text)).toBe(choice));

  it.each(["I want a lily", "עמוס","רוצה לדבר עם עמוס","רוצה לדבר עם אדריאן","אני אדם","איך אומרים דוד באנגלית","אני לא רוצה לדבר עם יונתן","David", "I'm a woman", "אני גבר", "יש לי מורה אישה", "מה זה קול נשי באנגלית", "אל תשני את הקול",
    "לא רוצה קול נשי", "אני לא רוצה להחליף לקול גברי", "Don't change your voice", "I do not want a female teacher",
    "How do you say male voice?", "My teacher is a man", "Noa", "Are you a woman?", "No, change the voice",
    "תדבר לאט", "Change my address", "קול נשי או קול גברי", "אני רוצה ללמוד עם אמא שלי"])
    ("ignores %s", text => expect(teacherVoiceChoice(text)).toBeUndefined());
});

function fixture(local: "active" | "failed" | "missing") {
  const config: CascadeConfig = { model:"mock", sonioxKey:"mock", openrouterKey:"mock", inworldKey:"mock",
    speech:"inworld", voice:"Amos", blue: local === "missing" ? undefined : {
      blueVoice:"daniel", blueToken:"mock", blueUrl:"https://voice.invalid/pcm", failed:false,
    } };
  const calls: {voice?:string; voiceId?:string; text:string}[] = [];
  const request = (async (url:string, init:RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    if (url.startsWith("https://voice.invalid")) return local === "failed" ? new Response(null,{status:503})
      : new Response(Uint8Array.of(1,2), { headers: {"Content-Type":"audio/pcm"} });
    if (url.startsWith("https://api.inworld.ai")) return new Response(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");
    throw Error("voice switches must not need the model");
  }) as typeof fetch;
  const setup = {systemInstruction:{parts:[{text:"refer to yourself in masculine Hebrew forms. The tutor speaks about themself in masculine Hebrew (אני יודע). Address the learner neutrally."}]}};
  const engine = new CascadeLive(config, {setup}, request, undefined, undefined, undefined, undefined, {level:"beginner"});
  async function turn(text:string) {
    engine["hear"](text);
    for (let i=0; i<12; i++) {
      const event=await engine.next();
      if(event.type==="turn_complete")return;
      if(event.type==="closed") throw Error("lesson closed");
    }
    throw Error("missing turn completion");
  }
  return {turn, calls, config, engine, persona:()=>setup.systemInstruction.parts[0].text};
}

describe("live teacher voice", () => {
  it("changes the very next response, and toggles back in the same call", async () => {
    const f=fixture("active");
    await f.turn("יש אפשרות לדבר עם בת?");
    expect(f.calls[0].voice).toBe("noa");
    expect(f.persona()).toContain("feminine Hebrew (אני יודעת");
    expect(f.persona()).toContain("Address the learner neutrally.");
    await f.turn("Switch voices, please.");
    expect(f.calls[1].voice).toBe("daniel");
    expect(f.persona()).toContain("masculine Hebrew (אני יודע");
    expect(f.calls).toHaveLength(2);
  });
  it.each(["missing","failed"] as const)("explains unavailable switch on %s and stays in lesson", async local => {
    const f=fixture(local);
    await f.turn("אפשר קול נשי?");
    expect(f.calls.at(-1)?.voiceId).toBe("Amos");
    expect(f.calls.at(-1)?.text).toContain("אין אפשרות להחליף");
    expect(f.persona()).toContain("masculine Hebrew");
    const n=f.calls.length;
    await f.turn("Change your voice");
    expect(f.calls).toHaveLength(n+1);
    expect(f.calls.at(-1)?.voiceId).toBe("Amos");
  });
});

it.each(["כן","לא"])("asks before switching, and only remembers an explicit yes (%s)",async answer=>{
  const f=fixture("active"), saved:string[]=[];
  f.config.blue!.onChoice=v=>saved.push(v);
  expect(f.engine.offerNoa()).toBe(true);
  while((await f.engine.next()).type!=="turn_complete"){}
  expect(f.calls[0].text).toContain("נועה");
  expect(saved).toEqual([]);
  await f.turn(answer);
  expect(f.calls.at(-1)?.voice).toBe(answer==="כן"?"noa":"daniel");
  expect(saved).toEqual(answer==="כן"?["noa"]:[]);
});

it("clarifies a person request and switches immediately on explicit voice commands",async()=>{
 const f=fixture("active");
 await f.turn("אשכרה, תביאי מישהו אחר.");
 expect(f.calls[0].text).toContain("נועה");
 await f.turn("נועה");
 expect(f.calls.at(-1)?.voice).toBe("noa");
 await f.turn("תביאי לי מישהו אחר, קול אחר.");
 expect(f.calls.at(-1)?.voice).toBe("daniel");
 await f.turn("תביאי לי קול אחר.");
 expect(f.calls.at(-1)?.voice).toBe("noa");
});

it("plays each selected local voice on the same call and remembers only successful selections",async()=>{
 const f=fixture("active"), saved:string[]=[];
 f.config.blue!.onChoice=v=>saved.push(v);
 await f.turn("איזה קולות יש?");
 expect(f.calls.at(-1)?.text).toContain("אדם, דוד, יונתן");
 await f.turn("דוד");
 for (const name of ["מיכאל","איתן","אדם","יונתן","אריאל","מאיה","שירה","תמר","שרה","יעל","אמה","לילי","נועה","דניאל"]) {
   await f.turn("רוצה לדבר עם "+name);
 }
 expect(saved).toEqual(["david","michael","ethan","adam","jonathan","ariel","maya","shira","tamar","sara","yael","emma","lily","noa","daniel"]);
 expect(f.calls.slice(1).map(x=>x.voice)).toEqual(saved);
 expect(f.calls.every(x=>!x.voiceId)).toBe(true);
});
it("does not confuse teacher selection with caller address",async()=>{
 const f=fixture("active");
 f.config.blue!.address="female";
 for(const name of ["דניאל","אדם","מיכאל","נועה"]){
   await f.turn("אני רוצה לדבר עם "+name);
   await f.engine["speak"]("שלום, אני יַנקי מספיקול. נוח לך?",new AbortController().signal);
   expect(f.calls.at(-1)?.text).toContain("יַנקי מְסְפִיקוֹל. נוח לָךְ?");
 }
});
it("does not persist a failed voice switch",async()=>{
 const f=fixture("failed"), saved:string[]=[];
 f.config.blue!.onChoice=v=>saved.push(v);
 await f.turn("אפשר לדבר עם אריאל?");
 expect(saved).toEqual([]);
});
