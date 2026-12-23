import { afterEach, expect, it, vi } from "vitest";
import { upsample8kTo16k, concat } from "../src/audio";
import { CascadeLive, type CascadeConfig } from "../src/cascade";
import { Silero8k } from "../src/vad/silero";
import { hesitationOnly } from "../src/vad/school";

afterEach(()=>vi.restoreAllMocks());

function frame(level: number, ms=100) {
  return upsample8kTo16k(new Uint8Array(new Int16Array(ms*8).fill(level).buffer));
}
function engine(schoolVad: boolean, buffered=false) {
  const live = new CascadeLive({schoolVad, interruption:"adaptive"} as CascadeConfig,{},vi.fn());
  const send = vi.fn();
  live["socket"] = {send} as unknown as WebSocket;
  live["bufferedTranscription"] = buffered;
  const submit = vi.fn((_segments:Uint8Array[])=>{});
  live["enqueueTranscription"] = submit;
  return {live, send, submit};
}

it("reproduces the upstream Silero 8 kHz silence trace independently per call",()=>{
  const model = new Silero8k(), zero = new Int16Array(256);
  for (const v of [0.15773663,0.13498649,0.14015284,0.11453107,0.18287554,0.25717777])
    expect(model.score(zero)).toBeCloseTo(v,4);
  expect(new Silero8k().score(zero)).toBeCloseTo(0.15773663,4);
});

it("keeps Soniox byte-identical but ignores a loud non-speech tone during playback",()=>{
  const pcm = new Int16Array(800);
  for(let i=0;i<pcm.length;i++)pcm[i]=Math.round(6000*Math.sin(2*Math.PI*440*i/8000));
  const signal = upsample8kTo16k(new Uint8Array(pcm.buffer));
  for(const enabled of [false,true]){
    const {live,send}=engine(enabled);
    live["audioUntil"]=Date.now()+60000;
    for(let i=0;i<10;i++)live.sendAudio(signal);
    expect(send).toHaveBeenCalledTimes(10);
    expect(send.mock.calls.every(([b])=>b===signal)).toBe(true);
    expect(live.playbackPaused()).toBe(!enabled);
  }
});

it("accepts a clear interruption but not fillers, including partial Soniox results",()=>{
  vi.spyOn(Silero8k.prototype,"score").mockReturnValue(0.99);
  const {live}=engine(true);
  live["audioUntil"]=Date.now()+60000;
  const hear=vi.fn();live["hear"]=hear;
  for(let i=0;i<5;i++)live.sendAudio(frame(4600));
  expect(live.playbackPaused()).toBe(true);
  live["transcription"]({tokens:[{text:"אממ"}]});
  live["transcription"]({tokens:[{text:"אממ",is_final:true},{text:"<end>",is_final:true}]});
  expect(live.tutorBusy()).toBe(true);
  expect(hear).not.toHaveBeenCalled();
  live["transcription"]({tokens:[{text:"רגע, לא הבנתי",is_final:true},{text:"<end>",is_final:true}]});
  expect(live.tutorBusy()).toBe(false);
  expect(hear).toHaveBeenCalledWith("רגע, לא הבנתי");
  for(const t of ["yes","no","כן","לא","תודה","Um, wait","I am","עצור","stop","ביטול","לא רוצה לשלם","1"])
    expect(hesitationOnly(t)).toBe(false);
});

it("uses the navigation startup guard, pre-roll and trimmed tail on buffered calls",()=>{
  const old=engine(false,true), vad=engine(true,true);
  for(const level of [0,0,3300,2200,0,0,0,0,0,0]){
    const b=frame(level);
    old.live.sendAudio(b);vad.live.sendAudio(b);

  }
  expect(old.submit).toHaveBeenCalledOnce();
  expect(vad.submit).not.toHaveBeenCalled();
  for (const level of [0,0,700,700,0,0,0,0,0,0]) vad.live.sendAudio(frame(level));
  expect(vad.submit).toHaveBeenCalledOnce();
  expect(vad.submit.mock.calls[0][0][0].length).toBe((260+200+360)*32);
});

