import { afterEach, expect, it, vi } from "vitest";
import { visiblePhone, CALL_FAILURE_MESSAGE, HIDDEN_CALLER_MESSAGE } from "../src/phone";
import { normalizedPhone } from "../src/business";
import { lessonSummaryAudioText, normalizePhone, submitCallback } from "../src/callbacks";
import { TutorSession } from "../src/session";
import { GeminiLive } from "../src/gemini";
import { BasicTranslator } from "../src/basic";
import { HAREDI_CONTENT_RULE } from "../src/content-rules";
import { NEUTRAL_HEBREW } from "../src/customer-language";
import * as google from "../src/google";
import { settings, type Env } from "../src/env";
import { handleCallback } from "../src/pbx";
import * as staticGoogle from "../src/speakcall-google-ivr";
import { FRAME_BYTES, FRAME_MS, b64encode, wav } from "../src/audio";
import { controlsFromSettings } from "../src/controls";
import { noticePcm } from "../src/phone-notice";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("reads the measured outcome of a lesson without gendered address", () => {
  expect(lessonSummaryAudioText(24, 8)).toContain("בתרגול נצברו 24 נקודות");
  expect(lessonSummaryAudioText(undefined, 8)).toContain("היום היו 8 תורות דיבור");
});

it.each(["", "anonymous", "unknown", "private", "restricted", "blocked", "מספר חסוי", "0000000000", "12345", "abc0501234567", "+", "0501234567ext1"])("rejects hidden or invalid identity %s", async (phone) => {
  expect(visiblePhone(phone)).toBeNull();
  expect(() => normalizedPhone(phone)).toThrow();
  expect(normalizePhone(phone)).toBeNull();
  await expect(submitCallback(new Request("https://example.test", { method: "POST", body: JSON.stringify({ phone, name: "test", for_whom: "self", timing: "now", consent: true }) }), {} as Env)).rejects.toMatchObject({ status: 422 });
});

it.each(["0501234567", "+972 50-123-4567", "972501234567", "(050) 123-4567"])("preserves valid identity %s", (phone) => {
  expect(visiblePhone(phone)).toBe("0501234567");
  expect(normalizedPhone(phone)).toBe("0501234567");
  expect(normalizePhone(phone)).toBe("0501234567");
});

it("rejects hidden IVR callers before any database or teacher access and hangs up after the prompt", async () => {
  const env = {} as Env;
  const s = { ...settings(env), projectEnabled: true, callbackSecret: "secret", systems: [{ phone: "0765673575", base: "/" }] };
  const url = "https://example.test?key=secret&PBXcallId=hidden&PBXnum=0765673575&PBXextensionPath=1&PBXphone=anonymous";
  const response = await handleCallback(new Request(url), env, s, "school");
  expect(response).toMatchObject({ type: "simpleMenu", files: [{ text: HIDDEN_CALLER_MESSAGE }], times: 1 });
  expect(await handleCallback(new Request(url + "&hiddenCallerEnd=END"), env, s, "school")).toEqual({ type: "hangup" });
});

it("uses a system instruction for basic translation and returns the spoken refusal without a transcript", async () => {
  const refusal = "אפשר לומר משפט אחר לתרגום.";
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ heard: "", translation: refusal, language: "he-IL" }) }] } }],
  }));
  const env = {} as Env;
  const result = await new BasicTranslator(env, settings(env), "English").translate(new Uint8Array(320), new AbortController().signal);
  const body = JSON.parse(fetch.mock.calls[0][1]?.body as string);
  expect(body.systemInstruction.parts[0].text).toBe(HAREDI_CONTENT_RULE);
  expect(body.systemInstruction.parts[1].text).toContain(NEUTRAL_HEBREW);
  expect(body.systemInstruction.parts[0].text).toContain("Translation: politely decline inappropriate input without transcribing or translating.");
  expect(body.systemInstruction.parts.map((part: { text: string }) => part.text).join("").split(HAREDI_CONTENT_RULE)).toHaveLength(2);
  expect(body.systemInstruction.parts[1].text).toContain("selected English");
  expect(body.contents).toEqual([{ role: "user", parts: [{ inline_data: { mime_type: "audio/wav", data: expect.any(String) } }] }]);
  expect(result).toMatchObject({ heard: "", text: refusal, language: "he-IL" });
});

