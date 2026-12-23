import { isBlueVoice, type BlueVoice } from "./blue-voices";
import {blueSpeech} from "./plan-speech";
import type { CascadeConfig } from "./cascade";
import type { Env } from "./env";

// One mutable object per call, shared across notices, reconnects and turns.
export type SchoolBlue = {
  blueVoice: BlueVoice;
  address?: "male" | "female";
  pendingChoice?: BlueVoice;
  blueUrl: string;
  blueToken: string;
  failed: boolean;
  slow?: boolean;
  chosen?: boolean;
  onChoice?: (voice: BlueVoice) => void;
};

export async function schoolBlue(config: CascadeConfig, env: Pick<Env, "BLUE_TTS_URL" | "BLUE_TTS_TOKEN">,
  reserve: () => Promise<boolean>): Promise<CascadeConfig> {
  // Never trust slot state from a voice settings response or another call.
  const { blue: _previous, ...base } = config;
  const blueUrl = env.BLUE_TTS_URL, blueToken = env.BLUE_TTS_TOKEN;
  if (!blueUrl || !blueToken || !base.inworldKey || base.googleKey ||
      base.speech === "soniox" || base.speech === "google") return base;
  try {
    const url = new URL(blueUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return base;
    if (!await reserve()) return base;
  } catch { return base; }
  return { ...base, blue: { blueVoice: ["Amos", "Adrian"].includes(base.voice) ? "daniel" : "noa",
    blueUrl, blueToken, failed: false } };
}

// Blue returns signed PCM16 little-endian mono at 24 kHz, without a WAV header.
export async function streamSchoolBlue(request: typeof fetch, config: SchoolBlue, text: string, signal: AbortSignal, emit: (pcm: Uint8Array) => void) {
  const {blueUrl, blueToken, blueVoice} = config;
  if (!blueUrl || !blueToken || !isBlueVoice(blueVoice)) throw Error("blue_config");
  const url = new URL(blueUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw Error("blue_url");
  const timeout = new AbortController();
  const combined = AbortSignal.any([signal, timeout.signal]);
  let timer = setTimeout(() => timeout.abort(), 2500);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, done = false;
  const cancel = () => { void reader?.cancel().catch(() => {}); };
  try {
    combined.throwIfAborted();
    const res = await request(blueUrl, {
      method: "POST", signal: combined, redirect: "manual",
      headers: {Authorization: "Bearer " + blueToken, "Content-Type": "application/json"},
      body: JSON.stringify({text: blueSpeech(text), voice: blueVoice, ...(config.slow ? {slow:true} : {})})
    });
    const type = (res.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    const delivered = res.headers.get("X-Blue-Voice");
    if ((delivered !== null && delivered !== blueVoice) || res.status !== 200 || !res.body || !["audio/pcm", "application/octet-stream", "audio/raw"].includes(type)) {
      void res.body?.cancel().catch(() => {});
      throw Error("blue_response");
    }
    reader = res.body.getReader();
    combined.addEventListener("abort", cancel, {once:true});
    let carry = -1, bytes = 0;
    while (true) {
      combined.throwIfAborted();
      const chunk = await reader.read();
      combined.throwIfAborted();
      if (chunk.done) { done = true; break; }
      if (!chunk.value?.length) continue;
      let pcm = chunk.value;
      if (carry >= 0) {
        pcm = new Uint8Array(pcm.length + 1);
        pcm[0] = carry;
        pcm.set(chunk.value, 1);
      }
      carry = pcm.length % 2 ? pcm[pcm.length - 1] : -1;
      if (carry >= 0) pcm = pcm.subarray(0, pcm.length - 1);
      bytes += pcm.length;
      if (bytes > 48000 * 120) throw Error("blue_length");
      if (pcm.length) {
        clearTimeout(timer);
        timer = setTimeout(() => timeout.abort(), 6000);
        emit(pcm);
      }
    }
    if (!bytes || carry >= 0) throw Error("blue_invalid_pcm");
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", cancel);
    if (!done) cancel();
    reader?.releaseLock();
  }
}
