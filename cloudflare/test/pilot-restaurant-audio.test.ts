import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/pilot-assets/piper-joe.pcm", async () => {
  const data = await readFile(new URL("../src/pilot-assets/piper-joe.pcm", import.meta.url));
  return { default: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
});

import { piperJoeForPilot } from "../src/pilot-restaurant-audio";
import { downsample24kTo8k } from "../src/audio";

describe("pilot 888 Piper clips", () => {
  it("plays the English greeting, menu and all order outcomes at the phone rate", async () => {
    const phrases = ["Hi! What can I get you to drink?"];
    for (const drink of ["cola", "coke", "water"]) {
      phrases.push(`Yes, we have ${drink}.`);
      for (const order of [drink, `${drink} without ice`]) {
        phrases.push(`Here's your ${order}.`, `Here you go. One ${order}.`, `There you are. One ${order}.`);
      }
    }
    for (const text of phrases) {
      const audio = await piperJoeForPilot.synthesize(text, new AbortController().signal);
      const [phoneAudio, remainder] = downsample24kTo8k(audio, new Uint8Array());
      expect(phoneAudio.byteLength).toBeGreaterThan(8000);
      expect(remainder).toHaveLength(0);
    }
  });

  it("fails before emitting audio for an unsupported turn or cancellation", async () => {
    await expect(piperJoeForPilot.synthesize("שלום", new AbortController().signal))
      .rejects.toThrow("restaurant_voice_unavailable");
    const stopped = new AbortController();
    stopped.abort();
    await expect(piperJoeForPilot.synthesize("Hi! What can I get you to drink?", stopped.signal))
      .rejects.toThrow();
  });
});
