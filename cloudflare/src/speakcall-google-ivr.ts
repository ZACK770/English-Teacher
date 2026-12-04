import {concat, wav} from "./audio";
import {BasicTranslator} from "./basic";
import {BusinessStore} from "./business";
import {HttpError, randomHex, sha256Hex, type Env, type Settings} from "./env";
import {reviewedMenuRecordingForText, legacyMenuSourceText} from "./phone-audio";
import type {IVRResponse} from "./pbx";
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
const transientId = /^scg-(\d{10})-[a-f0-9]{32}$/;
const downloadPrefix = "/v1/technoline/incoming-google/";
const lifeSeconds = 600;

// Short-lived, unguessable bearer URLs can be retried by the provider. Do not
// publish caller-specific names or transcripts in the path or in public assets.
async function dynamicFile(text:string, env:Env, s:Settings, origin:string) {
  const chunks=salesAudioChunks(text);
  if (!chunks.length) throw new Error("Invalid Google prompt");
  const voice=new BasicTranslator(env,s);
  const parts=[];
  let bytes=0;
  for (const chunk of chunks) {
    const pcm=await voice.speak(chunk,"he-IL","Chirp3-HD-Charon",false);
    bytes+=pcm.length;
    if (pcm.length<320 || pcm.length%2 || bytes>1_600_000 || !pcm.some(Boolean)) throw new Error("Invalid Google audio");
    parts.push(pcm);
  }
  const file=wav(concat(parts),8000), hash=await sha256Hex(file);
  const expires=Math.floor(Date.now()/1000)+lifeSeconds;
  const id="scg-"+expires+"-"+randomHex(16);
  await new BusinessStore(env.DB).saveAudio(id,await sha256Hex(text),file);
  return {fileLink:origin+downloadPrefix+id+"/"+hash+".wav",fileName:id};
}
export async function incomingGoogleDownload(request:Request, env:Env, id:string, hash:string) {
  const match=transientId.exec(id), now=Math.floor(Date.now()/1000);
  if(!match || Number(match[1])<=now || Number(match[1])>now+lifeSeconds || !/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(404,"Audio unavailable");
  const data=await new BusinessStore(env.DB).getAudio(id);
  if(!data || await sha256Hex(data.wav)!==hash) throw new HttpError(404,"Audio unavailable");
  return new Response(request.method==="HEAD"?null:data.wav,{headers:{"Content-Type":"audio/wav","Content-Length":String(data.wav.byteLength),"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
export async function purgeExpiredIncomingGoogle(env:Env) {
  await env.DB.prepare("DELETE FROM narration_audio WHERE narration_id GLOB 'scg-[0-9]*' AND narration_id < ?").bind("scg-"+(Math.floor(Date.now()/1000)+1)+"-").run();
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
      let text=typeof file.text==="string"?file.text.trim():"";
      if(file.fileLink){
        const url=new URL(file.fileLink);
        if(url.origin!==origin || url.search || url.hash)throw new Error("Unverified media");
        const name=url.pathname.replace(/^\/brand\/phone\//,"");
        if(signedSales.test(url.pathname) || (url.pathname==="/brand/phone/"+name && brandFiles.has(name))){
          files.push({fileLink:url.href,...(file.fileName?{fileName:file.fileName}:{})});continue;
        }
        text=legacyMenuSourceText(name)??"";
      }
      if(!text || file.fileId || /^isaacBuyerQuote/.test(item.name??""))throw new Error("Unverified prompt");
      const fixed=reviewedMenuRecordingForText(text) ?? (text===legacyMenuSourceText(hiddenGoogleFile)?hiddenGoogleFile:undefined);
      if(fixed && brandFiles.has(fixed)) files.push({fileLink:origin+"/brand/phone/"+fixed,fileName:fixed.slice(0,-4)});
      else files.push(await dynamicFile(text,env,s,origin));
    }
    return {...item,files};
  };
  try {return await render(result);}
  catch {
    console.warn("SpeakCall Google IVR audio unavailable");
    if(!identified || path===base+"/4/1")return {type:"hangup"};
    return {type:"goTo",goTo:path===base+"/4" || path===base+"/4/2"?base+"/4/1":base+"/4",removeParams:["isaacServiceMode","isaacMessage","FILEID_isaacMessage","isaacThanks"]};
  }
}
