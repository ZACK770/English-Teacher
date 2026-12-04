import { b64decode, b64encode, concat, wav, wavToPcm } from "./audio";
import type { Env } from "./env";
import { googleToken, postJson } from "./google";
import { googleMixedVoicePair, isGoogleChirpVoice } from "./pbx-pilot-google";
import { decodeChirpWav } from "./chirp-wav";
import { speechRuns } from "./speech-language";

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

export async function workersAiReply(ai: NonNullable<Env["AI"]>, input: Record<string, unknown>, signal: AbortSignal) {
  const model = "@cf/meta/llama-3.1-8b-instruct-fast";
  const result = await within(signal, () => ai.run(model, input)) as ChatCompletionsOutput;
  const choice = typeof result === "object" && "choices" in result ? result.choices?.[0] : undefined;
  const message = choice && "message" in choice ? choice.message : undefined;
  if (!message?.content?.trim() && !message?.tool_calls?.length) throw new Error("workers_ai_empty");
  const delta = {
    content: message.content,
    tool_calls: message.tool_calls?.map((call, index) => ({ ...call, index })),
  };
  return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n");
}

export async function googleFallbackSpeech(env: Env, text: string, signal: AbortSignal, speed?: number, voice?: string) {
  const { token, project } = await within(signal, () => googleToken(env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON, env.GOOGLE_TTS_PROJECT));
  const headers: Record<string, string> = { Authorization: "Bearer " + token };
  if (project) headers["x-goog-user-project"] = project;
  const run=async(part:string,selected?:string)=>{
    const languageCode = selected?.slice(0, 5) ?? (/\p{Script=Hebrew}/u.test(part) ? "he-IL" : "en-US");
    const name = selected ?? (languageCode === "he-IL" ? "he-IL-Standard-B" : "en-US-Standard-J");
    const data = await postJson("https://texttospeech.googleapis.com/v1/text:synthesize", {
      input: { text:part }, voice: { languageCode, name },
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000, ...(!isGoogleChirpVoice(name)?{speakingRate:speed}:{}) },
    }, headers, 5000, signal);
    const audio=b64decode(data.audioContent??"");
    const pcm=isGoogleChirpVoice(name)?decodeChirpWav(audio).pcm:wavToPcm(audio);
    if(!pcm.length||pcm.length%2)throw new Error("google_tts_invalid_audio");
    return pcm;
  };
  const mixed=googleMixedVoicePair(voice);
  if(!mixed)return run(text,voice);
  const [he,en]=mixed,runs=speechRuns(text),parts:Uint8Array[]=[];
  for(let i=0;i<runs.length;i+=4)parts.push(...await Promise.all(runs.slice(i,i+4).map(r=>run(r.text,r.language==="he"?he:en))));
  return concat(parts);
}