it("requests a male TTS voice for the basic translator and keeps male selection on fallback", async () => {
  vi.spyOn(google, "googleToken").mockResolvedValue({ token: "test" });
  const post = vi.spyOn(google, "postJson").mockResolvedValue({ audioContent: "" });
  const env = {} as Env;
  const translator = new BasicTranslator(env, settings(env));
  await translator.speak("Hello", "en");
  expect(post.mock.calls[0][1]).toMatchObject({ voice: { languageCode: "en-US", ssmlGender: "MALE" } });
  post.mockRejectedValueOnce({ status: 400 });
  await translator.speak("שלום", "he", "Standard-B");
  expect(post.mock.calls[1][1]).toMatchObject({ voice: { languageCode: "he-IL", name: "he-IL-Standard-B" } });
  expect(post.mock.calls[2][1]).toMatchObject({ voice: { languageCode: "he-IL", ssmlGender: "MALE" } });
});

function session() {
  const pbx = { send: vi.fn(), close: vi.fn() };
  const env = {} as Env;
  const tutor = new TutorSession(pbx as unknown as WebSocket, env, settings(env), "owner") as any;
  tutor.artifact = { setup_message: { setup: { model: "model", sessionResumption: {} } } };
  tutor.progress = { logDiagnostic: vi.fn().mockResolvedValue(undefined) };
  tutor.ai = { resumeHandle: "resume-handle", close: vi.fn() };
  return { tutor, pbx };
}

it.each([240000, 30000, 61044])("ends a %s-ms allowance with a recording and no extra Gemini turn", async allowanceMs => {
  vi.useFakeTimers();
  const { tutor } = session();
  const ai = new GeminiLive("wss://example.test", "test", {});
  const send = vi.spyOn(ai, "send").mockImplementation(() => {});
  tutor.ai = ai;
  tutor.controls = { ...controlsFromSettings(false), idle_timeout_seconds: 1 };
  tutor.meteredAt = Date.now();
  tutor.allowanceMs = allowanceMs;
  tutor.freeTrial = true;
  tutor.profileId = "isaac-basic";
  vi.setSystemTime(tutor.meteredAt + allowanceMs - 25500);
  tutor.lastInput = tutor.lastHuman = Date.now();
  const running = tutor.watchdog().catch(() => {});
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(tutor.finalNotice).toBeNull();
  expect(tutor.reason).toBe("");
  vi.setSystemTime(tutor.meteredAt + allowanceMs - 500);
  tutor.lastInput = tutor.lastHuman = Date.now();
  await vi.advanceTimersByTimeAsync(500);
  await running;
  expect(send).not.toHaveBeenCalled();
  expect(tutor.finalSent).toBe(true);
  expect(tutor.finalNotice).toBe("renew");
  expect(tutor.returnPath).toBe("/99/88");
  expect(tutor.reason).toBe("hard_time_limit");
});

it.each(["portal", "other teacher", "other destination"])("does not promise a packages transfer for %s", async mode => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.ai.prompt = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.profileId = mode === "other teacher" ? "other" : "isaac-basic";
  if (mode === "portal") tutor.portal = { customerId: "customer", teacherId: "teacher" };
  if (mode === "other destination") tutor.returnPath = "/2";
  tutor.allowanceMs = 30000;
  tutor.meteredAt = Date.now() - tutor.allowanceMs + (mode === "portal" ? 1000 : 0);
  const running = tutor.watchdog().catch(() => {});
  if (mode === "portal") {
    expect(tutor.ai.prompt).toHaveBeenCalledExactlyOnceWith(expect.not.stringContaining("נעבור לתפריט"));
    tutor.stopForAllowance();
  } else {
    expect(tutor.ai.prompt).not.toHaveBeenCalled();
  }
  await running;
  expect(tutor.returnPath).toBe(mode === "other destination" ? "/2" : null);
});

