import { serviceCancellationSnapshot } from "./service-cancellation-policy";
import { nowIso, sha256Hex } from "./env";
import { visiblePhone } from "./phone";

export type ServiceIntakeKind = "complaint" | "service" | "cancel_request";
export type ServiceIntakeInput = {
  customerId: string;
  callId: string;
  kind: ServiceIntakeKind;
  details?: string;
  /** True only after caller explicitly confirms that they want a human callback. */
  callback?: boolean;
  /** Exact number confirmed by the caller; never inferred from model output. */
  callbackPhone?: string;
};
export type ServiceIntakeResult = {id:string;state:"open"|"closed";callbackQueued:boolean};
const labels:Record<ServiceIntakeKind,string>={
  complaint:"תלונה משיחת שירות – נדרשת בדיקת נציג",
  service:"פניית שירות טלפונית – נדרש טיפול נציג",
  cancel_request:"בקשה מפורשת לביטול מנוי – נדרש טיפול דחוף של נציג; טרם בוצע ביטול",
};

// Avoid persisting payment-card sequences if the caller volunteered them in
// a conversation. The intake never asks for card/security credentials.
function careDetails(input:unknown) {
  return typeof input==="string" ? input.trim().replace(/[\u0000-\u0008\u000b-\u001f]/g," ")
    .replace(/(?:\d[ -]?){12,19}/g,"[פרט תשלום הושמט]").slice(0,1200) : "";
}

async function verifiedServiceCaller(db:D1Database,customerId:string,callId:string) {
  if (!customerId || customerId.startsWith("anonymous-") || customerId.length>180 || !callId || callId.length>220) throw new Error("Invalid service intake");
  if (!await db.prepare(`SELECT 1 FROM call_customers x JOIN customers c ON c.id=x.customer_id
    WHERE x.call_id=? AND x.customer_id=? AND x.channel='phone'`).bind(callId,customerId).first()) {
    throw new Error("Service intake caller is not verified");
  }
}
async function serviceCaseId(customerId:string,callId:string,kind:ServiceIntakeKind) {
  return "service-intake:"+(await sha256Hex(JSON.stringify([customerId,callId,kind]))).slice(0,32);
}

/** Retraction does not re-enable a provider-cancelled order. A charge made
 * during the pending interval still needs review after retraction. */
export async function withdrawServiceCancellation(db:D1Database,input:{customerId:string;callId:string}):Promise<{withdrawn:boolean}> {
  const {customerId,callId}=input;
  await verifiedServiceCaller(db,customerId,callId);
  const id=await serviceCaseId(customerId,callId,"cancel_request"), now=nowIso();
  await db.prepare(`UPDATE console_records AS r SET body=json_set(body,'$.billing_status','withdrawn','$.cancellation_withdrawn_at',?,
    '$.title','הלקוח חזר בו מבקשת הביטול; אין לבצע ביטול על סמך הפנייה הזאת'),updated_at=?
    WHERE kind='crm-care' AND id=? AND json_extract(body,'$.customer')=? AND json_extract(body,'$.call_id')=?
      AND json_extract(body,'$.service_kind')='cancel_request' AND json_extract(body,'$.billing_status')='pending_provider_confirmation'
      AND json_extract(body,'$.cancellation_withdrawn_at') IS NULL
      AND NOT EXISTS(SELECT 1 FROM json_each(json_extract(r.body,'$.cancellation_candidates')) c
        JOIN standing_orders o ON o.id=json_extract(c.value,'$.standing_id') WHERE o.state='cancelled'
        AND (json_extract(r.body,'$.cancellation_scope_ids') IS NULL OR EXISTS(SELECT 1 FROM json_each(json_extract(r.body,'$.cancellation_scope_ids')) t WHERE t.value=o.id)))`)
    .bind(now,now,id,customerId,callId).run();
  const row=await db.prepare(`SELECT 1 FROM console_records WHERE kind='crm-care' AND id=? AND json_extract(body,'$.customer')=?
    AND json_extract(body,'$.call_id')=? AND json_extract(body,'$.cancellation_withdrawn_at') IS NOT NULL`).bind(id,customerId,callId).first();
  return {withdrawn:!!row};
}

async function serviceCallbackId(customerId:string,callId:string) {
  return "service-intake-callback:"+(await sha256Hex(JSON.stringify([customerId,callId]))).slice(0,32);
}

/** Explicit withdrawal applies only to the same call's manual callback task.
 * Never closes the underlying complaint, service or cancellation request. */
