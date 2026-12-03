import type { CascadeConfig } from "./cascade";
import type { VoiceMix } from "./voice-mix";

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
