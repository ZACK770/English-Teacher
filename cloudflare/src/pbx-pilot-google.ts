import { b64decode, concat, wavToPcm } from "./audio";
import { speechRuns } from "./speech-language";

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

export async function synthesizeGoogleStandard(
  request: typeof fetch, key: string, voice: string, text: string, signal: AbortSignal, speakingRate?: number,
): Promise<Uint8Array> {
  if(voice==="wave-mix-B-D"||voice==="wave-mix-D-J"){
    const [he,en]=voice==="wave-mix-B-D"?["he-IL-Wavenet-B","en-US-Wavenet-D"]:["he-IL-Wavenet-D","en-US-Wavenet-J"];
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
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000, speakingRate },
    }),
  });
  if (!response.ok) throw new Error("google_tts_" + response.status);
  const { audioContent } = await response.json<{ audioContent?: string }>();
  if (!audioContent) throw new Error("google_tts_empty");
  const pcm = wavToPcm(b64decode(audioContent));
  if (!pcm.length || pcm.length % 2) throw new Error("google_tts_invalid_audio");
  return pcm;
}
