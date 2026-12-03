/** The pilot requests mono, signed LINEAR16 WAV at 24 kHz. Reject a
 * different returned format rather than play it at the wrong rate. */
export type ChirpWavDiagnostics = {
  sampleRateHz: 24000;
  channels: 1;
  bitsPerSample: 16;
  samples: number;
  durationMs: number;
  peakAbsolute: number;
  fullScaleSamples: number;
};

const PCM_GUID = [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];

function invalid(reason: string): never {
  // No input text, audio, key, or raw response appears in the error.
  throw new Error("google_tts_invalid_chirp_wav_" + reason);
}

export function decodeChirpWav(bytes: Uint8Array): { pcm: Uint8Array; diagnostics: ChirpWavDiagnostics } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") invalid("riff");
  const end = view.getUint32(4, true) + 8;
  if (end < 12 || end > bytes.length) invalid("truncated");
  let format = false;
  let pcm: Uint8Array | undefined;
  for (let offset = 12; offset < end;) {
    if (offset + 8 > end) invalid("truncated");
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > end) invalid("truncated");
    if (id === "fmt ") {
      if (format || size < 16) invalid("format");
      const encoding = view.getUint16(start, true);
      if (encoding === 0xfffe) {
        // WAVE_FORMAT_EXTENSIBLE can represent the same mono PCM16 format.
        if (size < 40 || view.getUint16(start + 16, true) < 22 ||
          view.getUint16(start + 16, true) + 18 > size ||
          view.getUint16(start + 18, true) !== 16 ||
          PCM_GUID.some((v, i) => bytes[start + 24 + i] !== v)) invalid("encoding");
      } else if (encoding !== 1) invalid("encoding");
      if (view.getUint16(start + 2, true) !== 1) invalid("channels");
      if (view.getUint32(start + 4, true) !== 24000) invalid("rate");
      if (view.getUint16(start + 14, true) !== 16 ||
        view.getUint16(start + 12, true) !== 2 ||
        view.getUint32(start + 8, true) !== 48000) invalid("pcm16");
      format = true;
    } else if (id === "data" && pcm === undefined) {
      if (!format || !size || size % 2) invalid("data");
      pcm = bytes.slice(start, start + size);
    }
    offset = next;
  }
  if (!format || !pcm) invalid("missing_chunk");
  let peakAbsolute = 0, fullScaleSamples = 0;
  const samples = pcm.length / 2;
  const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let i = 0; i < samples; i++) {
    const sample = data.getInt16(i * 2, true);
    peakAbsolute = Math.max(peakAbsolute, Math.abs(sample));
    // Full-scale samples are a clipping indicator, not proof of audible
    // clipping. Preserve the valid response byte-for-byte.
    if (sample === 32767 || sample === -32768) fullScaleSamples++;
  }
  return { pcm, diagnostics: {
    sampleRateHz: 24000, channels: 1, bitsPerSample: 16, samples,
    durationMs: samples / 24, peakAbsolute, fullScaleSamples,
  } };
}
