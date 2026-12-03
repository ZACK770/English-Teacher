import type { Env } from "./env";
import { visiblePhone } from "./phone";

/** Default to the existing owner. Additional telephone callers must be
 * explicitly configured for QA; hidden and arbitrary visible users fail closed. */
export function allowedPilotPhone(env: Pick<Env,"PBX_PILOT_ALLOWED_CALLERS"|"QA_PHONE_TRIAL_CALLER">, caller: string, ownerPhone: string): boolean {
  const phone=visiblePhone(caller);
  if(!phone)return false;
  return [ownerPhone,env.QA_PHONE_TRIAL_CALLER ?? "",...(env.PBX_PILOT_ALLOWED_CALLERS ?? "").split(/[,\n]/)]
    .map(visiblePhone).some(allowed=>allowed===phone);
}
