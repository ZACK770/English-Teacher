/** Independent Nedarim gateway. Keep card data out of model tools, logs, DB and
 * responses. The caller must claim a durable, consented order before calling. */
const BASE = "https://www.matara.pro/nedarimplus/V6/Files/WebServices/";
export type DirectKind = "regular" | "standing";
export type DirectCard = { number:string; expiry:string; cvv:string; identity?:string };
export type DirectOrder = {
  id:string; amountAgorot:number; clientName:string; phone:string;
  kind:DirectKind; installments?:number; renewalDay?:number; renewalCount?:number;
};
type Config = { mosad:string; apiPassword?:string; terminal?:string };
export type DirectResult =
  | { state:"declined" }
  | { state:"unknown" }
  | { state:"accepted"; transactionId?:string; confirmation?:string; kevaId?:string; amountAgorot:number };

export function validCard(card:DirectCard):boolean {
  const n=card.number.replace(/[ -]/g,"");
  if(!/^\d{13,19}$/.test(n)||! /^(?:0[1-9]|1[0-2])\d{2}$/.test(card.expiry.replace("/",""))||! /^\d{3,4}$/.test(card.cvv)) return false;
  if(card.identity!==undefined&&!/^\d{5,9}$/.test(card.identity)) return false;
  let sum=0;
  for(let i=n.length-1;i>=0;i--){let v=Number(n[i]); if((n.length-i)%2===0){v*=2;if(v>9)v-=9;} sum+=v;}
  return sum%10===0 && !/^([0-9])\1+$/.test(n);
}
function money(value:unknown):number|null {
  const s=String(value??"");if(!/^\d+\.\d{1,2}$|^\d+$/.test(s))return null;
  const [a,b=""]=s.split(".");const n=Number(a)*100+Number((b+"00").slice(0,2));return Number.isSafeInteger(n)?n:null;
}
const digits=(v:unknown)=>/^\d{1,30}$/.test(String(v??""))&&/[1-9]/.test(String(v))?String(v):undefined;
const confirmation=(v:unknown)=>/^[a-zA-Z0-9_-]{1,40}$/.test(String(v??""))&&String(v)!=="0"?String(v):undefined;
function present(v:unknown) { return v!==undefined&&v!==null&&String(v)!==""&&String(v)!=="0"; }

/** Validate only known fields; never return or persist arbitrary provider text.
 * An accepted response is NOT a verified ledger settlement. */
export function interpretDirectResult(data:unknown, order:DirectOrder, mosad:string):DirectResult {
  if(!data||typeof data!=="object"||Array.isArray(data))return {state:"unknown"};
  const d=data as Record<string,unknown>;
  const tid=digits(d.TransactionId),cid=confirmation(d.Confirmation),kid=digits(d.KevaId);
  if((present(d.Currency)&&String(d.Currency)!=="1")||
    (present(d.Groupe)&&String(d.Groupe)!=="dibura-"+order.id)||
    (present(d.MosadNumber)&&String(d.MosadNumber)!==mosad)||
    (present(d.MosadId)&&String(d.MosadId)!==mosad)||
    (present(d.Mosad)&&String(d.Mosad)!==mosad))return {state:"unknown"};
  // A provider system failure is not an issuer decline. In particular the
  // live owner test returned a generic "system error, try again" without an
  // ErrorCode or authorization. Fail closed until history is reconciled.
  if(d.Status==="Error"&&!present(d.TransactionId)&&!present(d.KevaId)&&!present(d.Confirmation)){
    if(/שגיאת מערכת|נסה שנית|נסה שוב|system error|try again|timeout/i.test(String(d.Message??"")))return {state:"unknown"};
    return {state:"declined"};
  }
  if(d.Status!=="OK"||money(d.Amount)!==order.amountAgorot)return {state:"unknown"};
  if(order.kind==="regular"&&(!tid||!cid||present(d.KevaId)))return {state:"unknown"};
  if(order.kind==="standing"&&(!kid||kid==="0"))return {state:"unknown"};
  return {state:"accepted",amountAgorot:order.amountAgorot,...(tid?{transactionId:tid}:{}),...(cid?{confirmation:cid}:{}),...(kid?{kevaId:kid}:{})};
}

/** Provider payload derived from inspected CRM implementations. Standing order
 * support is provisional until verified against our terminal; no voice/PBX dependency.
 * A finite renewal count is required for the lab; never guess indefinite semantics. */
export async function submitDirectNedarim(config:Config,order:DirectOrder,card:DirectCard,request:typeof fetch=fetch):Promise<DirectResult> {
  if(!validCard(card)||! /^[0-9]{7}$/.test(config.mosad)||
    ! /^[0-9a-f]{32}$/.test(order.id)||!Number.isSafeInteger(order.amountAgorot)||order.amountAgorot<=0||!order.clientName.trim())throw new Error("Invalid direct payment input");
  if(order.kind==="regular"&&(!Number.isInteger(order.installments??1)||(order.installments??1)<1||(order.installments??1)>36))throw new Error("Invalid installments");
  if(order.kind==="standing"&&(!Number.isInteger(order.renewalCount)||order.renewalCount!<1||order.renewalCount!>120||!Number.isInteger(order.renewalDay)||order.renewalDay!<1||order.renewalDay!>28))throw new Error("Unverified standing order terms");
  const payload=new URLSearchParams({
    ...(order.kind==="regular"?{Mosad:config.mosad,Adresse:"",Tashloumim:String(order.installments??1)}:
      {MosadId:config.mosad,Street:"",City:"",mail:"",Day:String(order.renewalDay),Tashloumim:String(order.renewalCount),ChoosedCard:""}),
    ...(config.apiPassword?{ApiPassword:config.apiPassword}:{}),ClientName:order.clientName,Phone:order.phone,ClientId:"",
    CardNumber:card.number.replace(/[ -]/g,""),Tokef:card.expiry.replace("/",""),CVV:card.cvv,
    Amount:(order.amountAgorot/100).toFixed(2),Currency:"1",Groupe:"dibura-"+order.id,
    Avour:"SpeakCall",Token:"",Zeout:card.identity??"",...(config.terminal?.trim()?{MasofId:config.terminal.trim()}:{}),AjaxId:"dibura-direct-"+order.id
  });
  try {
    const response=await request(BASE+(order.kind==="regular"?"DebitCard.aspx":"DebitKeva.aspx"),{
      method:"POST",body:payload,headers:{"Content-Type":"application/x-www-form-urlencoded; charset=UTF-8"},
      redirect:"error",signal:AbortSignal.timeout(15000)
    });
    if(!response.ok)return {state:"unknown"};
    return interpretDirectResult(await response.json(),order,config.mosad);
  } catch { return {state:"unknown"}; }
}
