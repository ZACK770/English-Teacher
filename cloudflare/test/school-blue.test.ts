import { describe, expect, it, vi } from "vitest";
import { CascadeLive, synthesizeCascadeNotice, type CascadeConfig } from "../src/cascade";
import { BLUE_VOICES, isBlueVoice } from "../src/blue-voices";
import { schoolBlue, streamSchoolBlue } from "../src/school-blue";

const env = { BLUE_TTS_URL: "https://voice.invalid/pcm", BLUE_TTS_TOKEN: "mock" };
const base: CascadeConfig = { model: "mock", voice: "Adrian", inworldKey: "mock",
  openrouterKey: "mock", sonioxKey: "mock", speech: "inworld" };
const pcm = (...data: number[]) => new Response(Uint8Array.from(data), { headers: { "Content-Type": "audio/pcm" } });

function fixture(config: CascadeConfig, blue: () => Response) {
  const calls: { provider: string; body: { text: string; voice: string } }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    const provider = new URL(url).hostname;
    calls.push({provider, body: JSON.parse(String(init.body))});
    if (provider === "voice.invalid") return blue();
    if (provider !== "api.inworld.ai") throw Error("unexpected provider");
    return new Response(JSON.stringify({ result: { audioContent: "AQACAA==" } }) + "\n");
  }) as typeof fetch;
  const report = vi.fn();
  const engine = new CascadeLive({ ...config }, {}, request, undefined, undefined, undefined, { report });
  return { calls, report, engine, request, providers: () => calls.map(c => c.provider),
    speak: (signal = new AbortController().signal) => engine["speak"]("שלום <en>good morning</en>", signal),
    notice: () => synthesizeCascadeNotice(config, "להתראות", request) };
}

