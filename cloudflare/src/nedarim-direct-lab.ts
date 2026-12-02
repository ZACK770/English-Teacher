import { BusinessStore, PackageSchema } from "./business";
import { type Env, HttpError, nowIso, randomHex } from "./env";
import { PaymentStore, agorot } from "./payments";
import { visiblePhone } from "./phone";
import { isQaCustomer } from "./qa-customers";
import { submitDirectNedarim, validCard, type DirectCard, type DirectOrder } from "./nedarim-direct";
import { z } from "zod";

const pathPrefix="/v1/admin/nedarim/direct-lab";
const ID=z.string().regex(/^[0-9a-f]{32}$/);
const input=z.object({order_id:ID,card:z.object({number:z.string().max(27),expiry:z.string().max(5),cvv:z.string().max(4),identity:z.string().max(9).optional()}).strict(),confirm_charge:z.literal(true)}).strict();
const prepare=z.object({customer_id:z.string().min(1).max(100),package_id:z.string().min(1).max(100),request_id:ID}).strict();
const sim=z.object({kind:z.enum(["regular","standing"]),scenario:z.enum(["accepted","declined","unknown"])}).strict();
const ready=(env:Env)=>env.NEDARIM_DIRECT_TEST_ENABLED==="on"&&/^[0-9]{7}$/.test(env.NEDARIM_MOSAD_ID??"")&&!!env.NEDARIM_API_KEY&&!!env.NEDARIM_WEBHOOK_SECRET;
export async function isConfiguredDirectTestOwner(env:Env,customerId:string){
  const phone=visiblePhone(env.NEDARIM_DIRECT_TEST_PHONE??"");
  if(!phone)return false;
  const customer=await env.DB.prepare("SELECT primary_phone FROM customers WHERE id=?").bind(customerId).first<{primary_phone:string|null}>();
  return !!customer&&visiblePhone(customer.primary_phone??"")===phone;
}
export async function isDirectTestCustomer(env:Env,customerId:string){
  return await isQaCustomer(env.DB,customerId)||await isConfiguredDirectTestOwner(env,customerId);
}
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function body<T>(request:Request,schema:z.ZodType<T>):Promise<T>{
  // Do not log raw input or Zod errors; these may include card data.
  if(Number(request.headers.get("Content-Length")??0)>4096)throw new HttpError(413,"Invalid direct lab input");
  try{const raw=await request.text();if(raw.length>4096)throw new Error();const result=schema.safeParse(JSON.parse(raw));if(result.success)return result.data;}catch{/* fail closed */}
  throw new HttpError(422,"Invalid direct lab input");
}
const safeOrder=(o:Record<string,any>)=>({order_id:o.id,state:o.state,amount_ils:o.amount_agorot/100,receipt_id:o.state==="paid"?o.receipt_id??null:null});
async function loadOrder(env:Env,id:string){
  const order=await env.DB.prepare("SELECT * FROM payment_orders WHERE id=? AND call_id LIKE 'direct-lab-%' AND channel='direct'").bind(id).first<Record<string,any>>();
  if(!order||!await isDirectTestCustomer(env,order.customer_id))throw new HttpError(404,"Direct lab order not found");
  return order;
}
// Atomic with the observed order state: a racing signed settlement can either
// resolve an existing issue or make the conditional insert a no-op.
async function directIssue(env:Env,orderId:string,kind:"direct_unknown"|"direct_declined",state:"awaiting_settlement"|"failed",message:string){
  await env.DB.prepare(`INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at)
    SELECT ?,id,?,?,? FROM payment_orders WHERE id=? AND channel='direct' AND state=?`)
    .bind(kind+"-"+orderId,kind,message,nowIso(),orderId,state).run();
}
function checkLabPackage(raw:unknown,allowInactive=false){
  const p=PackageSchema.safeParse(raw);
  if(!p.success||(!p.data.active&&!allowInactive)||p.data.phone_enabled!==false||p.data.billing==="monthly"||p.data.duration_months||agorot(p.data.price_ils)>100)throw new HttpError(422,"Direct live lab requires an active hidden one-time package of up to ILS 1");
  return p.data;
}

