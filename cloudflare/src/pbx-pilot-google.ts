import { b64decode, concat, wavToPcm } from "./audio";
import { speechRuns } from "./speech-language";
import { decodeChirpWav } from "./chirp-wav";

export const googleStandardVoices = [
  { id: "he-IL-Standard-B", name: "עברית · Standard B" },
  { id: "en-US-Standard-J", name: "אנגלית · Standard J" },
  { id: "he-IL-Wavenet-B", name: "עברית · WaveNet B" },
  { id: "he-IL-Wavenet-D", name: "עברית · WaveNet D" },
  { id: "en-US-Wavenet-B", name: "אנגלית אמריקאית · WaveNet B" },
  { id: "en-US-Wavenet-D", name: "אנגלית אמריקאית · WaveNet D" },
  { id: "en-US-Wavenet-J", name: "אנגלית אמריקאית · WaveNet J" },
  { id: "wave-mix-B-D", name: "דו־לשוני WaveNet · עברית B + אנגלית D" },
  { id: "wave-mix-D-J", name: "דו־לשוני WaveNet · עברית D + אנגלית J" },
];

// Chirp 3 HD uses native Hebrew and US-English voices. The mixed options
// route language runs separately; identical archetype names don't guarantee
// the same voice identity or cadence across locales.
export const googleChirpVoices = [
  { id: "he-IL-Chirp3-HD-Charon", name: "עברית · Chirp 3 HD · Charon" },
  { id: "he-IL-Chirp3-HD-Orus", name: "עברית · Chirp 3 HD · Orus" },
  { id: "en-US-Chirp3-HD-Charon", name: "אנגלית אמריקאית · Chirp 3 HD · Charon" },
  { id: "en-US-Chirp3-HD-Orus", name: "אנגלית אמריקאית · Chirp 3 HD · Orus" },
  { id: "chirp-mix-charon", name: "דו־לשוני Chirp 3 HD · Charon" },
  { id: "chirp-mix-orus", name: "דו־לשוני Chirp 3 HD · Orus" },
];
export const googlePilotVoices = [...googleStandardVoices, ...googleChirpVoices];
export const isGoogleChirpVoice = (voice?: string) => googleChirpVoices.some(v => v.id === voice);
export const googleVoiceModel = (voice: string) =>
  isGoogleChirpVoice(voice) ? "Chirp 3 HD" : voice.includes("Wavenet") || voice.startsWith("wave-mix-") ? "WaveNet" : "Standard";
// https://cloud.google.com/text-to-speech/pricing — marginal price,
// ignoring free usage allowances. No charge is asserted from API response.
export const estimateGoogleSpeechUsd = (voice: string | undefined, text: string) =>
  Array.from(text).length * (isGoogleChirpVoice(voice) ? 30 : 4) / 1_000_000;

const mixedVoices: Record<string, readonly [string, string]> = {
  "wave-mix-B-D": ["he-IL-Wavenet-B", "en-US-Wavenet-D"],
  "wave-mix-D-J": ["he-IL-Wavenet-D", "en-US-Wavenet-J"],
  "chirp-mix-charon": ["he-IL-Chirp3-HD-Charon", "en-US-Chirp3-HD-Charon"],
  "chirp-mix-orus": ["he-IL-Chirp3-HD-Orus", "en-US-Chirp3-HD-Orus"],
};
export const googleMixedVoicePair=(voice:string|undefined):readonly [string,string]|undefined=>voice&&Object.hasOwn(mixedVoices,voice)?mixedVoices[voice]:undefined;
export const googleHebrewNoticeVoice = (voice: string) =>
  voice.startsWith("he-") || Object.hasOwn(mixedVoices, voice) ? voice
  : isGoogleChirpVoice(voice) ? "he-IL" + voice.slice(5) : "he-IL-Standard-B";

export async function synthesizeGoogleStandard(
  request: typeof fetch, key: string, voice: string, text: string, signal: AbortSignal, speakingRate?: number,
): Promise<Uint8Array> {
  if(Object.hasOwn(mixedVoices, voice)){
    const [he,en]=mixedVoices[voice];
    const runs=speechRuns(text);
    // Batch small independent language runs without changing their playback order.
    const parts:Uint8Array[]=[];
    for(let i=0;i<runs.length;i+=4)parts.push(...await Promise.all(runs.slice(i,i+4).map(r=>synthesizeGoogleStandard(request,key,r.language==="he"?he:en,r.text,signal,speakingRate))));
    return concat(parts);
  }
  const response = await request("https://texttospeech.googleapis.com/v1/text:synthesize", {
    method: "POST",
    signal,
    headers: { "X-Goog-Api-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      input: { text },
      voice: { name: voice, languageCode: voice.slice(0, 5) },
      // https://docs.cloud.google.com/text-to-speech/docs/chirp3-hd:
      // plain text, LINEAR16. Google's general voice overview and Chirp-specific
      // documentation differ on pace control; omit it during this lab trial.
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000, ...(!isGoogleChirpVoice(voice) ? { speakingRate } : {}) },
    }),
  });
  if (!response.ok) throw new Error("google_tts_" + response.status);
  const { audioContent } = await response.json<{ audioContent?: string }>();
  if (!audioContent) throw new Error("google_tts_empty");
  const decoded = b64decode(audioContent);
  if (isGoogleChirpVoice(voice)) {
    const { pcm, diagnostics } = decodeChirpWav(decoded);
    // These are pilot-only native Chirp runs. Log format/quality metadata,
    // never learner text, raw audio, or response bodies.
    console.info("pilot_chirp_wav", { voice, ...diagnostics });
    return pcm;
  }
  const pcm = wavToPcm(decoded);
  if (!pcm.length || pcm.length % 2) throw new Error("google_tts_invalid_audio");
  return pcm;
}
