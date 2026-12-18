import { describe, expect, it, vi } from "vitest";
import { CascadeLive } from "../src/cascade";
import type { Env } from "../src/env";
import { SessionMeter } from "../src/meter";
import { MICROSOFT_TRANSCRIPTION_MODEL, microsoftTranscriptionKey, transcribeMicrosoft } from "../src/microsoft-transcription";

describe("Microsoft transcription", () => {
  it("enables the configured surfaces only with a dedicated credential", () => {
    const env = { OPENROUTER_TRANSCRIPTION_API_KEY: "test-key", MICROSOFT_TRANSCRIPTION_MODE: "service" } as Env;
    expect(microsoftTranscriptionKey(env, "service")).toBe("test-key");
    expect(microsoftTranscriptionKey(env, "lesson")).toBeUndefined();
    expect(microsoftTranscriptionKey({ ...env, MICROSOFT_TRANSCRIPTION_MODE: "all" }, "lesson")).toBe("test-key");
    expect(microsoftTranscriptionKey({ ...env, OPENROUTER_TRANSCRIPTION_API_KEY: " ", PBX_PILOT_OPENROUTER_KEY: "other" }, "service")).toBeUndefined();
  });

  it("sends telephone encodings and never follows a redirect", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ text: " שלום ", usage: { cost: 0.0001 } }));
    const signal = new AbortController().signal;
    const result = await transcribeMicrosoft("test-key", Uint8Array.of(42), "mp3", signal, {
      language: "he", terms: [" שלום ", "שלום"],
    }, fetcher);
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(request?.redirect).toBe("manual");
    expect(JSON.parse(String(request?.body))).toEqual({
      model: MICROSOFT_TRANSCRIPTION_MODEL,
      input_audio: { format: "mp3", data: "Kg==" },
      language: "he", keyterms: ["שלום"],
    });
    expect(result).toMatchObject({ text: "שלום", costUsd: 0.0001 });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: "https://invalid.test" } }));
    await expect(transcribeMicrosoft("test-key", Uint8Array.of(42), "wav", signal, {}, fetcher)).rejects.toThrow("microsoft_transcription_http_307");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not send audio after cancellation and rejects malformed replies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ text: { sensitive: "ignore" } }));
    const run = (signal: AbortSignal) => transcribeMicrosoft("test-key", Uint8Array.of(0), "wav", signal, {}, fetcher);
    await expect(run(AbortSignal.abort())).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(run(new AbortController().signal)).rejects.toThrow("microsoft_transcription_invalid_result");
  });

  it("records provider-reported Microsoft cost separately from Soniox estimates", () => {
    const meter = new SessionMeter();
    meter.useCascade("microsoft");
    meter.inputAudioBytes = 32000 * 60;
    expect(meter.cascadeCosts()).toMatchObject({ stt_estimated_usd: 0, stt_reported_usd: null });
    meter.recordUsage({ cascade_stt_usd: 0.003, cascade_llm_usd: 0.002 });
    expect(meter.cascadeCosts()).toMatchObject({ stt_provider: "microsoft", stt_estimated_usd: 0, stt_reported_usd: 0.003, total: 0.005 });
  });

  it.each([false, true])("routes completed phone turns, with a bounded Whisper fallback (%s)", async fail => {
    const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).endsWith("/audio/transcriptions")) {
        return fail ? new Response(null, { status: 429 }) : Response.json({ text: "שלום, good morning" });
      }
      return new Response("data: [DONE]\n\n");
    });
    const transcribe = vi.fn(async () => "שלום, good morning");
    const report = vi.fn();
    const engine = new CascadeLive({
      sonioxKey: "soniox", microsoftTranscriptionKey: "microsoft", openrouterKey: "llm", inworldKey: "tts", model: "test", voice: "test",
    }, {}, request, undefined, undefined, undefined, { transcribe, report });
    try {
      await engine.connect();
      const feed = () => {
        engine.sendAudio(new Uint8Array(new Int16Array(3200).fill(3000).buffer));
        engine.sendAudio(new Uint8Array(19200));
      };
      const nextTranscript = async () => {
        for (;;) {
          const event = await engine.next();
          if (event.type === "transcript") return event;
          if (event.type === "closed") throw new Error("The lesson closed before transcription");
        }
      };
      engine.sendAudio(new Uint8Array(32000));
      expect(request).not.toHaveBeenCalled();
      feed();
      expect(await nextTranscript()).toMatchObject({ text: "שלום, good morning", role: "learner", finished: true });
      if (fail) {
        feed();
        await nextTranscript();
        expect(transcribe).toHaveBeenCalledTimes(2);
        expect(report).toHaveBeenCalledWith("microsoft", "microsoft_switched_to_whisper");
      } else expect(transcribe).not.toHaveBeenCalled();
      expect(request.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"))).toHaveLength(1);
      expect(request.mock.calls.some(([url]) => String(url).includes("soniox.com"))).toBe(false);
    } finally { engine.close(); }
  });
});