it("rescues speech from sustained noise without a duplicate at the original endpoint",()=>{
  vi.spyOn(Silero8k.prototype,"score").mockImplementation(block=>block[0]>0?0.99:0.01);
  const old=engine(false,true), vad=engine(true,true);
  for(let i=0;i<46;i++){
    const b=frame(i>=12&&i<17?8000:-1600);
    old.live.sendAudio(b);vad.live.sendAudio(b);
    if(i<39)expect(vad.submit).not.toHaveBeenCalled();
  }
  expect(vad.submit).toHaveBeenCalledOnce();
  expect(old.submit).not.toHaveBeenCalled();
  for(let i=0;i<6;i++){old.live.sendAudio(frame(0));vad.live.sendAudio(frame(0));}
  expect(vad.submit).toHaveBeenCalledOnce();
  expect(old.submit).toHaveBeenCalledOnce();
  expect(concat(vad.submit.mock.calls[0][0]).length).toBeLessThan(concat(old.submit.mock.calls[0][0]).length);
});

it("ignores brief noise, pauses only once for a prompt and resumes after 220 ms",()=>{
  vi.spyOn(Silero8k.prototype,"score").mockReturnValue(.99);
  const {live}=engine(true);
  const now=vi.spyOn(Date,"now").mockReturnValue(1000);
  live["audioUntil"]=60000;
  live.sendAudio(frame(900,100));
  expect(live.playbackPaused()).toBe(false);
  live.sendAudio(frame(0,20));
  live.sendAudio(frame(900,120));
  expect(live.playbackPaused(1219)).toBe(true);
  expect(live.playbackPaused(1220)).toBe(false);
  now.mockReturnValue(1500);
  live.sendAudio(frame(0,100));
  live.sendAudio(frame(900,400));
  expect(live.playbackPaused()).toBe(false);
  const hear=vi.fn();live["hear"]=hear;
  live["transcription"]({tokens:[{text:"yes",is_final:true},{text:"<end>",is_final:true}]});
  expect(hear).toHaveBeenCalledWith("yes");
});

it("checks a full update before clearing playback for a background conversation",()=>{
  vi.spyOn(Silero8k.prototype,"score").mockReturnValue(.99);
  const {live}=engine(true);
  live["audioUntil"]=Date.now()+60000;
  live.sendAudio(frame(900,200));
  live["transcription"]({tokens:[{text:"אימא"},{text:" תביאי את זה"}]});
  expect(live.tutorBusy()).toBe(true);
  live["transcription"]({tokens:[{text:"אפשר לדבר עם בת?"}]});
  expect(live.tutorBusy()).toBe(false);
});

it("keeps an ambiguous draft reversible through a final aside",()=>{
  vi.spyOn(Silero8k.prototype,"score").mockReturnValue(.99);
  const {live}=engine(true);
  live["audioUntil"]=Date.now()+10000;
  live.sendAudio(frame(900,200));
  live["transcription"]({tokens:[{text:"אימא"}]});
  live["transcription"]({tokens:[{text:"אימא תביאי לי",is_final:true},{text:"<end>",is_final:true}]});
  expect(live.tutorBusy()).toBe(true);
  expect(live.playbackPaused(Date.now()+1200)).toBe(false);
  live["transcription"]({tokens:[{text:"coffee",is_final:true},{text:"<end>",is_final:true}]});
  expect(live["holdOutputForInterrupt"]).toBe(true);
  live.close();
});

it.each([
  ["coffee",600,false],["תפוח",400,false],["yes",620,true],["רגע",400,true],["wait",400,true],["repeat",300,true]
] as const)("starts answering %s immediately with %i ms queued (clear=%s)",(text,remaining,clear)=>{
  const live = new CascadeLive({schoolVad:true,interruption:"adaptive_clear"} as CascadeConfig,
    {},vi.fn(),undefined,()=>false,undefined,undefined,undefined,undefined,()=>remaining);
  live["audioUntil"]=Date.now()+remaining;
  live["pauseStarted"]=Date.now();
  const interrupt=vi.spyOn(live as any,"interrupt");
  const hear=vi.spyOn(live as any,"hear");
  live["transcription"]({tokens:[{text,is_final:true},{text:"<end>",is_final:true}]});
  expect(hear).toHaveBeenCalledWith(text);
  expect(interrupt).toHaveBeenCalledTimes(clear?1:0);
  if(clear)expect(interrupt).toHaveBeenCalledWith("final");
  expect(live.playbackPaused()).toBe(clear);
  live.close();
});
