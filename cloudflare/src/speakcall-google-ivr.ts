import {HIDDEN_CALLER_MESSAGE} from "./phone";
import {contentDenialMessage} from "./content-safety";
import {verifiedVendorMessages,verifiedFixedBytes} from "./verified-fixed-google";
import type {PhoneNotice} from "./phone-notice";
import {concat, wav} from "./audio";
import {BasicTranslator} from "./basic";
import {BusinessStore} from "./business";
import {HttpError, sha256Hex, type Env, type Settings} from "./env";
import {reviewedMenuRecordingForText, legacyMenuSourceText} from "./phone-audio";
import type {IVRResponse} from "./pbx";
import {isAdditionalFixedPrompt} from "./static-phone-copy";
import {salesAudioChunks} from "./sales-menu-audio";
import menuReview from "../../docs/phone-menu-audio-review-20261203.json";
import faqReview from "../../docs/phone-faq-audio-review-20261203.json";

// Original Google Gemini asset from beaf66e; decoded provider WAV was also
// independently transcribed verbatim. Its filename predates content hashing.
const hiddenGoogleFile="hidden_caller-84c1d772f23b.wav";
const brandFiles = new Set([
  hiddenGoogleFile,
  ...Object.values(menuReview).filter(c => c.asr_verified_exact && c.ivr_static_map_candidate && /gemini|chirp/i.test(c.tts_model)).map(c => c.file),
  ...Object.entries(faqReview).filter(([,c]) => c.asr_verified_exact && c.ivr_static_map_candidate && /gemini|chirp/i.test(c.tts_model)).map(([key,c]) => key+"-"+c.sha256.slice(0,12)+".wav"),
]);
const signedSales = /^\/v1\/technoline\/sales-audio\/sales-google-[a-f0-9]{64}\/[a-f0-9]{64}\/\d{1,12}\/[a-f0-9]{64}\.wav$/;
const fixedPrefix="fixed-google-v1-";
const downloadPrefix="/v1/technoline/fixed-google/";
async function fixedRecording(text:string,env:Env,s:Settings) {
  // Only exact fixed scripts can reach this cache. A change to the text or voice
  // changes the cache key. No account, caller name or free conversation enters it.
  const textHash=await sha256Hex(JSON.stringify(["he-IL-Chirp3-HD-Charon",text]));
  const id=fixedPrefix+textHash, store=new BusinessStore(env.DB);
  let file=(await store.getAudio(id))?.wav;
  if(!file){
    const chunks=salesAudioChunks(text);
    if(!chunks.length)throw new Error("Invalid fixed prompt");
    const voice=new BasicTranslator(env,s);
    const parts=[];
    let bytes=0;
    for(const chunk of chunks){
      const pcm=await voice.speak(chunk,"he-IL","Chirp3-HD-Charon",false);
      bytes+=pcm.length;
      if(pcm.length<320 || pcm.length%2 || bytes>1_600_000 || !pcm.some(Boolean))throw new Error("Invalid fixed audio");
      parts.push(pcm);
    }
    file=wav(concat(parts),8000);
    await env.DB.prepare("INSERT OR IGNORE INTO narration_audio VALUES (?,?,?,datetime('now'))")
      .bind(id,textHash,file).run();
    // Concurrent synthesis may have produced another valid rendition first.
    file=(await store.getAudio(id))?.wav;
  }
  if(!file)throw new Error("Fixed audio unavailable");
  const hash=await sha256Hex(file);
  return {file,hash,textHash,id};
}
const noticeCopy:Record<PhoneNotice,string>={"fault":"מצטערים, אירעה תקלה טכנית. אנא נסו שוב מאוחר יותר.","overload":"הקו עמוס כרגע. אנא נסו שוב בעוד זמן קצר.","ended":"השיחה הסתיימה. תודה ולהתראות.","renew":"כדי להמשיך ללמוד, אפשר לחדש את המנוי."};
const legacyNotices:Record<string,PhoneNotice>={
  "call-fault-7c8049ae5bf4.wav":"fault","call-overload-b7ba67e64172.wav":"overload",
  "call-renew-39454adaae1c.wav":"renew","call-ended-06b034d49305.wav":"ended",
};
export async function fixedTerminalWav(notice:PhoneNotice,env:Env,s:Settings) {
  const reviewed=await verifiedFixedBytes(env,"worker-"+notice).catch(()=>null);
  return reviewed??(await fixedRecording(noticeCopy[notice],env,s)).file;
}
export async function fixedDenialWav(text:string,env:Env,s:Settings){
  if(text===HIDDEN_CALLER_MESSAGE && env.ASSETS){
    const response=await env.ASSETS.fetch(new Request("https://assets.invalid/brand/phone/"+hiddenGoogleFile));
    if(response.ok){
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(await sha256Hex(bytes)==="757a088ff8df3d7cc7f9ca1c2120f1bdc14134c2a89941c50d81121d73130b51")return bytes;
    }
  }
  if(text!==HIDDEN_CALLER_MESSAGE && text!==contentDenialMessage("content_blocked") && text!==contentDenialMessage("content_suspended"))return null;
  return (await fixedRecording(text,env,s)).file;
}
async function fixedFile(text:string,env:Env,s:Settings,origin:string){
  const {textHash,hash,id}=await fixedRecording(text,env,s);
  return {fileLink:origin+downloadPrefix+textHash+"/"+hash+".wav",fileName:id};
}
export async function fixedGoogleDownload(request:Request,env:Env,textHash:string,hash:string){
  if(!/^[a-f0-9]{64}$/.test(textHash) || !/^[a-f0-9]{64}$/.test(hash))throw new HttpError(404,"Audio unavailable");
  const row=await new BusinessStore(env.DB).getAudio(fixedPrefix+textHash);
  if(!row || row.text_hash!==textHash || await sha256Hex(row.wav)!==hash)throw new HttpError(404,"Audio unavailable");
  return new Response(request.method==="HEAD"?null:row.wav,{headers:{"Content-Type":"audio/wav","Content-Length":String(row.wav.byteLength),"Cache-Control":"public, max-age=86400, immutable","X-Content-Type-Options":"nosniff"}});
}
export async function googleOnlyIvr(result:IVRResponse, env:Env, s:Settings, path:string, identified:boolean):Promise<IVRResponse> {
  const origin=new URL(s.publicBaseUrl).origin;
  const base=s.projectPath.replace(/\/$/,"");
  const render=async (item:IVRResponse):Promise<IVRResponse>=>{
    if(Array.isArray(item))return Promise.all(item.map(render));
    if(item.systemMessages) {
      const {systemMessages,...rest}=item;
      const mapped=Array.isArray(systemMessages)
        ? await Promise.all(systemMessages.map(async (entry:IVRResponse) => ({...entry,files:(await render({files:entry.files})).files})))
        : Object.fromEntries(await Promise.all(Object.entries(systemMessages).map(async ([code,parts]) => [code,(await render({files:parts})).files])));
      return {...await render(rest),systemMessages:mapped};
    }
    if(!Array.isArray(item.files))return item;
    const files=[];
    for(const file of item.files){
      let staticRecording=false;
      let text=typeof file.text==="string"?file.text.trim():"";
      if(/^isaacBuyerQuote/.test(item.name??"")){files.push(file);continue;} // Billing owns nonce-bound verification.
      if(file.fileLink){
        const url=new URL(file.fileLink);
        if(url.origin!==origin || url.search || url.hash)throw new Error("Unverified media");
        const name=url.pathname.replace(/^\/brand\/phone\//,"");
        if(signedSales.test(url.pathname) || (url.pathname==="/brand/phone/"+name && brandFiles.has(name))){
          files.push({fileLink:url.href,...(file.fileName?{fileName:file.fileName}:{})});continue;
        }
        text=legacyMenuSourceText(name)??noticeCopy[legacyNotices[name]]??"";
        staticRecording=true;
      }
      if(file.fileId || (staticRecording && !text))throw new Error("Unverified fixed media");
      const fixed=reviewedMenuRecordingForText(text) ?? (text===legacyMenuSourceText(hiddenGoogleFile)?hiddenGoogleFile:undefined);
      if(fixed && brandFiles.has(fixed)) files.push({fileLink:origin+"/brand/phone/"+fixed,fileName:fixed.slice(0,-4)});
      else if(staticRecording || isAdditionalFixedPrompt(text))files.push(await fixedFile(text,env,s,origin));
      else files.push(file); // Caller-specific and live prompts keep their existing delivery.
    }
    return {...item,files};
  };
  try {
    const rendered=await render(result);
    const attach=(item:IVRResponse)=>verifiedVendorMessages(item,env,origin).catch(()=>item);
    return Array.isArray(rendered)?await Promise.all(rendered.map(attach)):await attach(rendered);
  }
  catch {
    console.warn("SpeakCall Google IVR audio unavailable");
    if(!identified || path===base+"/4/1")return {type:"hangup"};
    return {type:"goTo",goTo:path===base+"/4" || path===base+"/4/2"?base+"/4/1":base+"/4",removeParams:["isaacServiceMode","isaacMessage","FILEID_isaacMessage","isaacThanks"]};
  }
}
