import { z } from "zod";
import { concat } from "./audio";
import { speechRuns } from "./speech-language";
import { googleStandardVoices } from "./pbx-pilot-google";

export const sonioxVoices = ["Adrian"] as const;
const fallbackVoice = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("soniox"), voice: z.enum(sonioxVoices) }),
  z.object({ provider: z.literal("google"), voice: z.string().refine(id => googleStandardVoices.some(voice => voice.id === id)) }),
]);
const unique = (voices: { provider: string; voice: string }[]) =>
  new Set(voices.map(({ provider, voice }) => provider + ":" + voice)).size === voices.length;
export const fallbackVoicesInput = z.array(fallbackVoice).max(4).refine(unique);
export type FallbackVoice = z.infer<typeof fallbackVoice>;
export const estimateSonioxSpeechUsd = (pcmBytes: number) => pcmBytes / 48000 * 0.70 / 3600;

export async function synthesizeSoniox(
  request: typeof fetch, key: string, voice: string, text: string, signal: AbortSignal, speed = 1, language?: "he"|"en",
): Promise<Uint8Array> {
  if (!key) throw new Error("soniox_tts_missing_key");
  const response = await request("https://tts-rt.soniox.com/tts", {
    method: "POST", signal,
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "tts-rt-v2", language: language ?? (/\p{Script=Hebrew}/u.test(text) ? "he" : "en"), voice, text,
      audio_format: "pcm_s16le", sample_rate: 24000, speed: Math.min(1.3, Math.max(0.7, speed)),
    }),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error("soniox_tts_" + response.status);
  }
  const pcm = new Uint8Array(await response.arrayBuffer());
  if (!pcm.length || pcm.length % 2) throw new Error("soniox_tts_invalid_audio");
  return pcm;
}

export async function synthesizeSonioxMixed(request:typeof fetch,key:string,voice:string,text:string,signal:AbortSignal,speed=1):Promise<Uint8Array>{
  const runs=speechRuns(text),parts:Uint8Array[]=[];
  for(let i=0;i<runs.length;i+=4)parts.push(...await Promise.all(runs.slice(i,i+4).map(r=>synthesizeSoniox(request,key,voice,r.text,signal,speed,r.language))));
  return concat(parts);
}
