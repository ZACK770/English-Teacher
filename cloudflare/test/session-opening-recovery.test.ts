import {afterEach, expect, it, vi} from "vitest";
import {CascadeLive, type CascadeConfig} from "../src/cascade";
import {type Env, settings} from "../src/env";
import {TutorSession, SILENCE_NUDGE_MS, MAX_SILENCE_NUDGES} from "../src/session";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture() {
  vi.useFakeTimers({now: 0});
  const env = {} as Env;
  const tutor = new TutorSession({send:vi.fn(), close:vi.fn()} as unknown as WebSocket, env, settings(env), "owner") as any;
  const config: CascadeConfig = {sonioxKey:"mock",openrouterKey:"mock",inworldKey:"mock",model:"mock",voice:"Amos",
    schoolVad:true, interruption:"adaptive_clear"};
  const ai = new CascadeLive(config, {}, vi.fn());
  const prompt = vi.spyOn(ai, "prompt").mockImplementation(() => {});
  tutor.ai = ai;
  tutor.controls = {lesson:{}, phone_lesson:true, trial_phone:true};
  tutor.schoolCascade = true;
  tutor.cascadeConfig = config;
  tutor.latency = vi.fn().mockResolvedValue(undefined);
  tutor.progress.logDiagnostic = vi.fn().mockResolvedValue(undefined);
  const pump = tutor.aiToOutput();
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    tutor.maybeNudgeSilence(Date.now());
  };
  const interrupt = async () => {
    ai["interrupt"]();
    await advance(0);
  };
  async function finish() {
    tutor.abort.abort();
    ai.close();
    await pump;
  }
  return {tutor, ai, prompt, advance, interrupt, finish};
}

it("recovers a twice-interrupted inaudible opening after a real wait command and caps retries even on further interruptions", async () => {
  const {tutor,ai,prompt,advance,interrupt,finish} = fixture();
  await advance(1800);
  ai.startGreeting("Opening");
  prompt.mockClear();
  await advance(2250);
  await interrupt();
  await advance(1440);
  await interrupt();
  ai["hear"]("רגע");
  await advance(14999);
  expect(prompt).not.toHaveBeenCalled();
  await advance(1);
  expect(prompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("No teacher audio"));
  expect(tutor.firstSent).toBe(false);
  expect(tutor.progress.logDiagnostic).toHaveBeenCalledWith(expect.anything(), expect.anything(), "silence_nudge",
    {nudge:1, before_first_audio:true});
  for (let i=0; i<5; i++) {
    await advance(100);
    tutor.lastHuman = Date.now();
    await interrupt();
    await advance(SILENCE_NUDGE_MS);
  }
  expect(prompt).toHaveBeenCalledTimes(MAX_SILENCE_NUDGES);
  await finish();
});

it("waits for quiet after speech activity, interim text, and incoming audio even if STT omitted an endpoint", async () => {
  const {tutor,ai,prompt,advance,interrupt,finish} = fixture();
  await interrupt();
  for (const event of [
    {type:"voice_activity", activity:"start", offset_ms:null} as const,
    {type:"interim_transcript", text:"שנייה"} as const,
  ]) {
    await advance(SILENCE_NUDGE_MS-1);
    ai["events"].push(event);
    await advance(0);
  }
  await advance(SILENCE_NUDGE_MS-1);
  tutor.lastHuman=Date.now();
  await advance(SILENCE_NUDGE_MS-1);
  expect(prompt).not.toHaveBeenCalled();
  await advance(1);
  expect(prompt).toHaveBeenCalledTimes(1);
  await finish();
});

it("does not invent a missing opening or cut off pending generation, playback, or private flows", async () => {
  const {tutor,ai,prompt,advance,interrupt,finish} = fixture();
  await advance(15000);
  expect(prompt).not.toHaveBeenCalled();
  await interrupt();
  ai["generation"] = new AbortController();
  await advance(10000);
  ai["generation"] = null;
  tutor.output.push(new Uint8Array(320));
  await advance(500);
  tutor.output.length = 0;
  for (const flag of ["pendingEmail","privatePaymentAudio","safetyMuted","reconnecting","closingSent","finalSent"]) {
    tutor[flag] = true;
    await advance(500);
    tutor[flag] = false;
  }
  expect(prompt).not.toHaveBeenCalled();
  tutor.firstSent = true;
  tutor.lastTutorAudio = Date.now();
  await advance(SILENCE_NUDGE_MS);
  expect(prompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Never ask or re-ask their name"));
  await finish();
});
