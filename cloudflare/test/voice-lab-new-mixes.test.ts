import { describe,it,expect,vi } from "vitest";
import { b64encode,wav } from "../src/audio";
import { synthesizeGoogleStandard,googleStandardVoices } from "../src/pbx-pilot-google";
import { synthesizeCascadeNotice } from "../src/cascade";
import { speechRuns,inworldSpeechText } from "../src/speech-language";
import { cascadeForMix,voiceMixInput } from "../src/voice-mix";
import type { Env } from "../src/env";
const base={model:"google/gemini-3-flash-preview",voice:"Amos",sonioxKey:"fake",openrouterKey:"fake",inworldKey:"fake"};
const signal=new AbortController().signal;
describe("888 experimental speech mixes",()=>{
  it("splits Hebrew and native English, preserving mixed order",async()=>{
    const calls:any[]=[];
    const mock=vi.fn(async(_url:string,init:RequestInit)=>{const b=JSON.parse(String(init.body));calls.push(b);return Response.json({audioContent:b64encode(wav(Uint8Array.of(b.voice.languageCode==="he-IL"?1:2,0),24000))});});
    expect(speechRuns("שלום, Hello! תודה")).toEqual([{language:"he",text:"שלום, "},{language:"en",text:"Hello! "},{language:"he",text:"תודה"}]);
    expect(await synthesizeGoogleStandard(mock as unknown as typeof fetch,"fake","wave-mix-B-D","שלום, Hello! תודה",signal)).toEqual(Uint8Array.of(1,0,2,0,1,0));
    expect(calls.map(x=>x.voice.name)).toEqual(["he-IL-Wavenet-B","en-US-Wavenet-D","he-IL-Wavenet-B"]);
    expect(googleStandardVoices.map(x=>x.id)).toContain("he-IL-Wavenet-D");
  });
  it("uses native Soniox languages as primary, no Inworld key required",async()=>{
    const calls:any[]=[];
    const mock=vi.fn(async(url:string,init:RequestInit)=>{expect(url).toContain("tts-rt.soniox.com");calls.push(JSON.parse(String(init.body)));return new Response(Uint8Array.of(1,0,2,0));});
    const mix=voiceMixInput.parse({model:base.model,voice:"Adrian",speech:"soniox"});
    expect(cascadeForMix({PBX_PILOT_SONIOX_KEY:"fake",PBX_PILOT_OPENROUTER_KEY:"fake"} as Env,mix)).toMatchObject({speech:"soniox",voice:"Adrian"});
    await synthesizeCascadeNotice({...base,voice:"Adrian",speech:"soniox",inworldKey:""},"שלום Hello",mock as unknown as typeof fetch);
    expect(calls.map(c=>c.language)).toEqual(["he","en"]);
  });
  it("uses explicit language tags only for selected full Inworld and bills full rate",async()=>{
    const mock=vi.fn(async(_url:string,init:RequestInit)=>{const b=JSON.parse(String(init.body));expect(b.modelId).toBe("inworld-tts-2");expect(b.text).toBe('<lang lang="he-IL">שלום </lang><lang lang="en-US">Hello</lang>');return new Response(JSON.stringify({result:{audioContent:"AQACAA=="}})+"\n");});
    const result=await synthesizeCascadeNotice({...base,inworldModel:"inworld-tts-2",speechLanguage:"mixed"},"שלום Hello",mock as unknown as typeof fetch);
    expect(result.cost).toBe(10*25/1_000_000);
    expect(inworldSpeechText("שלום Hello","inworld-tts-2-flash","mixed")).toBe("שלום Hello");
  });
});
