import { renderBuyerQuoteGemini } from "./ivr-menu-preview";
import { buyerQuoteSpeech } from "./buyer-quote-speech";
import { BasicTranslator } from "./basic";
import { BusinessStore } from "./business";
import { concat, wav } from "./audio";
import { type Env, type Settings, HttpError, randomHex, secureEqual, sha256Hex, nowIso } from "./env";
import type { IVRResponse } from "./pbx";
import { PRICING_PACKAGES } from "../../src/pricing";
import { customerPackageName } from "../../src/paymentCopy";

// This marker comes only from the server's general-information builder. It is
// carried explicitly across internal wrappers and never serialized or exposed.
const PUBLIC_GENERAL_MENU = Symbol("general-public-sales-menu");
const MENU_NAMES = new Set(["isaacPackage","isaacSinglePackage","isaacSalesFaq","isaacSalesFaqBack","isaacBuyerFaqBack"]);
const VERIFIED_BUYER_QUOTE_AUDIO = Symbol("verified-exact-buyer-quote-audio");
export const buyerQuoteName = /^isaacBuyerQuote[a-f0-9]{16}$/;
export function verifiedBuyerQuoteAudioTexts(files: unknown, expected: string[]): boolean {
  return Array.isArray(files) && files.length===expected.length && files.every((file,i)=>
    !!file && typeof file.fileLink==="string" && !file.text && file[VERIFIED_BUYER_QUOTE_AUDIO]===expected[i]);
}
const publicNames = new Map(PRICING_PACKAGES.filter(p=>p.product==="school").map(p=>[p.id,p.name]));
export function publicPackageForSalesAudio(pkg:Record<string,any>) {
  return pkg.product==="school" && publicNames.has(pkg.id) && typeof pkg.name==="string" &&
    customerPackageName(pkg.name)===publicNames.get(pkg.id);
}
export function markPublicSalesMenu<T extends IVRResponse>(menu:T):T {
  Object.defineProperty(menu,PUBLIC_GENERAL_MENU,{value:true,enumerable:false});
  return menu;
}
const eligibleMenu=(menu:IVRResponse)=>MENU_NAMES.has(menu.name)||(buyerQuoteName.test(menu.name)&&menu.enabledKeys==="0,1");
const isPublic=(menu:IVRResponse)=>!!(menu as any)[PUBLIC_GENERAL_MENU]&&menu.type==="simpleMenu"&&eligibleMenu(menu);
export function carryPublicSalesMenu<T extends IVRResponse>(from:IVRResponse,to:T):T {
  return isPublic(from)?markPublicSalesMenu(to):to;
}
const version="sales-google-tts-v1";
const buyerRenditionVersion="sales-google-buyer-spoken-v2";
const buyerGeminiVersion="sales-google-buyer-gemini-v1";
const buyerGeminiModel="gemini-3.8-flash-tts";
const voice="Chirp3-HD-Charon";
const prefix="sales-google-";
const maxChars=1800,chunkLimit=450,maxPcmBytes=1_600_000;
const tokenTtlSeconds=300;
const jobKind="sales-google-audio-job";
const callbackSecret=(env:Env)=>env.TLIVR_CALLBACK_SECRET||env.TLIVR_CALLBACK_BODY_SECRET||"";

export function salesAudioChunks(text:string):string[] {
  if(!text.trim()||text.length>maxChars)return [];
  const out:string[]=[];
  let current="";
  // Google helper accepts no more than 600 chars. Preserve every non-space
  // character, including amounts and the last key, in bounded spoken chunks.
  for(const word of text.trim().split(/\s+/)){
    if(word.length>chunkLimit)return [];
    if(current.length+1+word.length>chunkLimit){out.push(current);current=word;}
    else current+=(current?" ":"")+word;
  }
  if(current)out.push(current);
  return out.length<=5?out:[];
}
function validWav(bytes:Uint8Array) {
  if(bytes.length<364||bytes.length>maxPcmBytes+44)return false;
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const label=(offset:number)=>String.fromCharCode(...bytes.subarray(offset,offset+4));
  return label(0)==="RIFF"&&label(8)==="WAVE"&&label(12)==="fmt "&&label(36)==="data"&&
    v.getUint32(4,true)===bytes.length-8&&v.getUint32(16,true)===16&&v.getUint16(20,true)===1&&
    v.getUint16(22,true)===1&&v.getUint32(24,true)===8000&&v.getUint16(34,true)===16&&
    v.getUint32(40,true)===bytes.length-44&&(bytes.length-44)%2===0&&bytes.subarray(44).some(b=>b!==0);
}
async function cacheIdentity(menu:IVRResponse,text:string,spoken=text,gemini=false) {
  // The nonce remains in the IVR callback and its state, never in the
  // narration key. Identical public quote text + keys share one rendition.
  const menuClass=buyerQuoteName.test(menu.name)?"isaacBuyerQuote":menu.name;
  const hash=await sha256Hex(JSON.stringify(menuClass==="isaacBuyerQuote"
    ?(gemini?[buyerGeminiVersion,buyerGeminiModel,"Charon",menuClass,menu.enabledKeys,text,spoken]:[buyerRenditionVersion,voice,menuClass,menu.enabledKeys,text,spoken])
    :[version,voice,menuClass,menu.enabledKeys,text]));
  return {hash,id:prefix+hash};
}
async function hmac(secret:string, id:string, audioHash:string, expiry:number) {
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const bytes=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(JSON.stringify([version,id,audioHash,expiry]))));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}