export async function withdrawServiceCallback(db:D1Database,input:{customerId:string;callId:string}):Promise<{withdrawn:boolean}> {
  const {customerId,callId}=input;
  await verifiedServiceCaller(db,customerId,callId);
  const id=await serviceCallbackId(customerId,callId), now=nowIso();
  await db.prepare(`UPDATE console_records SET body=json_set(body,'$.closed',?,'$.by','phone-service','$.outcome','הלקוח חזר בו מבקשת שיחה חוזרת','$.callback_withdrawn',json('true')),updated_at=?
    WHERE kind='crm-care' AND id=? AND json_extract(body,'$.customer')=? AND json_extract(body,'$.call_id')=?
      AND json_extract(body,'$.source')='service-intake' AND json_extract(body,'$.kind')='callback' AND json_extract(body,'$.closed') IS NULL`)
    .bind(now,now,id,customerId,callId).run();
  const row=await db.prepare(`SELECT 1 FROM console_records WHERE kind='crm-care' AND id=? AND json_extract(body,'$.customer')=?
    AND json_extract(body,'$.call_id')=? AND json_extract(body,'$.callback_withdrawn')=1`).bind(id,customerId,callId).first();
  return {withdrawn:!!row};
}

/** Internal, trusted phone-session tool. It creates an ordinary manual CRM
 * care task immediately; it does not cancel, call, charge, or dispatch queue.
 * Recurring requests on the same authenticated call update the same case,
 * and a completed task is never silently reopened. */
export async function recordServiceIntake(db:D1Database,input:ServiceIntakeInput):Promise<ServiceIntakeResult> {
  const {customerId,callId,kind}=input;
  if (!Object.hasOwn(labels,kind)) throw new Error("Invalid service intake");
  await verifiedServiceCaller(db,customerId,callId);
  const id=await serviceCaseId(customerId,callId,kind);
  const callbackId=await serviceCallbackId(customerId,callId);
  const now=nowIso(),details=careDetails(input.details);
  const title=labels[kind]+(details ? " · "+details : "");
  const cancellation=kind==="cancel_request"?await serviceCancellationSnapshot(db,customerId,now):{};
  const body={id,customer:customerId,kind:"task",title,due:now,by:"phone-service",source:"service-intake",service_kind:kind,details,call_id:callId,...cancellation};
  const phone=input.callback===true && typeof input.callbackPhone==="string" ? visiblePhone(input.callbackPhone) : null;
  // Optional callback belongs to the explicit confirmed phone, not to an
  // inferred primary number. Invalid callback data cannot erase the case.
  const statements=[db.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at)
    VALUES ('crm-care',?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET
      body=CASE WHEN json_extract(excluded.body,'$.details')<>'' THEN
        json_set(console_records.body,'$.details',json_extract(excluded.body,'$.details'),'$.title',json_extract(excluded.body,'$.title'))
        ELSE console_records.body END,updated_at=excluded.updated_at
    WHERE json_extract(console_records.body,'$.closed') IS NULL AND json_extract(console_records.body,'$.cancellation_withdrawn_at') IS NULL
      AND json_extract(console_records.body,'$.customer')=json_extract(excluded.body,'$.customer')
      AND json_extract(console_records.body,'$.call_id')=json_extract(excluded.body,'$.call_id')
      AND json_extract(console_records.body,'$.service_kind')=json_extract(excluded.body,'$.service_kind')`)
    .bind(id,JSON.stringify(body),now,now)];
  if(phone) {
    const callbackBody={id:callbackId,customer:customerId,kind:"callback",title:"בקשת שיחה חוזרת מנציג. המספר שאישר המתקשר ודורש בדיקת נציג הוא "+phone,
      due:now,by:"phone-service",source:"service-intake",call_id:callId,callback_phone:phone,callback_confirmed_at:now,case_id:id};
    // One manual callback per call; the first explicitly confirmed number is
    // stable. A different number or a closed task is not reported as queued.
    statements.push(db.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at)
      SELECT 'crm-care',?,?,?,? WHERE EXISTS(SELECT 1 FROM console_records r WHERE r.kind='crm-care'
        AND r.id=? AND json_extract(r.body,'$.closed') IS NULL AND json_extract(r.body,'$.cancellation_withdrawn_at') IS NULL)
      ON CONFLICT(kind,id) DO NOTHING`).bind(callbackId,JSON.stringify(callbackBody),now,now,id));
  }
  await db.batch(statements);
  const stored=await db.prepare("SELECT body FROM console_records WHERE kind='crm-care' AND id=?").bind(id).first<{body:string}>();
  if (!stored) throw new Error("Service intake not recorded");
  const saved=JSON.parse(stored.body);
  if(saved.customer!==customerId || saved.call_id!==callId || saved.service_kind!==kind) throw new Error("Service intake ownership mismatch");
  const savedCallback=phone ? await db.prepare("SELECT body FROM console_records WHERE kind='crm-care' AND id=?").bind(callbackId).first<{body:string}>() : null;
  const callback=savedCallback ? JSON.parse(savedCallback.body) : null;
  const closed=!!(saved.closed||saved.cancellation_withdrawn_at||saved.cancellation_scope==="owner_confirmed_none");
  return {id,state:closed?"closed":"open",callbackQueued:!!(!closed && callback && !callback.closed && callback.customer===customerId && callback.call_id===callId && callback.callback_phone===phone)};
}
