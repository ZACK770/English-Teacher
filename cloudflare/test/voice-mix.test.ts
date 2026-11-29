import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { cascadeForMix, resolveVoiceMix, voiceMixInput } from "../src/voice-mix";

const base = { model: "qwen/test", voice: "Amos" };
const keys = { PBX_PILOT_SONIOX_KEY: "stt", PBX_PILOT_OPENROUTER_KEY: "model" } as Env;

describe("voice mix", () => {
  it("validates the ranges and leaves non-voice data out of a resolved mix", () => {
    const mix = voiceMixInput.parse({ ...base, speed: 1.2, temperature: 0, languages: ["he", "he", "en"], capture: true, base_prompt: "secret" });
    expect(resolveVoiceMix(mix)).toEqual({
      ...base, speed: 1.2, temperature: 0, languages: ["he", "en"], speech: "inworld", interruption: "adaptive",
      tuning: { energyThreshold: 1200, minSoundMs: 500, resumeSilenceMs: 420 },
    });
    expect(voiceMixInput.safeParse({ ...base, speed: 2, endpointMs: 400 }).success).toBe(false);
  });

  it("checks credentials for the selected speech provider only", () => {
    const google = { ...base, speech: "google" as const, voice: "he-IL-Standard-B" };
    expect(cascadeForMix(keys, base)).toBeNull();
    expect(cascadeForMix(keys, google)).toBeNull();
    expect(cascadeForMix(keys, google, "tts")).toMatchObject({ speech: "google", googleKey: "tts", speed: 1 });
    expect(cascadeForMix(keys, { ...google, voice: "Amos" }, "tts")).toBeNull();
  });

  it("accepts legacy numeric-string endpoints while rejecting unsupported timings", () => {
    expect(voiceMixInput.parse({ ...base, endpointMs: "700" }).endpointMs).toBe(700);
    expect(voiceMixInput.parse({ ...base, endpointMs: null }).endpointMs).toBeNull();
    expect(voiceMixInput.safeParse({ ...base, endpointMs: "750" }).success).toBe(false);
  });
});
