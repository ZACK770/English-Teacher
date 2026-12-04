import { secureEqual, type Env } from "./env";
import type { PilotMix } from "./voice-mix";

export const QA_CALL_ID = /^lab-web-qa-[a-f0-9]{24}$/;
export const QA_MAX_MS = 120_000;
export const QA_DAILY_LIMIT = 10;
// Both are official routes to this same isolated pilot Worker; no wildcard origins.
export const QA_ORIGINS = new Set([
  "https://speakcall.app",
  "https://english-teacher-pilot-888.a0527698420.workers.dev",
]);
export const QA_PATH = "/dashboard/pilot-888/qa";
const QA_QUOTA_KEY = "machine-qa-trials";
const QA_WINDOW_MS = 24 * 60 * 60 * 1000;
const QA_ID_KEY = "machine-qa-call-ids";
const QA_ID_TTL_MS = 7 * QA_WINDOW_MS;

// Deliberately separate identity; no admin token, cookie, or provider-key forwarding.
export function qaAuthorized(request: Request, env: Env): boolean {
  const token = env.PBX_PILOT_QA_TOKEN;
  return env.PBX_CASCADE_PILOT === "1" && typeof token === "string" &&
    /^[a-fA-F0-9]{64}$/.test(token) && token !== env.PBX_PILOT_ADMIN_TOKEN &&
    token !== env.ADMIN_BEARER_SECRET &&
    secureEqual(request.headers.get("Authorization"), "Bearer " + token);
}

export const QA_PRESETS = {
  baseline: {model:"google/gemini-3-flash-preview", speech:"inworld", voice:"Amos", inworldModel:"inworld-tts-2-flash"},
  budget: {model:"google/gemini-3.1-flash-lite", speech:"google", voice:"wave-mix-B-D"},
  balanced: {model:"google/gemini-3.1-flash-lite", speech:"soniox", voice:"Adrian"},
  premium: {model:"google/gemini-3-flash-preview", speech:"inworld", voice:"Amos", inworldModel:"inworld-tts-2", speechLanguage:"mixed"},
  chirp: {model:"google/gemini-3-flash-preview", speech:"google", voice:"chirp-mix-charon"},
} satisfies Record<string,PilotMix>;

export function qaMix(draft: unknown, direct = false): PilotMix | null {
  if (!draft || typeof draft !== "object" || Array.isArray(draft) ||
      Object.keys(draft).length !== 1 || !("preset" in draft) || typeof draft.preset !== "string" ||
      !Object.hasOwn(QA_PRESETS,draft.preset)) return null;
  return {...QA_PRESETS[draft.preset as keyof typeof QA_PRESETS], ...(direct?{model:"google/gemini-2.5-flash-lite"}:{}),
    capture:true, coach:"active", semantic:"off", languages:["he","en"]};
}

// Even disconnected/invalid starts consume one slot. Durable transaction prevents races.
export async function reserveQA(storage: DurableObjectStorage, now = Date.now()): Promise<boolean> {
  return storage.transaction(async tx => {
    const recent = (await tx.get<number[]>(QA_QUOTA_KEY) ?? []).filter(
      value => Number.isFinite(value) && value > now - QA_WINDOW_MS,
    );
    if (recent.length >= QA_DAILY_LIMIT) return false;
    await tx.put(QA_QUOTA_KEY,[...recent,now]);
    return true;
  });
}

export async function registerQACall(storage: DurableObjectStorage, id: string, now = Date.now()) {
  if (!QA_CALL_ID.test(id)) throw new Error("Invalid synthetic QA identity");
  await storage.transaction(async tx => {
    const prior = (await tx.get<Record<string,number>>(QA_ID_KEY)) ?? {};
    const recent = Object.fromEntries(Object.entries(prior).filter(([,at]) => at > now - QA_ID_TTL_MS));
    await tx.put(QA_ID_KEY,{...recent,[id]:now});
  });
}

export async function knownQACall(storage: DurableObjectStorage, id: string|null, now = Date.now()) {
  if (!id || !QA_CALL_ID.test(id)) return false;
  const known = await storage.get<Record<string,number>>(QA_ID_KEY);
  return typeof known?.[id] === "number" && known[id] > now - QA_ID_TTL_MS;
}
