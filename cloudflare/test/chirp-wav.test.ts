import { describe, expect, it, vi } from "vitest";
import { b64encode, concat, wav } from "../src/audio";
import { decodeChirpWav } from "../src/chirp-wav";
import { synthesizeGoogleStandard } from "../src/pbx-pilot-google";

function pcm(samples: number[]) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((value, i) => view.setInt16(i * 2, value, true));
  return bytes;
}
function header(bytes: Uint8Array) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function tag(name: string) { return Uint8Array.from(Array.from(name).map(c => c.charCodeAt(0))); }
function chunk(name: string, body: Uint8Array) {
  const size = new Uint8Array(4);
  header(size).setUint32(0, body.length, true);
  return concat([tag(name), size, body, new Uint8Array(body.length % 2)]);
}
function riff(chunks: Uint8Array[]) {
  const body = concat([tag("WAVE"), ...chunks]);
  return chunk("RIFF", body);
}

describe("pilot Chirp provider WAV guard", () => {
  it("preserves signed PCM exactly and measures full-scale samples as a clipping indicator", () => {
    const audio = pcm([0, 32767, -32768, 4, -5, 16384]);
    const result = decodeChirpWav(wav(audio, 24000));
    expect(result.pcm).toEqual(audio);
    expect(result.diagnostics).toEqual({
      sampleRateHz: 24000, channels: 1, bitsPerSample: 16, samples: 6,
      durationMs: .25, peakAbsolute: 32768, fullScaleSamples: 2,
    });
  });
  it("accepts valid odd-padded unknown chunks and WAVE_FORMAT_EXTENSIBLE PCM", () => {
    const source = wav(pcm([10, -10]), 24000);
    const fmt = new Uint8Array(40);
    fmt.set(source.slice(20, 36));
    const view = header(fmt);
    view.setUint16(0, 0xfffe, true);
    view.setUint16(16, 22, true);
    view.setUint16(18, 16, true);
    view.setUint32(20, 4, true);
    fmt.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 24);
    const result = decodeChirpWav(riff([
      chunk("JUNK", Uint8Array.of(9)), chunk("fmt ", fmt), chunk("data", pcm([10, -10])),
    ]));
    expect(result.pcm).toEqual(pcm([10, -10]));
    expect(result.diagnostics).toMatchObject({ samples: 2, peakAbsolute: 10, fullScaleSamples: 0 });
    view.setUint8(24, 3);
    expect(() => decodeChirpWav(riff([chunk("fmt ", fmt), chunk("data", pcm([1]))]))).toThrow("_encoding");
  });
  it("fails closed on wrong sample rate, channel layout, encoding and sample width", () => {
    expect(() => decodeChirpWav(wav(pcm([1]), 16000))).toThrow("_rate");
    const stereo = wav(pcm([1, 2]), 24000);
    header(stereo).setUint16(22, 2, true);
    expect(() => decodeChirpWav(stereo)).toThrow("_channels");
    const float = wav(pcm([1]), 24000);
    header(float).setUint16(20, 3, true);
    expect(() => decodeChirpWav(float)).toThrow("_encoding");
    const badWidth = wav(pcm([1]), 24000);
    header(badWidth).setUint16(34, 8, true);
    expect(() => decodeChirpWav(badWidth)).toThrow("_pcm16");
  });
  it("rejects malformed/truncated, absent-format and odd-byte payloads", () => {
    expect(() => decodeChirpWav(Uint8Array.of(1, 2, 3))).toThrow("_riff");
    expect(() => decodeChirpWav(wav(pcm([1, 2]), 24000).slice(0, -1))).toThrow("_truncated");
    expect(() => decodeChirpWav(riff([chunk("data", pcm([1]))]))).toThrow("_data");
    const fmt = wav(pcm([1]), 24000).slice(20, 36);
    expect(() => decodeChirpWav(riff([chunk("fmt ", fmt)]))).toThrow("_missing_chunk");
    expect(() => decodeChirpWav(riff([chunk("fmt ", fmt), chunk("data", Uint8Array.of(1))]))).toThrow("_data");
  });
  it("checks each mixed native Chirp run, leaving the existing Standard path unchanged", async () => {
    const calls: any[] = [];
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      return Response.json({ audioContent: b64encode(wav(pcm([1, 2]), body.voice.languageCode === "he-IL" ? 24000 : 16000)) });
    }) as unknown as typeof fetch;
    const logger = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(synthesizeGoogleStandard(mock, "fake", "chirp-mix-orus", "המילה her. Pizza for her.", new AbortController().signal)).rejects.toThrow("_rate");
      expect(calls.map(c => c.voice.name)).toEqual(["he-IL-Chirp3-HD-Orus", "en-US-Chirp3-HD-Orus"]);
      expect(calls[1].input.text).toBe("her. Pizza for her.");
      expect(logger).toHaveBeenCalledWith("pilot_chirp_wav", expect.objectContaining({ sampleRateHz: 24000, fullScaleSamples: 0 }));
      expect(JSON.stringify(logger.mock.calls)).not.toContain("her");
      await expect(synthesizeGoogleStandard(mock, "fake", "en-US-Standard-J", "hello", new AbortController().signal)).resolves.toEqual(pcm([1, 2]));
    } finally { logger.mockRestore(); }
  });
});
