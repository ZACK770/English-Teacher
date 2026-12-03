import type { BusinessStore } from "./business";
import { sha256Hex } from "./env";
import { visiblePhone } from "./phone";

const STREAM_ADMISSION_MS = 5 * 60_000;

export type SharedStreamAdmission = { profile: string; customer: string; callerHash: string; issuedAt: number };

/** A shared PBX stream must have been explicitly directed by a trusted IVR
 * callback. No phone number is stored inside the admission. */
export async function issueSharedStreamAdmission(b: BusinessStore, callId: string, customer: string, caller: string, at = Date.now()) {
  const phone = visiblePhone(caller);
  const context = await b.loadContext(callId);
  if (!phone || !customer || typeof context.selected_bot !== "string" || !context.selected_bot) return false;
  const admission: SharedStreamAdmission = {profile:context.selected_bot,customer,callerHash:await sha256Hex(phone),issuedAt:at};
  await b.saveContext(callId,{shared_stream_admission:admission});
  return true;
}

export async function validSharedStreamAdmission(b: BusinessStore, callId: string, caller: string, context: Record<string,any>, at = Date.now()): Promise<boolean> {
  const phone = visiblePhone(caller);
  const admission = context.shared_stream_admission as Partial<SharedStreamAdmission> | null | undefined;
  if (!phone || !admission || typeof admission.issuedAt !== "number" || !Number.isFinite(admission.issuedAt) ||
      admission.issuedAt > at || at-admission.issuedAt > STREAM_ADMISSION_MS ||
      typeof context.selected_bot !== "string" || !context.selected_bot || admission.profile !== context.selected_bot ||
      admission.callerHash !== await sha256Hex(phone) || typeof admission.customer !== "string" || !admission.customer) return false;
  return (await b.customerForCall(callId)) === admission.customer;
}

