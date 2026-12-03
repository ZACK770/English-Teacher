import type { BusinessStore } from "./business";
import { type Env, sha256Hex } from "./env";
import { visiblePhone } from "./phone";

const ADMISSION_MS = 5 * 60_000;
type AdmissionMode = "shadow"|"on";
type CanaryAdmission = {profile:string;customer:string;callerHash:string;issuedAt:number;mode:AdmissionMode};
export const canaryMode = (env:Env) => env.TLIVR_STREAM_777_CANARY === "on" ? "on" : env.TLIVR_STREAM_777_CANARY === "shadow" ? "shadow" : "off";
export function distinctCanaryChannel(env:Env, regular:string[]) {
  const token=env.TLIVR_ROUTER_CANARY_CHANNEL?.trim();
  return token && ![...regular,env.TEST_TEACHER_CHANNEL_ID,env.TECHNOLINE_CHANNEL_ID,env.TECHNOLINE_ADULT_CHANNEL_ID].includes(token) ? token : undefined;
}
export function allowedCanaryCaller(env:Env, caller:string, owner:string) {
  const phone=visiblePhone(caller);
  return !!phone && [owner,env.QA_PHONE_TRIAL_CALLER??""].map(visiblePhone).includes(phone);
}
export async function issueCanaryAdmission(b:BusinessStore,callId:string,customer:string,caller:string,mode:AdmissionMode,at=Date.now()) {
  const phone=visiblePhone(caller),context=await b.loadContext(callId);
  if(!phone||!customer||typeof context.selected_bot!=="string"||!context.selected_bot)return false;
  const admission:CanaryAdmission={profile:context.selected_bot,customer,callerHash:await sha256Hex(phone),issuedAt:at,mode};
  await b.saveContext(callId,{stream_canary_admission:admission});
  return true;
}
export async function validCanaryAdmission(b:BusinessStore,callId:string,caller:string,context:Record<string,any>,expectedMode:AdmissionMode,at=Date.now()) {
  const phone=visiblePhone(caller),admission=context.stream_canary_admission as Partial<CanaryAdmission>|undefined|null;
  return !!(phone&&admission&&admission.mode===expectedMode&&typeof admission.issuedAt==="number"&&Number.isFinite(admission.issuedAt)&&admission.issuedAt<=at&&
    at-admission.issuedAt<=ADMISSION_MS&&typeof context.selected_bot==="string"&&context.selected_bot&&admission.profile===context.selected_bot&&
    typeof admission.customer==="string"&&admission.customer&&admission.callerHash===await sha256Hex(phone)&&
    await b.customerForCall(callId)===admission.customer);
}
