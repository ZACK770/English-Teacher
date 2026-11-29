import { b64decode, b64encode, wav, wavToPcm } from "./audio";
import type { Env } from "./env";
import { googleToken, postJson } from "./google";

async function within<T>(signal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  deadline.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(deadline.reason);
    deadline.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([stopped, operation(deadline)]);
  } finally {
    deadline.removeEventListener("abort", abort);
  }
}

export async function whisperTurn(ai: NonNullable<Env["AI"]>, pcm: Uint8Array, signal: AbortSignal) {
  const result = await within(signal, () =>
    ai.run("@cf/openai/whisper-large-v3-turbo", {
      audio: b64encode(wav(pcm, 16000)), task: "transcribe", vad_filter: true, condition_on_previous_text: false,
    }));
  return result.text?.trim() ?? "";
}

export async function googleFallbackSpeech(env: Env, text: string, signal: AbortSignal, speed?: number) {
  const { token, project } = await within(signal, () => googleToken(env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON, env.GOOGLE_TTS_PROJECT));
  const languageCode = /\p{Script=Hebrew}/u.test(text) ? "he-IL" : "en-US";
  const name = languageCode === "he-IL" ? "he-IL-Standard-B" : "en-US-Standard-J";
  const headers: Record<string, string> = { Authorization: "Bearer " + token };
  if (project) headers["x-goog-user-project"] = project;
  const data = await postJson("https://texttospeech.googleapis.com/v1/text:synthesize", {
    input: { text }, voice: { languageCode, name },
    audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000, speakingRate: speed },
  }, headers, 5000, signal);
  const pcm = wavToPcm(b64decode(data.audioContent ?? ""));
  if (!pcm.length || pcm.length % 2) throw new Error("google_tts_invalid_audio");
  return pcm;
}
