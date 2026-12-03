import { BusinessStore, PackageSchema } from "./business";
import { buyerQuoteText, canPurchaseByPhone, SCHOOL_SALES_PACKAGE_IDS } from "./payments";
import { type Env, type Settings, HttpError } from "./env";
import { markPublicSalesMenu, publicPackageForSalesAudio, withPublicSalesGoogleAudio } from "./sales-menu-audio";
import { START_PACKAGE, START_INTRO_PRICE, START_RENEWAL_PRICE, START_MINUTES, startIntroEnabled } from "./start-intro";
import { BUYER_REQUOTE_COPY } from "./buyer-sales";

/** Owner-only catalog prewarming; no caller, arbitrary script, quote reservation,
 * order, credit card, or outbound call. Derived from current public catalog. */
export async function buyerQuoteAudioAdmin(request:Request,env:Env,s:Settings,ctx?:ExecutionContext) {
  if(!["GET","POST"].includes(request.method))return new Response(null,{status:405,headers:{Allow:"GET, POST"}});
  if(request.method==="POST"&&!ctx)throw new HttpError(503,"Audio queue unavailable");
  const b=new BusinessStore(env.DB);
  const introEnabled=await startIntroEnabled(env.DB);
  const variants:{id:string;amount?:number;text:string}[]=[];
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
  const result=await Promise.all(variants.map(async(v)=>{
    // Synthetic name stays strictly within the internal public menu allowlist;
    // normalization means the cache is reused by each real fresh nonce. Never
    // emit this as a user callback name or expose a payment module.
    const menu=markPublicSalesMenu({type:"simpleMenu",name:"isaacBuyerQuote0000000000000000",enabledKeys:"0,1",files:[{text:v.text}]});
    const r=await withPublicSalesGoogleAudio(menu,env,s,request.method==="POST"?ctx:undefined);
    const wav=r.files[0]?.fileLink;
    return {...v,ready:!!wav,...(wav?{wav}:{})};
  }));
  return Response.json({variants:result,mode:request.method==="POST"?"queued-if-missing":"read-only"},{
    headers:{"Cache-Control":"private, no-store"}
  });
}
