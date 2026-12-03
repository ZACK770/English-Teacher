import { BusinessStore, normalizedPhone } from "./business";
import { SPEAKCALL_PHONE } from "./callbacks";
import { sha256Hex, type Env } from "./env";
import { enqueueVoicemail } from "./voicemails";

// The exact native service fallback folder staged and verified by the owner.
// Never scan the public /4 original archive, another folder, or arbitrary URLs.
const FOLDER="18367", PARENT="10996";
const MAX_JSON=2_000_000, MAX_ITEMS=1200, BATCH=30;
type JsonObject=Record<string,unknown>;
const obj=(v:unknown):v is JsonObject=>!!v&&typeof v==="object"&&!Array.isArray(v);
type NativeMessage={file:string;callId:string;phone:string;duration:number;time:number};

async function getProviderJson(key:string,action:"folderSettings"|"filesList"):Promise<unknown>{
  const url="https://api.tlivr.com/ivrFilesApi.php?"+new URLSearchParams({action,extensionId:FOLDER,apiKey:key});
  const response=await fetch(url,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(12_000),headers:{Accept:"application/json"}});
  if(!response.ok||!response.body||Number(response.headers.get("Content-Length"))>MAX_JSON){
    await response.body?.cancel();throw new Error("Provider metadata unavailable");
  }
  const reader=response.body.getReader(),buffer=new Uint8Array(MAX_JSON);let n=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(n+value.length>MAX_JSON){await reader.cancel();throw new Error("Provider metadata too large");}
      buffer.set(value,n);n+=value.length;
    }
  }finally{reader.releaseLock();}
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0,n)));
}
export function nativeServiceFolderMatches(value:unknown):boolean{
  return obj(value)&&String(value.id)===FOLDER&&String(value.belowExtension)===PARENT&&String(value.extension)==="1"&&
    value.type==="record"&&String(value.trash)==="0"&&String(value.disabled)==="0"&&obj(value.settings)&&
    value.settings.target==="here"&&value.settings.hangupSave==="yes"&&value.settings.recSendEmail==="no";
}
export function nativeServiceMessages(value:unknown):{items:NativeMessage[];invalid:number}{
  if(!Array.isArray(value)||value.length>MAX_ITEMS)throw new Error("Native folder metadata requires manual review");
  const found=new Map<string,NativeMessage>();let invalid=0;
  for(const x of value){
    if(!obj(x)){invalid++;continue;}
    if(String(x.trash)!=="0"||String(x.disabled)!=="0")continue;
    // Static greeting assets do not have an authentic recorded call ID/duration.
    if(!obj(x.details)){
      // Exact approved native S5000 prompt is stored in the same folder but
      // is never a caller voicemail. Unknown non-recording files need review.
      if(String(x.id)==="1510200"&&x.name==="speakcall-native-voicemail-48762dc3d9df")continue;
      invalid++;continue;
    }
    const d=x.details,file=String(x.ivrName??""),callId=String(d.callId??"");
    const duration=Number(d.duration),time=Number(x.time);
    if(String(x.belowExtension)!==FOLDER||!/^\d{1,20}$/.test(String(x.id))||! /^[A-Za-z0-9_.-]{1,100}$/.test(file)||
      !/^[A-Za-z0-9_.~:-]{1,200}$/.test(callId)||!Number.isFinite(duration)||duration<=0||duration>60||
      !Number.isFinite(time)||time<=0){invalid++;continue;}
    let phone="private";try{phone=normalizedPhone(String(d.phone??""));}catch{/* No guessed identity. */}
    found.set(file,{file,callId,phone,duration,time});
  }
  return {items:[...found.values()].sort((a,b)=>a.time-b.time||a.file.localeCompare(b.file)),invalid};
}
/** Explicitly disabled until a separately approved real native-recording test
 * demonstrates exact metadata and staff recovery. Same existing CRM/voicemail
 * ACL and intake pipeline; does not create contacts, send, or alter PBX files. */
export async function reconcileNativeServiceVoicemail(env:Env):Promise<{enabled:boolean;queued:number;invalid:number}>{
  if(env.NATIVE_SERVICE_VOICEMAIL_RECONCILE!=="on"||!env.TLIVR_SYSTEM_API_KEY||!env.VOICEMAIL_AUDIO)
    return {enabled:false,queued:0,invalid:0};
  const key=env.TLIVR_SYSTEM_API_KEY;
  if(!nativeServiceFolderMatches(await getProviderJson(key,"folderSettings")))throw new Error("Native folder changed; manual review");
  const {items,invalid}=nativeServiceMessages(await getProviderJson(key,"filesList"));
  if(!items.length)return {enabled:true,queued:0,invalid};
  const seen=await env.DB.prepare("SELECT file_id FROM ivr_voicemails WHERE system_phone=? AND file_id IN (SELECT value FROM json_each(?))")
    .bind(SPEAKCALL_PHONE,JSON.stringify(items.map(x=>x.file))).all<{file_id:string}>();
  const existing=new Set(seen.results.map(x=>x.file_id)),b=new BusinessStore(env.DB);
  let queued=0;
  for(const m of items.filter(x=>!existing.has(x.file)).slice(0,BATCH)){
    // Only an existing phone mapping is sufficient to associate an account;
    // conflicting pre-existing call association stays for manual reconciliation.
    const phoneCustomer=m.phone==="private"?null:await b.customerForPhone(m.phone);
    const callCustomer=await b.customerForCall(m.callId);
    const customer=phoneCustomer&&(!callCustomer||callCustomer===phoneCustomer)?phoneCustomer:
      "native-unlinked-"+(await sha256Hex(m.file)).slice(0,24);
    if(await enqueueVoicemail(env,SPEAKCALL_PHONE,customer,m.phone,m.file,String(m.duration)))queued++;
  }
  // Counts only, no phone/call/file identifiers. All originals remain at provider.
  return {enabled:true,queued,invalid};
}