/** Owner-only test path; separate from the public teacher and PBX. No live
 * standing order until renewal semantics and merchant permissions are verified. */
export async function directLab(request:Request,env:Env,path:string,owner:boolean,provider:typeof fetch=fetch):Promise<Response|null>{
  if(path!==pathPrefix&&!path.startsWith(pathPrefix+"/"))return null;
  if(!owner)throw new HttpError(403,"Forbidden");
  if(path===pathPrefix&&request.method==="GET")return response({live_regular_enabled:ready(env),live_standing_enabled:false,simulation_enabled:true});
  if(path===pathPrefix+"/simulate"&&request.method==="POST"){
    const p=await body(request,sim);
    const order:DirectOrder={id:"a".repeat(32),clientName:"Synthetic QA",phone:"",amountAgorot:100,kind:p.kind,installments:1,renewalDay:15,renewalCount:3};
    const mock:typeof fetch=async()=>p.scenario==="unknown"?new Response("unavailable",{status:503}):Response.json(p.scenario==="declined"?{Status:"Error"}:{Status:"OK",Amount:"1.00",Currency:"1",...(p.kind==="regular"?{TransactionId:"12345",Confirmation:"123456"}:{KevaId:"98765"})});
    const synthetic:DirectCard={number:"4242424242424242",expiry:"1229",cvv:"123"};
    const r=await submitDirectNedarim({mosad:"1234567",apiPassword:"synthetic",terminal:"synthetic"},order,synthetic,mock);
    return response({simulation:true,kind:p.kind,state:r.state,settled:false,external_request:false});
  }
  if(path===pathPrefix+"/order"&&request.method==="GET"){
    const id=ID.safeParse(new URL(request.url).searchParams.get("id"));if(!id.success)throw new HttpError(422,"Invalid order");
    return response(safeOrder(await loadOrder(env,id.data)));
  }
  if(!ready(env))throw new HttpError(409,"Direct live lab is disabled");
  if(path===pathPrefix+"/prepare"&&request.method==="POST"){
    const p=await body(request,prepare);
    if(!await isDirectTestCustomer(env,p.customer_id))throw new HttpError(403,"QA customer required");
    const b=new BusinessStore(env.DB);
    const ownerOnlyPackage=p.package_id===env.NEDARIM_DIRECT_VOICE_PACKAGE_ID&&await isConfiguredDirectTestOwner(env,p.customer_id);
    const pkg=checkLabPackage(await b.record("packages",p.package_id),ownerOnlyPackage);
    const store=new PaymentStore(b),callId="direct-lab-"+p.request_id;
    const old=await store.orderForCall(callId);
    if(old&&(old.customer_id!==p.customer_id||old.package_id!==p.package_id))throw new HttpError(409,"Request already used");
    // The production QA package remains inactive in the public catalog. Only
    // the configured owner may prepare this exact hidden one-time test intent.
    if(!old&&ownerOnlyPackage&&!pkg.active){
      const now=nowIso();
      await env.DB.prepare(`INSERT OR IGNORE INTO payment_orders(id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,channel,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'selected','direct',?,?)`).bind(randomHex(16),callId,p.customer_id,p.package_id,JSON.stringify({...pkg,test_payment:true}),agorot(pkg.price_ils),(await b.economics()).vat_rate,now,now).run();
    }
    const order=old??await store.orderForCall(callId)??await store.create(callId,p.customer_id,p.package_id,true);
    if(order.customer_id!==p.customer_id||order.package_id!==p.package_id)throw new HttpError(409,"Order mismatch");
    await env.DB.prepare("UPDATE payment_orders SET channel='direct',snapshot=json_set(snapshot,'$.test_payment',1) WHERE id=? AND call_id=? AND state='selected'").bind(order.id,callId).run();
    return response(safeOrder(await loadOrder(env,order.id)));
  }
  if(path===pathPrefix+"/charge"&&request.method==="POST"){
    const p=await body(request,input),order=await loadOrder(env,p.order_id);
    if(order.state!=="selected")return response(safeOrder(order),409);
    if(!validCard(p.card))throw new HttpError(422,"Invalid card details");
    const b=new BusinessStore(env.DB);
    const ownerOnlyPackage=order.package_id===env.NEDARIM_DIRECT_VOICE_PACKAGE_ID&&await isConfiguredDirectTestOwner(env,order.customer_id);
    const pkg=checkLabPackage(await b.record("packages",order.package_id),ownerOnlyPackage);
    if(agorot(pkg.price_ils)!==order.amount_agorot||order.amount_agorot>100)throw new HttpError(409,"Order amount changed");
    const customer=await b.record("customers",order.customer_id);if(!customer)throw new HttpError(404,"QA customer not found");
    const cutoff=new Date(Date.now()-30*60_000).toISOString().replace("Z","+00:00");
    // One claim and one network submission; block any other unresolved direct
    // attempt for that QA customer even on a new request_id.
    const claim=await env.DB.prepare(`UPDATE payment_orders SET state='issued',updated_at=? WHERE id=? AND state='selected' AND created_at>?
      AND NOT EXISTS(SELECT 1 FROM payment_orders other WHERE other.customer_id=? AND other.id<>? AND other.call_id LIKE 'direct-lab-%'
      AND (other.state IN ('issued','awaiting_settlement') OR EXISTS(SELECT 1 FROM payment_issues i WHERE i.order_id=other.id AND i.kind='direct_unknown' AND i.status='open')))`).bind(nowIso(),order.id,cutoff,order.customer_id,order.id).run();
    if(claim.meta.changes!==1)throw new HttpError(409,"Order expired, already submitted or another payment needs review");
    const result=await submitDirectNedarim({mosad:env.NEDARIM_MOSAD_ID!,apiPassword:env.NEDARIM_DIRECT_API_PASSWORD,terminal:env.NEDARIM_DIRECT_TERMINAL},
      {id:order.id,kind:"regular",amountAgorot:order.amount_agorot,clientName:String(customer.name||"SpeakCall QA"),phone:String(customer.phone||""),installments:1},p.card,provider).catch(()=>({state:"unknown" as const}));
    if(result.state==="declined"){
      await env.DB.prepare("UPDATE payment_orders SET state='failed',updated_at=? WHERE id=? AND state='issued'").bind(nowIso(),order.id).run();
      await directIssue(env,order.id,"direct_declined","failed","החיוב הישיר סורב.").catch(()=>{});
    } else {
      // Accepted only means provider acknowledged. PaymentStore's existing signed
      // callback/authenticated history still controls actual ledger settlement.
      await env.DB.prepare("UPDATE payment_orders SET state='awaiting_settlement',confirmation=?,updated_at=? WHERE id=? AND state='issued'")
        .bind(result.state==="accepted"?result.confirmation??"":"",nowIso(),order.id).run();
      if(result.state==="unknown")await directIssue(env,order.id,"direct_unknown","awaiting_settlement","תוצאת חיוב ישיר אינה ודאית. אין לחייב שוב לפני אימות מול נדרים.").catch(()=>{});
      if(result.state==="accepted"&&result.transactionId&&result.confirmation){
        // Fast independent verification for the live conversation. Do not
        // advance the global report cursor, retry a charge, or trust an echo.
        const tx=Number(result.transactionId);
        if(Number.isSafeInteger(tx)&&tx>0){
          try{
            const store=new PaymentStore(b);
            const rows=await store.providerRows(env,"GetHistoryJson",tx-1,provider,4500);
            const matches=rows.filter(row=>String(row.TransactionId??"")===result.transactionId&&
              String(row.Groupe??"")==="dibura-"+order.id&&String(row.Confirmation??"")===result.confirmation&&
              (!row.MosadNumber||String(row.MosadNumber)===env.NEDARIM_MOSAD_ID));
            if(matches.length===1)await store.settle({...matches[0],MosadNumber:env.NEDARIM_MOSAD_ID},env.NEDARIM_MOSAD_ID!);
          }catch{/* leave pending for the existing signed webhook / reconciliation */}
        }
      }
    }
    return response({...safeOrder(await loadOrder(env,order.id)),provider_state:result.state});
  }
  throw new HttpError(404,"Not found");
}