it("uses the neutral ending when the learner has another free call", async () => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.ai.prompt = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.freeTrial = tutor.freeFollowup = true;
  tutor.allowanceMs = 30000;
  tutor.meteredAt = Date.now() - tutor.allowanceMs;
  const running = tutor.watchdog().catch(() => {});
  await running;
  expect(tutor.ai.prompt).not.toHaveBeenCalled();
  expect(tutor.finalNotice).toBe("ended");
});

it("does not instruct an invented recap at the earlier closing stage", async () => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.ai.addContext = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.lessonDurationMs = 40000;
  tutor.allowanceMs = 120000;
  tutor.meteredAt = Date.now() - 30000;
  const running = tutor.watchdog().catch(() => {});
  expect(tutor.meter.learnerTurns).toBe(0);
  expect(tutor.ai.addContext).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("If no actual practice happened, do not give a practice recap"));
  expect(tutor.ai.addContext.mock.calls[0][0]).toContain("Report only observed results from this connection");
  expect(tutor.finalSent).toBe(false);
  tutor.stop();
  await running;
});

it.each([0, null])("does not request quota closing without an active allowance clock: %s", async clock => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.ai.prompt = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.allowanceMs = clock === 0 ? 0 : 240000;
  tutor.meteredAt = clock === null ? null : Date.now();
  const running = tutor.watchdog().catch(() => {});
  await vi.advanceTimersByTimeAsync(1000);
  expect(tutor.ai.prompt).not.toHaveBeenCalled();
  expect(tutor.finalSent).toBe(false);
  tutor.stop();
  await running;
});

it("prompts a browser lesson once before its hard limit and never selects a phone recording", async () => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.portal = { customerId: "learner", teacherId: "" };
  tutor.ai.prompt = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.allowanceMs = 240000;
  tutor.meteredAt = Date.now() - 214500;
  const running = tutor.watchdog().catch(() => {});
  expect(tutor.ai.prompt).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(tutor.ai.prompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("the hard call allowance is ending in at most 25 seconds"));
  expect(tutor.finalSent).toBe(true);
  expect(tutor.reason).toBe("");
  tutor.stopForAllowance();
  await running;
  expect(tutor.reason).toBe("hard_time_limit");
  expect(tutor.finalNotice).toBeNull();
});

it("ends the allowance even during Gemini reconnection without asking it to speak", async () => {
  vi.useFakeTimers();
  const { tutor } = session();
  tutor.ai.prompt = vi.fn();
  tutor.controls = controlsFromSettings(false);
  tutor.allowanceMs = 240000;
  tutor.meteredAt = Date.now() - 239500;
  tutor.reconnecting = Promise.resolve();
  const running = tutor.watchdog().catch(() => {});
  expect(tutor.ai.prompt).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  await running;
  expect(tutor.ai.prompt).not.toHaveBeenCalled();
  expect(tutor.finalNotice).toBe("ended");
  expect(tutor.reason).toBe("hard_time_limit");
});

it.each([false, true])("only bypasses the unfinished-intake end gate during quota closing: %s", async closing => {
  const { tutor } = session();
  tutor.controls = { ...controlsFromSettings(false), intake_pending: true };
  tutor.ai.addContext = vi.fn();
  tutor.finalSent = closing;
  expect(await tutor.recordTool({ name: "end_session", args: { reason: "task_completed" } })).toBe(closing);
  expect(tutor.reason).toBe(closing ? "model:task_completed" : "");
  expect(tutor.progress.logDiagnostic).toHaveBeenCalledTimes(closing ? 1 : 2);
  expect(tutor.progress.logDiagnostic).toHaveBeenCalledWith("", "", "task_completed_guard", expect.objectContaining({
    allowed: closing, condition: closing ? "quota_closing" : "intake_pending",
  }));
  expect(tutor.ai.addContext).toHaveBeenCalledTimes(closing ? 0 : 1);
});

