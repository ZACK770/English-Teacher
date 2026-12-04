import type { CascadeConfig } from "./cascade";
import type { VoiceMix } from "./voice-mix";
import { googlePilotVoices } from "./pbx-pilot-google";

export type SchoolVoiceTier = "interest" | "paid";
export type SchoolVoiceTiers = { enabled: boolean; interest?: VoiceMix; paid?: VoiceMix };
export type SchoolVoiceSettingsEnvelope = {
  default: CascadeConfig | null;
  tiers: Record<SchoolVoiceTier, CascadeConfig | null>;
};

export function isSchoolVoiceEnvelope(value: CascadeConfig | SchoolVoiceSettingsEnvelope | null): value is SchoolVoiceSettingsEnvelope {
  return !!value && "default" in value && "tiers" in value;
}

/** Never infer payment from a phone number, customer existence, free credits,
 * or the learner's words. This helper is used only after access reservation. */
export async function schoolVoiceTierForCall(
  allowanceMode: string,
  exceptions: { ad: boolean; offer: boolean; qa: boolean },
  paidReservation: () => Promise<boolean>,
): Promise<SchoolVoiceTier | null> {
  // Existing special paths retain the existing production voice.
  if (exceptions.offer || exceptions.qa || ["basic", "pilot", "unrestricted", "busy", "blocked", "payment_failed"].includes(allowanceMode)) return null;
  if (exceptions.ad || allowanceMode !== "paid") return "interest";
  // A lookup failure must not grant premium access.
  return await paidReservation().catch(() => false) ? "paid" : "interest";
}

/** Only applied to the real primary school handset session, not the saved 888
 * experiment or other projects. Keep the teaching model, recognition, turn
 * tuning and budget; force native bilingual Google output and Google-only fallback. */
export function googleSchoolSpeech(config:CascadeConfig):CascadeConfig {
  const validMixed=(voice:string)=>/^(?:chirp|wave)-mix-/.test(voice)&&googlePilotVoices.some(v=>v.id===voice);
  const voice=config.speech==="google"&&validMixed(config.voice)?config.voice:"chirp-mix-charon";
  const fallback=voice==="chirp-mix-orus"?"chirp-mix-charon":"chirp-mix-orus";
  return {...config,speech:"google",speechLanguage:"mixed",voice,inworldModel:undefined,inworldKey:"",
    googleKey:config.googleKey||config.fallbackGoogleKey,googleOnlySpeech:true,
    fallbackVoices:[{provider:"google",voice:fallback}]};
}
