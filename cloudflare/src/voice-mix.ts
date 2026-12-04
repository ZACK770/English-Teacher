import { z } from "zod";
import type { Env } from "./env";
import { pilotDirectEnabled, PILOT_DIRECT_MODEL } from "./pilot-direct-text";
import { googlePilotVoices } from "./pbx-pilot-google";
import { resolveTurnTuning, TurnTuningSchema } from "./turn-tuning";
import { fallbackVoicesInput, sonioxVoices } from "./tts-fallback";

export const voiceMixInput = z.object({
  model: z.string().max(150).regex(/^[\w.-]+\/[\w.:-]+$/),
  voice: z.string().trim().min(1).max(100),
  speech: z.enum(["inworld", "google", "soniox"]).optional(),
  inworldModel:z.enum(["inworld-tts-2-flash","inworld-tts-2"]).optional(),
  speechLanguage:z.enum(["auto","he","en","mixed"]).optional(),
  fallbackVoices: fallbackVoicesInput.nullable().optional(),
  interruption: z.enum(["legacy", "observe", "adaptive", "adaptive_clear"]).optional(),
  endpointMs: z.preprocess(value => typeof value === "string" ? Number(value) : value,
    z.union([z.literal(500), z.literal(700), z.literal(1000), z.literal(1500)]).nullable().optional()),
  tuning: TurnTuningSchema.optional(),
  speed: z.number().min(0.5).max(1.5).optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  languages: z.array(z.string().regex(/^[a-z]{2}$/)).max(10).optional(),
});

export type VoiceMix = z.infer<typeof voiceMixInput>;
export type ManagerMode = "off" | "shadow" | "active";
export type PilotMix = VoiceMix & { capture?: boolean; coach?: ManagerMode; semantic?: ManagerMode };
export const managerMode = (value: unknown): ManagerMode | undefined =>
  value === "off" || value === "shadow" || value === "active" ? value : undefined;

// Lab-only settings: the lesson coach defaults on, the semantic manager off.
export function pilotActive(mix: PilotMix) {
  return { ...resolveVoiceMix(mix), capture: mix.capture !== false,
    coach: managerMode(mix.coach) ?? "active" as ManagerMode, semantic: managerMode(mix.semantic) ?? "off" as ManagerMode };
}

export function pilotCallEnv(env: Env, mix: { capture?: unknown; coach?: unknown; semantic?: unknown }): Env {
  const coach = managerMode(mix.coach) ?? "active", semantic = managerMode(mix.semantic) ?? "off";
  return { ...env, PBX_PILOT_CAPTURE: mix.capture === false ? "0" : "1",
    LESSON_COACH_MODE: coach, LESSON_COACH_SEMANTIC_MODE: semantic };
}

export function pilotDefaults(env: Env): PilotMix {
  return { model: pilotDirectEnabled(env) ? PILOT_DIRECT_MODEL : env.PBX_PILOT_MODEL || "qwen/qwen3-235b-a22b-2507", voice: env.PBX_PILOT_VOICE || "Amos" };
}

export function resolveVoiceMix(mix: VoiceMix) {
  return {
    model: mix.model,
    voice: mix.voice,
    speech: mix.speech ?? "inworld",
    ...(mix.inworldModel?{inworldModel:mix.inworldModel}:{}),
    ...(mix.speechLanguage?{speechLanguage:mix.speechLanguage}:{}),
    fallbackVoices: mix.fallbackVoices ?? undefined,
    interruption: mix.interruption ?? "adaptive",
    endpointMs: mix.endpointMs ?? undefined,
    tuning: resolveTurnTuning(mix.tuning),
    speed: mix.speed ?? 1,
    temperature: mix.temperature ?? undefined,
    languages: mix.languages?.length ? [...new Set(mix.languages)] : undefined,
  };
}

export function voiceMixProblem(mix: VoiceMix, inworldKey?: string, googleKey?: string) {
  if (mix.speech==="soniox")return sonioxVoices.some(v=>v===mix.voice)?null:"בחר קול Soniox מהרשימה.";
  if (mix.speech !== "google") {
    if(mix.speechLanguage==="mixed"&&mix.inworldModel!=="inworld-tts-2")return "הקראה דו־לשונית מפורשת מחייבת Inworld TTS-2 מלא.";
    return inworldKey ? null : "חסר חיבור Inworld.";
  }
  if (!googlePilotVoices.some(voice => voice.id === mix.voice)) return "בחר קול Google מהרשימה.";
  if (!googleKey) return "חסר חיבור Google Cloud Text-to-Speech.";
  return null;
}

export function cascadeForMix(env: Env, mix: VoiceMix, configuredGoogleKey?: string) {
  const { PBX_PILOT_SONIOX_KEY: sonioxKey, PBX_PILOT_OPENROUTER_KEY: openrouterKey, PBX_PILOT_INWORLD_KEY: inworldKey } = env;
  const googleKey = mix.speech === "google" ? configuredGoogleKey : undefined;
  const direct = pilotDirectEnabled(env);
  if (!sonioxKey || (direct ? !env.DIRECT_GEMINI_TEXT : !openrouterKey) || voiceMixProblem(mix, inworldKey, googleKey)) return null;
  return { ...resolveVoiceMix(mix), ...(direct ? { model: PILOT_DIRECT_MODEL } : {}), sonioxKey,
    openrouterKey: direct ? "" : openrouterKey ?? "", inworldKey: inworldKey ?? "", googleKey,
    fallbackGoogleKey: mix.fallbackVoices?.some(voice => voice.provider === "google") ? configuredGoogleKey : undefined };
}