it("plays the buffered goodbye and padded partial audio before finishing within the allowance", async () => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.reason = "model:task_completed";
  tutor.meteredAt = Date.now();
  tutor.allowanceMs = 1000;
  tutor.output = [new Uint8Array(FRAME_BYTES).fill(1), new Uint8Array(FRAME_BYTES).fill(2)];
  tutor.partial = new Uint8Array([3, 4]);
  tutor.abort.abort();
  const draining = tutor.drainFinalAudio();
  await vi.runAllTimersAsync();
  await draining;
  expect(pbx.send).toHaveBeenCalledTimes(13);
  expect(pbx.send.mock.calls[0][0]).toEqual(new Uint8Array(FRAME_BYTES).fill(1));
  expect(pbx.send.mock.calls[1][0]).toEqual(new Uint8Array(FRAME_BYTES).fill(2));
  const partial = new Uint8Array(FRAME_BYTES);
  partial.set([3, 4]);
  expect(pbx.send.mock.calls[2][0]).toEqual(partial);
  expect(Date.now() - tutor.meteredAt).toBe(13 * FRAME_MS);
});

it.each([0, 3 * FRAME_MS + 5])("does not drain goodbye audio beyond %s remaining milliseconds", async remaining => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.reason = "model:task_completed";
  tutor.allowanceMs = 240000;
  tutor.meteredAt = Date.now() - tutor.allowanceMs + remaining;
  tutor.output = Array.from({ length: 10 }, () => new Uint8Array(FRAME_BYTES));
  const draining = tutor.drainFinalAudio();
  await vi.runAllTimersAsync();
  await draining;
  expect(pbx.send).toHaveBeenCalledTimes(Math.floor(remaining / FRAME_MS));
  expect(Date.now()).toBeLessThanOrEqual(tutor.meteredAt + tutor.allowanceMs);
});

it("rejects a hidden router stream with speech and hangup before Gemini, identity, or quota access", async () => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.s.routerChannels = ["router"];
  const connect = vi.spyOn(GeminiLive.prototype, "connect");
  const speak = vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(320));
  const denial=vi.spyOn(staticGoogle,"fixedDenialWav").mockResolvedValue(wav(new Uint8Array(320),8000));
  const running = tutor.run(JSON.stringify({ type: "start", token: "router", callId: "hidden", caller: "", format: "pcm16;rate=8000;ch=1" }), null, true);
  await vi.runAllTimersAsync();
  await running;
  expect(connect).not.toHaveBeenCalled();
  expect(speak).not.toHaveBeenCalled();
  expect(denial.mock.calls[0][0]).toBe(HIDDEN_CALLER_MESSAGE);
  expect(pbx.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "hangup" }));
  expect(pbx.close).toHaveBeenCalledWith(1000, "session ended");
});

it.each([true, false])("plays the generic failure before bot selection only on an authenticated router stream: %s", async authenticated => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.s.routerChannels = ["router"];
  const verified=vi.spyOn(staticGoogle,"fixedTerminalWav").mockResolvedValue(wav(noticePcm("fault"),8000));
  const connect = vi.spyOn(GeminiLive.prototype, "connect");
  const speak = vi.spyOn(BasicTranslator.prototype, "speak");
  const running = tutor.run(JSON.stringify({ type: "start", token: authenticated ? "router" : "invalid", callId: "call", caller: "0501234567", format: "pcm16;rate=8000;ch=1" }), null, true);
  await vi.runAllTimersAsync();
  await running;
  expect(connect).not.toHaveBeenCalled();
  expect(speak).not.toHaveBeenCalled();
  expect(verified).toHaveBeenCalledTimes(authenticated?1:0);
  if (authenticated) expect(pbx.send).toHaveBeenNthCalledWith(1, noticePcm("fault").slice(0, FRAME_BYTES));
  else expect(pbx.send).toHaveBeenCalledOnce();
  expect(pbx.send).toHaveBeenLastCalledWith(JSON.stringify(authenticated ? { type:"transfer_extension", target:tutor.extension("/4") } : { type:"hangup" }));
});