async function cacheGoogleSpeech(env:Env,s:Settings, id:string,hash:string,chunks:string[],gemini=false) {
  const store=new BusinessStore(env.DB);
  const existing=await store.getAudio(id);
  if(existing?.text_hash===hash&&validWav(existing.wav))return;
  // A durable short claim prevents simultaneous callers generating the same
  // public clip. Never persist raw text, caller identity or signed URL in jobs.
  const now=Date.now(),claim=randomHex(16);
  const body=JSON.stringify({state:"rendering",claim,retry_after:now+120_000,attempts:1});
  const acquired=await env.DB.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(kind,id) DO UPDATE SET body=json_set(excluded.body,'$.attempts',
      CASE WHEN julianday(console_records.updated_at)<julianday(excluded.updated_at,'-1 hour') THEN 1
        ELSE COALESCE(json_extract(console_records.body,'$.attempts'),0)+1 END),updated_at=excluded.updated_at
    WHERE COALESCE(json_extract(console_records.body,'$.retry_after'),0)<=? AND
      (COALESCE(json_extract(console_records.body,'$.attempts'),0)<3 OR julianday(console_records.updated_at)<julianday(excluded.updated_at,'-1 hour')) RETURNING id`)
    .bind(jobKind,id,body,nowIso(),nowIso(),now).first();
  if(!acquired)return;
  try{
    const synth=new BasicTranslator(env,s);
    const frames:Uint8Array[]=[];
    let size=0;
    for(const chunk of chunks){
      const pcm=gemini?await renderBuyerQuoteGemini(env,s,chunk):await synth.speak(chunk,"he-IL",voice,false);
      if(pcm.length<320||pcm.length%2||!pcm.some(b=>b!==0)||size+pcm.length>maxPcmBytes)throw new Error("Invalid public menu PCM");
      size+=pcm.length;frames.push(pcm);
    }
    const file=wav(concat(frames),8000);
    if(!validWav(file))throw new Error("Invalid public menu WAV");
    // Never overwrite an exact cache entry with a late/stale claim.
    const latest=await env.DB.prepare(`SELECT 1 FROM console_records WHERE kind=? AND id=? AND json_extract(body,'$.claim')=?`)
      .bind(jobKind,id,claim).first();
    if(!latest)return;
    await store.saveAudio(id,hash,file);
    await env.DB.prepare(`UPDATE console_records SET body=json_set(body,'$.state','ready','$.retry_after',?),updated_at=?
      WHERE kind=? AND id=? AND json_extract(body,'$.claim')=?`).bind(Date.now()+60000,nowIso(),jobKind,id,claim).run();
  }catch{
    await env.DB.prepare(`UPDATE console_records SET body=json_set(body,'$.state','failed','$.retry_after',?),updated_at=?
      WHERE kind=? AND id=? AND json_extract(body,'$.claim')=?`).bind(Date.now()+300000,nowIso(),jobKind,id,claim).run().catch(()=>{});
  }
}

/** Only invoked after the authenticated exact inbound /3 callback. No
 * synthesis request blocks the IVR: the first cache miss retains original
 * authoritative text and queues a bounded Google render for next use. */
export async function withPublicSalesGoogleAudio(result:IVRResponse,env:Env,s:Settings,ctx?:ExecutionContext,reviewBuyerQuote=false) {
  const secret=callbackSecret(env);
  if(env.SALES_GOOGLE_AUDIO_MODE!=="on"||!isPublic(result)||(!env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON&&!buyerQuoteName.test(result.name))||!secret||!s.publicBaseUrl||!Array.isArray(result.files))return result;
  let base:URL;
  try{base=new URL(s.publicBaseUrl);if(base.protocol!=="https:")return result;}catch{return result;}
  const store=new BusinessStore(env.DB);
  const files=await Promise.all(result.files.map(async(file:Record<string,any>)=>{
    if(typeof file.text!=="string"||file.fileLink||file.fileId)return file;
    const text=file.text,buyer=buyerQuoteName.test(result.name);
    const spoken=buyer?buyerQuoteSpeech(text):text;
    if(!spoken)return file;
    const chunks=salesAudioChunks(spoken);
    if(!chunks.length)return file;
    try{
      const lookup=async(identity:{id:string;hash:string},gemini:boolean,allowUnapproved=false)=>{
        const {id,hash}=identity;
        const audio=await store.getAudio(id);
        if(!audio||audio.text_hash!==hash||!validWav(audio.wav))return null;
        const audioHash=await sha256Hex(audio.wav);
        if(buyer&&!allowUnapproved&&!await env.DB.prepare("SELECT 1 FROM console_records WHERE kind='buyer-quote-audio-verified' AND id=? AND json_extract(body,'$.audio_sha256')=? AND json_extract(body,'$.text_hash')=?")
          .bind(id,audioHash,hash).first())return null;
        const expiry=Math.floor(Date.now()/1000)+tokenTtlSeconds;
        const signature=await hmac(secret,id,audioHash,expiry);
        const link=base.origin+`/v1/technoline/sales-audio/${id}/${audioHash}/${expiry}/${signature}.wav`;
        const resolved={fileLink:link,fileName:prefix+hash.slice(0,16)+"-"+audioHash.slice(0,16),
          ...(reviewBuyerQuote?{model:gemini?buyerGeminiModel:"Google Cloud Chirp3-HD-Charon",voice:gemini?"Charon":"he-IL-Chirp3-HD-Charon"}:{})};
        if(buyer&&!allowUnapproved&&!reviewBuyerQuote)Object.defineProperty(resolved,VERIFIED_BUYER_QUOTE_AUDIO,{value:text,enumerable:false});
        return resolved;
      };
      const chirp=await cacheIdentity(result,text,spoken);
      if(!buyer){
        const existing=await lookup(chirp,false);
        if(existing)return existing;
        if(ctx)ctx.waitUntil(cacheGoogleSpeech(env,s,chirp.id,chirp.hash,chunks).catch(()=>{}));
        return file;
      }
      const gemini=await cacheIdentity(result,text,spoken,true);
      // Prefer independently approved Gemini, but keep previously verified
      // Chirp variants working while only unverified quotes get re-rendered.
      const approvedGemini=await lookup(gemini,true);
      if(approvedGemini)return approvedGemini;
      const approvedChirp=await lookup(chirp,false);
      if(approvedChirp)return approvedChirp;
      const stagedGemini=await lookup(gemini,true,true);
      if(stagedGemini)return reviewBuyerQuote?stagedGemini:file;
      if(ctx)ctx.waitUntil(cacheGoogleSpeech(env,s,gemini.id,gemini.hash,chunks,true).catch(()=>{}));
      return file;
    }catch{return file;}
  }));
  return {...result,files};
}

/** Do not persist ephemeral download capabilities in IVR diagnostics. */
export function salesAudioLogResult(result:IVRResponse) {
  if(!Array.isArray(result.files))return result;
  const files=result.files.map((file:Record<string,any>)=>{
    if(typeof file.fileLink!=="string")return file;
    try{
      if(new URL(file.fileLink).pathname.startsWith("/v1/technoline/sales-audio/"))
        return {fileName:file.fileName,source:"cached-google-public-menu"};
    }catch{}
    return file;
  });
  return {...result,files};
}

/** Private capability-style media download. The public route never generates
 * text, exposes arbitrary narration IDs, or returns a caller-specific asset. */
export async function salesGoogleAudioDownload(request:Request,env:Env,id:string,audioHash:string,expires:string,signature:string) {
  const secret=callbackSecret(env),expiry=Number(expires),now=Math.floor(Date.now()/1000);
  if(env.SALES_GOOGLE_AUDIO_MODE!=="on"||!secret||!/^sales-google-[a-f0-9]{64}$/.test(id)||!/^[a-f0-9]{64}$/.test(audioHash)||!/^[a-f0-9]{64}$/.test(signature)||
    !Number.isSafeInteger(expiry)||expiry<now||expiry>now+tokenTtlSeconds||!secureEqual(signature,await hmac(secret,id,audioHash,expiry)))throw new HttpError(404,"Audio unavailable");
  const audio=await new BusinessStore(env.DB).getAudio(id);
  if(!audio||audio.text_hash!==id.slice(prefix.length)||!validWav(audio.wav)||!secureEqual(audioHash,await sha256Hex(audio.wav)))throw new HttpError(404,"Audio unavailable");
  return new Response(request.method==="HEAD"?null:audio.wav,{headers:{"Content-Type":"audio/wav","Content-Length":String(audio.wav.length),"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
