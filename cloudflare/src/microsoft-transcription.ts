import { b64encode } from "./audio";
import type { Env } from "./env";

export const MICROSOFT_TRANSCRIPTION_MODEL = "microsoft/mai-transcribe-2.5";
const endpoint = "https://openrouter.ai/api/v1/audio/transcriptions";
type Surface = "lesson" | "service";

export function microsoftTranscriptionKey(env: Env, surface: Surface) {
  const mode = env.MICROSOFT_TRANSCRIPTION_MODE;
  if (mode !== "all" && (mode !== "service" || surface !== "service")) return undefined;
  return env.OPENROUTER_TRANSCRIPTION_API_KEY?.trim() || undefined;
}

export type MicrosoftRecognition = {
  text: string;
  elapsedMs: number;
  costUsd?: number;
};

export async function transcribeMicrosoft(
  key: string,
  audio: Uint8Array,
  format: "wav" | "mp3",
  signal: AbortSignal,
  options: { language?: "he" | "en"; terms?: string[]; timeoutMs?: number } = {},
  request: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<MicrosoftRecognition> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 3500)]);
  deadline.throwIfAborted();
  const terms = [...new Set(options.terms?.map(term => term.trim()).filter(term => term.length > 0 && term.length <= 100))].slice(0, 100);
  const started = Date.now();
  const response = await request(endpoint, {
    method: "POST",
    // A redirect must never forward the API key or the caller's audio.
    redirect: "manual",
    signal: deadline,
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MICROSOFT_TRANSCRIPTION_MODEL,
      input_audio: { format, data: b64encode(audio) },
      ...(options.language ? { language: options.language } : {}),
      ...(terms.length ? { keyterms: terms } : {}),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error("microsoft_transcription_http_" + response.status);
  }
  const result = await response.json<{ text?: unknown; usage?: { cost?: unknown } }>();
  deadline.throwIfAborted();
  if (typeof result?.text !== "string" || result.text.length > (format === "mp3" ? 12_000 : 4_000)) {
    throw new Error("microsoft_transcription_invalid_result");
  }
  const cost = result.usage?.cost;
  return {
    text: result.text.trim(),
    elapsedMs: Date.now() - started,
    ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
  };
}
