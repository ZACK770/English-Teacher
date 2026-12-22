import type {Env} from "./env";
import {extensionPath,nowIso,sha256Hex} from "./env";
import {visiblePhone} from "./phone";
import type {StartFrame} from "./technoline";

export type ServiceVoiceSource = "sales" | "service";
export type ServiceVoiceAdmission = {customerId:string; callerHash:string; base:string; source:ServiceVoiceSource; expires:number; runs:number; state:"pending"|"consumed"|"cleared"};
const MAX_VISITS = 2;
const KIND = "service-voice-admission";
export const serviceVoiceAvailable = (env:Env) => !!(env.AI && env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON);

/** Read the shared /3 and /4 counter, including after a normal lesson cleared
 * the stream admission. The conditional issue and consume writes remain authoritative. */
export async function canOfferServiceVoice(env:Env,callId:string,customerId:string,callerHash:string) {
  if (!callerHash || customerId.startsWith("anonymous-") || !serviceVoiceAvailable(env)) return false;
  const row = await env.DB.prepare("SELECT body FROM console_records WHERE kind=? AND id=?")
    .bind(KIND,callId).first<{body:string}>();
  if (!row) return true;
  const visit = JSON.parse(row.body) as ServiceVoiceAdmission;
  return visit.customerId === customerId && visit.callerHash === callerHash && visit.runs < MAX_VISITS &&
    (visit.state !== "pending" || visit.expires <= Date.now());
}

/** Created only by an authenticated, explicit /3 or /4 menu selection. */
export async function issueServiceVoiceAdmission(env:Env,callId:string,caller:string,customerId:string,base:string,source:ServiceVoiceSource) {
  const phone=visiblePhone(caller);
  if (!phone || !serviceVoiceAvailable(env) || customerId.startsWith("anonymous-") || !await env.DB.prepare("SELECT 1 FROM call_customers WHERE call_id=? AND customer_id=? AND channel='phone'").bind(callId,customerId).first()) return null;
  const body:ServiceVoiceAdmission={customerId,callerHash:await sha256Hex(phone),base,source,expires:Date.now()+120000,runs:0,state:"pending"};
  const row=await env.DB.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(kind,id) DO UPDATE SET body=json_set(excluded.body,'$.runs',COALESCE(json_extract(console_records.body,'$.runs'),0)),updated_at=excluded.updated_at
    WHERE json_extract(console_records.body,'$.customerId')=json_extract(excluded.body,'$.customerId') AND COALESCE(json_extract(console_records.body,'$.runs'),0)<${MAX_VISITS}
    RETURNING id`).bind(KIND,callId,JSON.stringify(body),nowIso(),nowIso()).first();
  return row ? {type:"goTo",goTo:extensionPath(base,"/7")} : null;
}

export async function consumeServiceVoiceAdmission(env:Env,start:StartFrame):Promise<{kind:"none"}|{kind:"denied";base:string}|{kind:"accepted";admission:ServiceVoiceAdmission}> {
  const existing=await env.DB.prepare("SELECT body FROM console_records WHERE kind=? AND id=?").bind(KIND,start.callId).first<{body:string}>();
  if (!existing) return {kind:"none"};
  const parsed=JSON.parse(existing.body) as ServiceVoiceAdmission;
  if(parsed.state==="cleared")return {kind:"none"};
  // A consumed FAQ admission stays distinct from the lesson router. It is
  // cleared by an explicit normal school entry, never falls through to a lesson.
  const phone=visiblePhone(start.caller);
  if (!phone || !serviceVoiceAvailable(env) || parsed.source!=="sales"&&parsed.source!=="service") return {kind:"denied",base:parsed.base};
  const row=await env.DB.prepare(`UPDATE console_records SET body=json_set(body,'$.state','consumed','$.runs',COALESCE(json_extract(body,'$.runs'),0)+1),updated_at=?
    WHERE kind=? AND id=? AND json_extract(body,'$.state')='pending' AND json_extract(body,'$.callerHash')=? AND json_extract(body,'$.expires')>? AND COALESCE(json_extract(body,'$.runs'),0)<${MAX_VISITS}
    AND EXISTS(SELECT 1 FROM call_customers c WHERE c.call_id=? AND c.customer_id=json_extract(console_records.body,'$.customerId') AND c.channel='phone') RETURNING body`)
    .bind(nowIso(),KIND,start.callId,await sha256Hex(phone),Date.now(),start.callId).first<{body:string}>();
  return row ? {kind:"accepted",admission:JSON.parse(row.body)} : {kind:"denied",base:parsed.base};
}

export async function clearServiceVoiceAdmission(env:Env,callId:string) {
  await env.DB.prepare("UPDATE console_records SET body=json_set(body,'$.state','cleared'),updated_at=? WHERE kind=? AND id=?").bind(nowIso(),KIND,callId).run();
}

// /7 is shared transport, not a public lesson entry. A previous choice of
// teacher is durable and cannot itself authorize another stream.
export async function issueTutorAdmission(env: Env, callId: string, caller: string) {
  const phone = visiblePhone(caller);
  if (!phone) throw new Error("Missing menu caller");
  const body = { callerHash: await sha256Hex(phone), expires: Date.now() + 60000 };
  await env.DB.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at)
    VALUES('tutor-admission',?,?,?,?) ON CONFLICT(kind,id) DO UPDATE
    SET body=excluded.body,updated_at=excluded.updated_at`)
    .bind(callId, JSON.stringify(body), nowIso(), nowIso()).run();
}

export async function consumeTutorAdmission(env: Env, start: StartFrame) {
  const phone = visiblePhone(start.caller);
  if (!phone) return false;
  return !!await env.DB.prepare(`DELETE FROM console_records WHERE kind='tutor-admission'
    AND id=? AND json_extract(body,'$.callerHash')=? AND json_extract(body,'$.expires')>? RETURNING id`)
    .bind(start.callId, await sha256Hex(phone), Date.now()).first();
}
