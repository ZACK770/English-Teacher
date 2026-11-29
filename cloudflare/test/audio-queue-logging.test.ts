import { expect, it, vi } from "vitest";
import { FRAME_BYTES, FRAME_MS } from "../src/audio";
import { type Env, settings } from "../src/env";
import { TutorSession } from "../src/session";

function session() {
  const env = {} as Env;
  const tutor = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
  tutor.callId = "call";
  tutor.customerId = "customer";
  tutor.profileId = "teacher";
  tutor.controls = { store_transcripts: false };
  tutor.progress = { logLatency: vi.fn().mockResolvedValue(undefined) };
  return tutor;
}

async function output(tutor: any, events: unknown[]) {
  tutor.ai = { next: vi.fn(async () => { const event = events.shift(); if (!event) tutor.abort.abort(); return event; }) };
  await tutor.aiToOutput();
}

it.each([0, 2])("logs queued PCM including partial bytes before interrupt clears it: %s frames", async frames => {
  const tutor = session();
  tutor.output = Array.from({ length: frames }, () => new Uint8Array(FRAME_BYTES));
  tutor.partial = new Uint8Array(frames ? FRAME_BYTES / 2 : 0);
  await output(tutor, [{ type: "interrupted" }]);
  expect(tutor.progress.logLatency).toHaveBeenCalledExactlyOnceWith("teacher", "call", "tutor_interrupted", expect.any(Number), expect.any(Number), {
    queued_audio_bytes: frames ? FRAME_BYTES * 2.5 : 0,
    queued_audio_ms: frames ? FRAME_MS * 2.5 : 0,
  });
  expect(tutor.output).toHaveLength(0);
  expect(tutor.partial.byteLength).toBe(0);
});

it("logs only the boundary rather than each incoming audio frame", async () => {
  const tutor = session();
  tutor.firstAudio = true;
  const events = Array.from({ length: 20 }, () => ({ type: "audio", pcm24k: new Uint8Array(960) }));
  await output(tutor, [...events, { type: "turn_complete" }]);
  expect(tutor.output).toHaveLength(20);
  expect(tutor.progress.logLatency).toHaveBeenCalledExactlyOnceWith("teacher", "call", "tutor_turn_complete", expect.any(Number), expect.any(Number), {
    tutor_turn: 1, queued_audio_bytes: 20 * FRAME_BYTES, queued_audio_ms: 20 * FRAME_MS,
  });
});

it("records an empty completed turn", async () => {
  const tutor = session();
  await output(tutor, [{ type: "turn_complete" }]);
  expect(tutor.progress.logLatency.mock.calls[0][5]).toEqual({ tutor_turn: 1, queued_audio_bytes: 0, queued_audio_ms: 0 });
});

it("adds the short-call allowance before starting the cascade opening", () => {
  const tutor = session();
  tutor.cascadeConfig = {};
  const context: string[] = [];
  const ai = {
    addContext: (note: string) => context.push(note),
    startGreeting: vi.fn(() => expect(context).toEqual([expect.stringContaining("about 5 minutes (free trial call)")])),
  };
  tutor.sendOpening(ai, { opening_message: "Hello" }, { mode: "free", seconds: 300 });
  expect(ai.startGreeting).toHaveBeenCalledExactlyOnceWith("Hello");
});

it("keeps the outage unbilled through a busy notice until tutor audio resumes", async () => {
  const tutor = session();
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const pcm24k = new Uint8Array(960);
  try {
    await output(tutor, [
      { type: "cascade_unavailable", since: now - 4000 },
      { type: "audio", pcm24k, notice: true },
      { type: "cascade_unavailable", since: now - 1000 },
    ]);
    expect(tutor.failureStarted).toBe(now - 4000);
    expect(tutor.failureGapMs).toBe(0);
    tutor.abort = new AbortController();
    await output(tutor, [{ type: "audio", pcm24k }]);
    expect(tutor.failureStarted).toBeNull();
    expect(tutor.failureGapMs).toBe(4000);
  } finally {
    vi.restoreAllMocks();
  }
});

it.each([false, true])("marks the quick intro only for a real opening, outage=%s", async outage => {
  vi.useFakeTimers();
  try {
    const tutor = session();
    tutor.b = { loadContext: vi.fn().mockResolvedValue({ quick_entry: "school" }), savePreference: vi.fn() };
    const pcm24k = new Uint8Array(960);
    await output(tutor, outage
      ? [{ type: "cascade_unavailable", since: Date.now() }, { type: "audio", pcm24k, notice: true }]
      : [{ type: "audio", pcm24k }]);
    tutor.abort = new AbortController();
    const playback = tutor.pacedOutput();
    const ended = playback.catch(() => {});
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    tutor.abort.abort();
    await ended;
    expect(tutor.firstSent).toBe(true);
    expect(tutor.b.savePreference).toHaveBeenCalledTimes(outage ? 0 : 1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])("captures output at call end before draining or cleanup: disconnected=%s", async disconnected => {
  const tutor = session();
  tutor.output = [new Uint8Array(FRAME_BYTES)];
  tutor.partial = new Uint8Array(FRAME_BYTES / 2);
  tutor.stop(disconnected ? "caller_disconnected" : "model:task_completed", disconnected);
  const drain = vi.spyOn(tutor, "drainFinalAudio").mockImplementation(async () => {
    const logs = tutor.progress.logLatency.mock.calls.filter((args: unknown[]) => args[2] === "audio_queue_at_end");
    expect(logs).toHaveLength(1);
    expect(logs[0][5]).toEqual({ queued_audio_bytes: FRAME_BYTES * 1.5, queued_audio_ms: FRAME_MS * 1.5, disconnected, phase: "before_drain" });
  });
  await tutor.run("{}", null, false);
  expect(drain).toHaveBeenCalledOnce();
});

it("does not prevent final audio draining when the new end log fails", async () => {
  const tutor = session();
  tutor.stop("model:task_completed");
  tutor.progress.logLatency.mockImplementation(async (_profile: string, _call: string, event: string) => {
    if (event === "audio_queue_at_end") throw new Error("logging unavailable");
  });
  const drain = vi.spyOn(tutor, "drainFinalAudio").mockResolvedValue(undefined);
  await tutor.run("{}", null, false);
  expect(drain).toHaveBeenCalledOnce();
});