it("reconnects with the same setup and resumption handle and excludes the gap", async () => {
  const { tutor } = session();
  const connect = vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
  await tutor.reconnectGemini();
  expect(connect).toHaveBeenCalledExactlyOnceWith(5000);
  expect(tutor.ai.setup).toEqual({ setup: { model: "model", sessionResumption: { handle: "resume-handle" } } });
  expect(tutor.failureStarted).toBeNull();
  expect(tutor.reason).toBe("");
  expect(tutor.finalMessage).toBeNull();
  expect(tutor.finalNotice).toBeNull();
});

it.each([{ history: [] }, { history: [{ role: "learner", text: "hello" }] }])("prompts an audible continuation without a resumption handle and with history $history", async ({ history }) => {
  const { tutor } = session();
  tutor.ai.resumeHandle = null;
  tutor.meter.transcript.push(...history);
  vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
  const send = vi.spyOn(GeminiLive.prototype, "send").mockImplementation(() => {});
  await tutor.reconnectGemini();
  expect(send).toHaveBeenCalledWith({ clientContent: {
    turns: [{ role: "user", parts: [{ text: "Continue the interrupted lesson without repeating the greeting. Recent conversation: " + JSON.stringify(history) }] }],
    turnComplete: true,
  } });
});

it.each([false, true])("unexpected closure retries twice and records exhaustion (browser=%s)", async browser => {
  const { tutor } = session();
  if (browser) tutor.portal = { customerId: "learner", teacherId: "" };
  tutor.ai.next = vi.fn().mockResolvedValue({ type: "closed" });
  const connect = vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValue(new Error("offline"));
  await tutor.aiToOutput();
  expect(connect).toHaveBeenCalledTimes(2);
  expect(tutor.finalNotice).toBe(browser ? null : "fault");
  expect(tutor.reason).toBe("gemini_reconnect_exhausted");
  expect(tutor.failureStarted).not.toBeNull();
  expect(tutor.progress.logDiagnostic).toHaveBeenCalledWith("", "", "gemini_reconnect_exhausted", { attempts: 2 });
});

it("requests playback preservation when Gemini sends a graceful go-away", async () => {
  const { tutor } = session();
  tutor.ai.next = vi.fn().mockResolvedValue({ type: "go_away", detail: {} });
  const reconnect = vi.spyOn(tutor, "reconnectGemini").mockImplementation(async () => { tutor.abort.abort(); });
  await tutor.aiToOutput();
  expect(reconnect).toHaveBeenCalledExactlyOnceWith(true);
});

it.each([true, false])("preserves buffered and partial playback only for graceful reconnection: %s", async (graceful) => {
  const { tutor } = session();
  const output = [new Uint8Array(320).fill(1)];
  const partial = new Uint8Array([2, 3]);
  const carry = new Uint8Array([4, 5]);
  tutor.output = output;
  tutor.partial = partial;
  tutor.carry = carry;
  vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
  await tutor.reconnectGemini(graceful);
  expect(tutor.output).toEqual(graceful ? output : []);
  expect(tutor.partial).toEqual(graceful ? partial : new Uint8Array());
  expect(tutor.carry).toEqual(graceful ? carry : new Uint8Array());
});

it("turns a mid-call provider error into a recoverable closure", async () => {
  const ai = new GeminiLive("wss://example.test", "test", {});
  (ai as any).dispatch({ error: { code: 503 } });
  expect(await ai.next()).toEqual({ type: "closed" });
});

it("does not reconnect or apologize after intentional cancellation", async () => {
  const { tutor } = session();
  tutor.abort.abort();
  const connect = vi.spyOn(GeminiLive.prototype, "connect");
  await tutor.reconnectGemini();
  expect(connect).not.toHaveBeenCalled();
  expect(tutor.finalMessage).toBeNull();
  expect(tutor.finalNotice).toBeNull();
});

