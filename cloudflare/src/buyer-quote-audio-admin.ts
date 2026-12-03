import { BusinessStore, PackageSchema } from "./business";
import { buyerQuoteText, canPurchaseByPhone, SCHOOL_SALES_PACKAGE_IDS } from "./payments";
import { type Env, type Settings, HttpError, settings, sha256Hex } from "./env";
import { markPublicSalesMenu, publicPackageForSalesAudio, withPublicSalesGoogleAudio } from "./sales-menu-audio";
import { START_PACKAGE, START_INTRO_PRICE, START_RENEWAL_PRICE, START_MINUTES, startIntroEnabled } from "./start-intro";
import { BUYER_REQUOTE_COPY } from "./buyer-sales";

type Variant={id:string;amount?:number;text:string};
async function currentManifest(env:Env) {
  const b=new BusinessStore(env.DB);
  const introEnabled=await startIntroEnabled(env.DB);
  const variants:Variant[]=[];
  for(const id of SCHOOL_SALES_PACKAGE_IDS){
    const parsed=PackageSchema.safeParse(await b.record("packages",id));
    if(!parsed.success)continue;
    const p=parsed.data;
    if(!p.active||!p.phone_enabled||p.price_ils<=0||!canPurchaseByPhone(p)||!publicPackageForSalesAudio({...p,id}))continue;
    variants.push({id,amount:p.price_ils,text:buyerQuoteText(p,p.price_ils)});
    if(id===START_PACKAGE&&introEnabled&&p.billing==="monthly"&&p.price_ils===START_RENEWAL_PRICE&&p.first_month_price_ils===START_INTRO_PRICE&&p.minutes===START_MINUTES&&(p.monthly_minutes||p.minutes)===START_MINUTES)
      variants.push({id,amount:START_INTRO_PRICE,text:buyerQuoteText(p,START_INTRO_PRICE)});
  }
  variants.push({id:"reconfirm",text:BUYER_REQUOTE_COPY});
  return {variants,manifest_sha256:await sha256Hex(JSON.stringify(variants))};
}

async function renderVariant(v:Variant,env:Env,s:Settings,ctx?:ExecutionContext) {
  // Synthetic name stays strictly within the internal public menu allowlist;
  // normalization means the cache is reused by each real fresh nonce. Never
  // emit this as a user callback name or expose a payment module.
  const menu=markPublicSalesMenu({type:"simpleMenu",name:"isaacBuyerQuote0000000000000000",enabledKeys:"0,1",files:[{text:v.text}]});
  const r=await withPublicSalesGoogleAudio(menu,env,s,ctx,true);
  const wav=r.files[0]?.fileLink;
  return {...v,ready:!!wav,...(wav?{wav,model:r.files[0].model,voice:r.files[0].voice}:{})};
}

/** Owner-only catalog prewarming; no caller, arbitrary script, quote reservation,
 * order, credit card, or outbound call. Derived from current public catalog. */
export async function buyerQuoteAudioAdmin(request:Request,env:Env,s:Settings,ctx?:ExecutionContext) {
  if(!["GET","POST"].includes(request.method))return new Response(null,{status:405,headers:{Allow:"GET, POST"}});
  if(request.method==="POST"&&!ctx)throw new HttpError(503,"Audio queue unavailable");
  const manifest=await currentManifest(env);
  const result=await Promise.all(manifest.variants.map(v=>renderVariant(v,env,s,request.method==="POST"?ctx:undefined)));
  return Response.json({manifest_sha256:manifest.manifest_sha256,variants:result,mode:request.method==="POST"?"queued-if-missing":"read-only"},{
    headers:{"Cache-Control":"private, no-store"}
  });
}

// The private operations queue accepts one exact current catalog manifest only.
// There is no public trigger, arbitrary text, callback, charge, or periodic
// generation on its own. A privileged owner/operations record opts in.
const QUEUE="buyer-quote-audio-warm-jobs";
const JOB="current-catalog-v3";
export async function processBuyerQuoteAudioWarmQueue(env:Env) {
  const now=Date.now();
  const job=await env.DB.prepare(`UPDATE console_records SET updated_at=datetime('now'),body=json_set(body,
    '$.state','running','$.lease_until',?,'$.attempts',coalesce(json_extract(body,'$.attempts'),0)+1)
    WHERE kind=? AND id=? AND json_extract(body,'$.state') IN ('pending','running')
      AND coalesce(json_extract(body,'$.lease_until'),0)<? AND coalesce(json_extract(body,'$.attempts'),0)<3
    RETURNING json_extract(body,'$.manifest_sha256') AS requested, json_extract(body,'$.attempts') AS attempts`)
    .bind(now+300_000,QUEUE,JOB,now).first<{requested:string;attempts:number}>();
  if(!job)return;
  let state="failed",failure="catalog_unavailable",assets:Record<string,unknown>[]=[];
  try{
    const manifest=await currentManifest(env);
    if(!/^[a-f0-9]{64}$/.test(job.requested)||manifest.manifest_sha256!==job.requested){
      failure="catalog_changed";
    }else{
      const jobs:Promise<unknown>[]=[];
      const capture={waitUntil:(p:Promise<unknown>)=>jobs.push(p)} as unknown as ExecutionContext;
      // At most two expensive Gemini renders at once. Existing four
      // independently approved clips return immediately and aren't regenerated.
      for(let i=0;i<manifest.variants.length;i+=2){
        await Promise.all(manifest.variants.slice(i,i+2).map(v=>renderVariant(v,env,settings(env),capture)));
        await Promise.allSettled(jobs.splice(0));
      }
      // Do not record expiring signed capabilities in the D1 operations ledger.
      // Only safe public-content cache IDs and hashes; exact WAV is in its
      // existing narration table and may be read by authorized operations.
      assets=await Promise.all(manifest.variants.map(async v=>{
        const r=await renderVariant(v,env,settings(env));
        const path=r.wav?new URL(r.wav).pathname.split("/"):null;
        return {id:v.id,...(v.amount!==undefined?{amount:v.amount}:{}),text_sha256:await sha256Hex(v.text),
          ready:r.ready,...(path?{cache_id:path[4],audio_sha256:path[5],model:r.model,voice:r.voice}:{})};
      }));
      const all=assets.every(v=>v.ready);
      state=all?"ready":job.attempts<3?"pending":"failed";
      failure=all?"":"audio_unavailable";
    }
  }catch{state=job.attempts<3?"pending":"failed";}
  await env.DB.prepare(`UPDATE console_records SET updated_at=datetime('now'),body=json_set(body,'$.state',?,
    '$.lease_until',?,'$.failure',?,'$.assets',json(?))
    WHERE kind=? AND id=? AND json_extract(body,'$.state')='running' AND json_extract(body,'$.attempts')=?
      AND json_extract(body,'$.manifest_sha256') IS ?`)
    .bind(state,state==="pending"?now+300_000:0,failure,JSON.stringify(assets),QUEUE,JOB,job.attempts,job.requested).run();
}