describe("BlueV3 school audio", () => {
  it("sends each catalog ID unchanged and rejects invalid choices before contacting Blue", async () => {
    const config = await schoolBlue(base, env, async () => true);
    const request = vi.fn(async (_url:string, _init:RequestInit) => pcm(1,2));
    const speak = (voice: unknown) => streamSchoolBlue(request as typeof fetch,
      {...config.blue!, blueVoice:voice as never}, "שלום", new AbortController().signal, vi.fn());
    for (const unknown of [undefined, null, "unknown", "constructor"]) {
      await expect(speak(unknown)).rejects.toThrow("blue_config");
    }
    expect(request).not.toHaveBeenCalled();
    for (const voice of Object.keys(BLUE_VOICES).filter(isBlueVoice)) await speak(voice);
    expect(request.mock.calls.map(([,init]) => JSON.parse(String(init.body)).voice)).toEqual(Object.keys(BLUE_VOICES));
  });

  it("sends embedded pacing feedback to the lesson and slows actual Blue requests until reset", async()=>{
    const config = await schoolBlue({...base,schoolVad:true}, env,async()=>true);
    const f=fixture(config,()=>pcm(1,2));
    const directReply=vi.fn(async()=>new Response('data: {"choices":[{"delta":{"content":"Try this."}}]}\n'));
    const engine=new CascadeLive(config,{},f.request,undefined,undefined,undefined,{directReply,report:vi.fn()});
    try {
      for(const phrase of ["אני לא מבין, תדבר לאט, פחות מילים","water","בקצב רגיל"]){
        engine["hear"](phrase);
        await vi.waitFor(()=>expect(engine.tutorBusy()).toBe(false));
      }
      expect(directReply).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(directReply.mock.calls[0])).toContain("פחות מילים");
      expect(f.calls.map(c=>Object.hasOwn(c.body,"slow"))).toEqual([true,true,false]);
      expect(f.calls[0].body).toMatchObject({slow:true});
    } finally {engine.close();}
  });
  it.each([true, false])("keeps the paid direct Gemini route regardless of slot availability (%s)", async reserved => {
    const config = await schoolBlue(base, env, async () => reserved);
    const f = fixture(config, () => pcm(1,2));
    const directReply = vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"Nice work."}}]}\n'));
    const engine = new CascadeLive(config, {}, f.request, undefined, undefined, undefined, {
      directReply, report: vi.fn(),
    });
    await engine["answer"]("Good morning.", new AbortController().signal);
    expect(directReply).toHaveBeenCalledOnce();
    expect(f.providers()).toEqual([reserved ? "voice.invalid" : "api.inworld.ai"]);
  });

  it.each(["denied", "error"])("bypasses Blue for the whole call when capacity is %s", async status => {
    const stale = await schoolBlue(base, env, async () => true);
    const reserve = vi.fn(async () => { if (status === "error") throw Error("db"); return false; });
    const config = await schoolBlue(stale, env, reserve);
    expect(config).toEqual(base);
    const f = fixture(config, () => pcm(1, 2));
    await f.speak();
    await f.notice();
    expect(reserve).toHaveBeenCalledOnce();
    expect(f.providers()).toEqual(["api.inworld.ai", "api.inworld.ai"]);
  });

  it("only reserves for eligible Inworld settings", async () => {
    const reserve = vi.fn(async () => true);
    for (const config of [{...base, googleKey:"g"}, {...base, speech:"soniox" as const}, {...base, inworldKey:""}])
      expect(await schoolBlue(config, env, reserve)).toEqual(config);
    expect(await schoolBlue(base, {}, reserve)).toEqual(base);
    expect(await schoolBlue(base, {...env, BLUE_TTS_URL:"http://voice.invalid"}, reserve)).toEqual(base);
    expect(reserve).not.toHaveBeenCalled();
  });

  it.each([["Adrian","daniel"],["Amos","daniel"],["other","noa"]])("streams mixed text for %s", async (voice, expected) => {
    const config = await schoolBlue({ ...base, voice }, env, async () => true);
    const f = fixture(config, () => pcm(1,2,3,4));
    await f.speak();
    expect(f.calls[0].body).toEqual({ voice: expected, text: "שלום <en>good morning</en>" });
    expect(await f.engine.next()).toMatchObject({type:"audio", pcm24k: Uint8Array.of(1,2,3,4)});
    expect((await f.notice()).cost).toBe(0);
    expect(f.providers()).toEqual(["voice.invalid","voice.invalid"]);
  });

  it("falls back immediately and keeps Inworld for notices, later turns and reconnects", async () => {
    const config = await schoolBlue(base, env, async () => true);
    const f = fixture(config, () => new Response(null,{status:503}));
    await f.speak();
    await f.notice();
    await f.speak();
    const other = fixture(config, () => pcm(1,2));
    await other.speak();
    expect(f.providers()).toEqual(["voice.invalid","api.inworld.ai","api.inworld.ai","api.inworld.ai"]);
    expect(other.providers()).toEqual(["api.inworld.ai"]);
    expect(f.report).toHaveBeenCalledWith("blue","blue_to_inworld");
  });

  it("never repeats a played prefix and pins Inworld for subsequent speech", async () => {
    const f = fixture(await schoolBlue(base, env, async () => true), () => pcm(1,2,3));
    await f.speak();
    expect(f.providers()).toEqual(["voice.invalid"]);
    expect(f.report).toHaveBeenCalledWith("blue","blue_partial");
    expect(await f.engine.next()).toMatchObject({type:"audio",pcm24k:Uint8Array.of(1,2)});
    await f.speak();
    expect(f.providers()).toEqual(["voice.invalid","api.inworld.ai"]);
  });

  it("discards buffered partial notices and pins Inworld before the next live turn", async () => {
    const f = fixture(await schoolBlue(base, env, async () => true), () => pcm(3,4,5));
    expect((await f.notice()).pcm24k).toEqual(Uint8Array.of(1,0,2,0));
    await f.speak();
    expect(f.providers()).toEqual(["voice.invalid","api.inworld.ai","api.inworld.ai"]);
  });

  it("does not treat an interrupted utterance as provider failure", async () => {
    const f = fixture(await schoolBlue(base, env, async () => true), () => pcm(3,4));
    await f.speak(AbortSignal.abort());
    await f.speak();
    expect(f.providers()).toEqual(["voice.invalid"]);
    expect(f.report).not.toHaveBeenCalled();
  });
});