it("ends the phone call with the bundled fault notice after all lesson models fail", async () => {
  const { tutor } = session();
  tutor.ai.next = vi.fn().mockResolvedValue({ type: "cascade_llm_unavailable", since: 1234 });
  const reconnect = vi.spyOn(tutor, "reconnectGemini");
  await tutor.aiToOutput();
  expect(tutor.abort.signal.aborted).toBe(true);
  expect(tutor.reason).toBe("cascade_llm_unavailable");
  expect(tutor.failureStarted).toBe(1234);
  expect(tutor.finalNotice).toBe("fault");
  expect(reconnect).not.toHaveBeenCalled();
});

it.each([["gemini_budget_reached", "overload"], ["system_busy", "overload"], ["gemini_guard_unavailable", "fault"]])("plays the bundled %s notice at phone cadence without TTS", async (reason, notice) => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  const fetch = vi.spyOn(globalThis, "fetch");
  const speak = vi.spyOn(BasicTranslator.prototype, "speak");
  tutor.stopForBudget(reason);
  expect(tutor.reason).toBe(reason);
  expect(tutor.finalNotice).toBe(notice);
  const pcm = noticePcm(notice as "fault" | "overload");
  const playing = tutor.playFinalNotice(tutor.finalNotice);
  expect(pbx.send).toHaveBeenCalledExactlyOnceWith(pcm.slice(0, FRAME_BYTES));
  await vi.runAllTimersAsync();
  await playing;
  expect(pbx.send).toHaveBeenCalledTimes(Math.ceil(pcm.length / FRAME_BYTES));
  expect(pbx.send.mock.calls.every(([frame]) => frame.length === FRAME_BYTES)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  expect(speak).not.toHaveBeenCalled();
});

it("plays independent Cloud TTS audio at phone cadence, including a padded final frame", async () => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(322).fill(1));
  const playing = tutor.speakFinalMessage(CALL_FAILURE_MESSAGE);
  await vi.runAllTimersAsync();
  await playing;
  expect(pbx.send).toHaveBeenCalledTimes(2);
  expect(pbx.send.mock.calls[1][0]).toHaveLength(320);
});

it("logs a failed independent prompt without preventing clean termination", async () => {
  const { tutor } = session();
  tutor.callId = "call";
  vi.spyOn(BasicTranslator.prototype, "speak").mockRejectedValue(new Error("tts offline"));
  await tutor.speakFinalMessage(CALL_FAILURE_MESSAGE);
  expect(tutor.progress.logDiagnostic).toHaveBeenCalledWith("", "call", "failure_prompt_failed");
});

it("plays an independent apology for a failed cascade call and does not call the conversation model", async () => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.cascadeConfig = { sonioxKey:"stt", openrouterKey:"llm", inworldKey:"tts", model:"mock", voice:"Amos" };
  // 966 bytes at 24 kHz become 322 bytes at 8 kHz (two telephone frames).
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({result:{audioContent:b64encode(new Uint8Array(966).fill(1))}})+"\n"));
  const playing = tutor.speakFinalMessage(CALL_FAILURE_MESSAGE);
  await vi.runAllTimersAsync();
  await playing;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toContain("api.inworld.ai/tts/");
  expect(pbx.send).toHaveBeenCalledTimes(2);
});

it("falls back to independent Cloud TTS if cascade speech fails", async () => {
  vi.useFakeTimers();
  const { tutor, pbx } = session();
  tutor.cascadeConfig = { sonioxKey:"stt", openrouterKey:"llm", inworldKey:"tts", model:"mock", voice:"Amos" };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null,{status:503}));
  const fallback=vi.spyOn(BasicTranslator.prototype,"speak").mockResolvedValue(new Uint8Array(320).fill(1));
  const playing = tutor.speakFinalMessage(CALL_FAILURE_MESSAGE);
  await vi.runAllTimersAsync();
  await playing;
  expect(fallback).toHaveBeenCalledWith(CALL_FAILURE_MESSAGE,"he-IL");
  expect(pbx.send).toHaveBeenCalledTimes(1);
});
