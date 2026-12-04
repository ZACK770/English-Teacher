import {HttpError,sha256Hex,type Env} from "./env";
import {BusinessStore} from "./business";
import type {IVRResponse} from "./pbx";

const approvedKind="ivr-fixed-google-approved";
const models=new Set(["gemini-3.8-flash-tts","gemini-2.5-flash-preview-tts","Google Cloud Chirp 3 HD"]);
const sources = new Map<string,string>([
  ["vendor-s3000","e1d1588b2cc4940de55c728311c2fb760590b1357038076af26467039af3b00d"],
  ["vendor-s3003","497016744827a85bfc3befeabfeeca7812b31cdaad74c37734b85772d21f9cf2"],
  ["vendor-s3004","0395d1125376d8abeb2e6e770508707cbdcd688d0f482c1830b45962a3dab40c"],
  ["vendor-s3005","f50de78671e4783a66cf8e226a42127977bad78d45487303117eb189b05dd6f3"],
  ["vendor-s3006","dcae8c20194f668aa1daa4f17f54ddd7f5cf94080c0c84cf3495bd5fbdea886d"],
  ["vendor-s3007","a8107c3ffedd78d1b3fe75f781f55260b1dd2bd23b0643e4aaa2c868dd6ee08e"],
  ["vendor-s3008","aa72eb27d49dc82c1ba498b160d343f36496c10f8fceb7f156d26f0bbf345473"],
  ["vendor-s3009","66e6c690b3758f3c7e2267d420b07c8e8ed0901b65fbe2014a7fea194ff54c23"],
  ["vendor-s3010","d536c6fc1f459450547f208f84069c826f9b9e3707052ded83c3f1f29373fcb4"],
  ["vendor-s3011","fb4961608b05d1e126e851f89f11fa0f06206a2d56849f55d06e025d6c94b79f"],
  ["vendor-s3012","2c68eff63d1bb7c6218c73777ad4d4f95eb1f5841e0a07184c550d70c94e7e90"],
  ["vendor-s3015","6eec12f59e17c18ec3c9d47799b0a1a8e7445be10e6e78b33ed74d005410e3bc"],
  ["vendor-s5001","5bf308791158abdbe79ce5b7a46fb0d69097c72bd33fc5cd0531a7e0e73e7a66"],
  ["vendor-s5002","2f35b3754953c7fe923ee7264ff7bd7b5b32240c141aecc2667220952d2f80f4"],
  ["vendor-s5008","8911abf7619860419be722c42e5e079d9eec367fbab8e149835ba42ba7387cd5"],
  ["vendor-ext-deny","9aa556883736afaefc18ee5620dc6db0f766df314a6c83f920e236667ad2a502"],
  ["vendor-ext-deny-list","fa9a9a0bb32d09a414311127742a9ab825ba898838acd2fb44578fc75d449464"],
  ["vendor-s1001","894a5f9e7e79206b92d6e08d55bb04d3a36acdfe93ea0e16b7f97cd0814566ec"],
  ["vendor-s1005","d570bc6accaf071d45de2370c122eaf5c1d6bfc03fcd6837ae63ea60ade3b52f"],
  ["worker-quota-unknown","c6e65d7d506b698c8d10fef8aa29f424a729e4801490a25c23abda86b1db427b"],
  ["worker-fault","ce9dd7c8b0a1a866f05ac24795f6991517c1cb1f95dcb8bcc0f46d6e24b80e7a"],
  ["worker-overload","72de19171542b6de90229ac21c20eb47649e7dad42a306e9728279c783e71597"],
  ["worker-ended","71bcbfef2009821b548fd3c91e2c8b7c01f3b9558687c79e56f7476f6866045a"],
  ["worker-renew","8d5031befb98db113cc465412686ce7533cb04ca647e10a15e7e0862d7a4419b"],
]);
type Proof={text_sha256:string;audio_sha256:string;cache_id:string;model:string;voice:string};
function validProof(slug:string, proof:Proof){
  return sources.get(slug)===proof.text_sha256 && /^[a-f0-9]{64}$/.test(proof.audio_sha256)
    && /^ivr-preview-[a-f0-9]{64}$/.test(proof.cache_id) && models.has(proof.model)
    && ["Charon","he-IL-Chirp3-HD-Charon"].includes(proof.voice);
}
export async function verifiedFixedBytes(env:Env,slug:string,hash?:string):Promise<Uint8Array|null>{
  if(!sources.has(slug))return null;
  const store=new BusinessStore(env.DB);
  const proof=await store.record(approvedKind,slug) as Proof|null;
  if(!proof||!validProof(slug,proof)||(hash && hash!==proof.audio_sha256))return null;
  const file=await store.getAudio(proof.cache_id);
  if(!file || await sha256Hex(file.wav)!==proof.audio_sha256)return null;
  return file.wav;
}
export async function verifiedFixedDownload(request:Request,env:Env,slug:string,hash:string){
  const bytes=await verifiedFixedBytes(env,slug,hash);
  if(!bytes)throw new HttpError(404,"Audio unavailable");
  return new Response(request.method==="HEAD"?null:bytes,{headers:{"Content-Type":"audio/wav","Content-Length":String(bytes.length),"Cache-Control":"public, max-age=86400, immutable","X-Content-Type-Options":"nosniff"}});
}
export async function verifiedVendorMessages(item:IVRResponse,env:Env,origin:string){
  if(item.type!=="creditCard" && item.type!=="record")return item;
  const prefix=item.type==="creditCard"?"vendor-s30":"vendor-s50";
  const rows=await env.DB.prepare("SELECT id,body FROM console_records WHERE kind=? AND id LIKE ?").bind(approvedKind,prefix+"%").all<{id:string;body:string}>();
  const extra:Record<string,unknown[]>={};
  for(const row of rows.results){
    const proof=JSON.parse(row.body) as Proof;
    if(!sources.has(row.id)||!validProof(row.id,proof))continue;
    const code=row.id.slice("vendor-".length).toUpperCase();
    extra[code]=[{fileLink:origin+"/v1/technoline/verified-google/"+row.id+"/"+proof.audio_sha256+".wav",fileName:row.id+"-"+proof.audio_sha256.slice(0,12)}];
  }
  if(!Object.keys(extra).length)return item;
  // Overrides apply only to the official static fragments. Native variables
  // (entered digits, amount, confirmation and decline reason) stay at the PBX.
  if(Array.isArray(item.systemMessages)){
    const present=new Set(item.systemMessages.map((e:{sm:string})=>e.sm));
    return {...item,systemMessages:[...item.systemMessages,...Object.entries(extra).filter(([sm])=>!present.has(sm)).map(([sm,files])=>({sm,files}))]};
  }
  return {...item,systemMessages:{...extra,...item.systemMessages}};
}
