import { type Env, extensionPath } from "./env";
import { type SchoolFaq, schoolFaqMonthlyDetails } from "./school-faq";
import { canPurchaseByPhone, PaymentStore, paymentResponse, SCHOOL_SALES_PACKAGE_IDS } from "./payments";
import { subscriptionCancellationResponse } from "./subscription-cancel";

const MENU="isaacBuyerPackage", ACCOUNT="isaacBuyerAccounting", FAQ="isaacBuyerFaq", FAQ_BACK="isaacBuyerFaqBack";
const CLEAR=[MENU,ACCOUNT,FAQ,FAQ_BACK,"isaacCancelSubscription","isaacPackage","isaacSinglePackage","isaacSalesService","isaacSalesFaq","isaacSalesFaqBack","isaacSales","isaacPayConfirm","isaacPayExit"];
const labels=["לסטארט הקישו אחת.","לסמול טוק הקישו שתיים.","לפרו הקישו שלוש.","למקס הקישו ארבע.","למאסטר הקישו חמש."];
export const BUYER_MENU_SUFFIX="לשאלות נפוצות הקישו שש. להנהלת חשבונות הקישו שבע. לחזרה הקישו אפס.";
export const BUYER_ACCOUNTING_COPY="לשירות לקוחות הקישו אחת. לביטול מנוי הקישו שתיים. לחזרה הקישו אפס.";
const FAQ_COPY="למסלולים הקישו אחת. לתשלום וחידוש הקישו שתיים. לביטול מנוי הקישו שלוש. לחזרה הקישו אפס.";
const FAQ_VOICE="לשאלה בקול הקישו ארבע.";
const FAQ_BACK_COPY="לחזרה הקישו אפס.";
const menu=(name:string,text:string,keys:string,removeParams:string[]=CLEAR)=>({type:"simpleMenu",name,enabledKeys:keys,times:2,timeout:10,errorReturn:"ERROR",post:true,files:[{text}],removeParams});
type State={customer:string;stage:"menu"|"accounting"|"cancel"|"faq"|"faq-info";keys:string[];voice?:boolean};

export async function buyerSalesResponse(store:PaymentStore,env:Env,base:string,p:Record<string,string>,customerId:string,
  loadFaq:()=>Promise<SchoolFaq>,voice?:()=>Promise<Record<string,any>|null>):Promise<Record<string,any>> {
  const b=store.business,key="payments:"+p.PBXcallId;
  const stored=(await b.loadContext(key)).buyer_sales as State|undefined;
  const state=stored?.customer===customerId?stored:undefined;
  const save=(stage:State["stage"],keys:string[]=[],canVoice=false)=>b.saveContext(key,{buyer_sales:{customer:customerId,stage,keys,voice:canVoice}});
  const clean=(params:Record<string,string>)=>Object.fromEntries(Object.entries(params).filter(([k])=>!CLEAR.includes(k)));
  const pay=(params:Record<string,string>)=>paymentResponse(store,env,base,params,customerId,SCHOOL_SALES_PACKAGE_IDS,undefined,true);
  // Previously issued/selected orders remain authoritative, including old
  // callback names at cutover. Never turn a pending result into a new order.
  const order=await store.orderForCall(p.PBXcallId);
  if(order||p.PBXcallStatus==="HANGUP") {
    const result=await pay(p);
    return result.type==="goTo"?{...result,removeParams:[...new Set([...(result.removeParams??[]),...CLEAR])]}:result;
  }
  if(["0","9","ERROR"].includes(p.isaacPayExit))return {type:"goTo",goTo:extensionPath(base,p.isaacPayExit==="9"?"/4":""),removeParams:CLEAR};
  if(p.isaacPayStatus||p.isaacPayConfirm||p.isaacPayExit){
    // A settlement/consent callback without an order cannot authorize a new selection.
    return menu("isaacPayExit","בקשת הרכישה אינה זמינה. לחזרה הקישו אפס. לשירות הקישו תשע.","0,9");
  }
  const main=async()=>{
    const available=await b.list("packages");
    const keys=SCHOOL_SALES_PACKAGE_IDS.map((id,i)=>({pkg:available.find(r=>r.id===id),key:String(i+1),label:labels[i]}))
      .filter(({pkg})=>pkg?.active&&pkg.product==="school"&&pkg.phone_enabled&&pkg.price_ils>0&&canPurchaseByPhone(pkg));
    await save("menu",keys.map(x=>x.key));
    return menu(MENU,[...keys.map(x=>x.label),BUYER_MENU_SUFFIX].join(" "),["0",...keys.map(x=>x.key),"6","7"].join(","));
  };
  const account=async()=>{
    await save("accounting");
    return menu(ACCOUNT,BUYER_ACCOUNTING_COPY,"0,1,2");
  };
  const faq=async()=>{
    await save("faq",[],!!voice);
    return menu(FAQ,FAQ_COPY+(voice?" "+FAQ_VOICE:""),"0,1,2,3"+(voice?",4":""));
  };
  const info=async(text:string)=>{
    await save("faq-info",[],!!voice);
    return menu(FAQ_BACK,text+" "+FAQ_BACK_COPY+(voice?" "+FAQ_VOICE:""),"0"+(voice?",4":""));
  };
  if(!state) return main();
  if(state.stage==="cancel"){
    const result=await subscriptionCancellationResponse(b,env,base,p,customerId);
    if(result.type==="goTo"){
      // Return to the same accounting menu, not an unrelated sales route.
      if(result.goTo===extensionPath(base,"/3"))return account();
      return {...result,removeParams:CLEAR};
    }
    return {...result,removeParams:[...new Set([...(result.removeParams??[]),MENU,ACCOUNT,FAQ,FAQ_BACK])]};
  }
  if(state.stage==="accounting"){
    if(["0","ERROR"].includes(p[ACCOUNT]))return main();
    if(p[ACCOUNT]==="1")return {type:"goTo",goTo:extensionPath(base,"/4"),removeParams:CLEAR};
    if(p[ACCOUNT]==="2"){
      await save("cancel");
      const result=await subscriptionCancellationResponse(b,env,base,clean(p),customerId);
      return {...result,removeParams:CLEAR};
    }
    return account();
  }
  if(state.stage==="faq"||state.stage==="faq-info"){
    const key=p[state.stage==="faq"?FAQ:FAQ_BACK];
    if(["0","ERROR"].includes(key))return state.stage==="faq"?main():faq();
    if(key==="4"&&state.voice&&voice){
      const transfer=await voice();
      return transfer?{...transfer,removeParams:CLEAR}:info("שיחת המידע הקולית אינה זמינה כרגע.");
    }
    if(state.stage==="faq"){
      if(key==="1")return info(schoolFaqMonthlyDetails({...await loadFaq(),startIntroAvailable:false}));
      if(key==="2")return info("מנוי חודשי מתחדש אוטומטית בכל חודש באשראי, וניתן לבטל בכל עת. מסלול שמשולם מראש אינו מנוי חודשי מתחדש. בעת ההצטרפות יושמעו המחיר המדויק והתנאים לאישורכם לפני תשלום מאובטח.");
      if(key==="3")return info("לבירור ולביטול מנוי, חזרו לתפריט החבילות, הקישו שבע ואז שתיים. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.");
    }
    return faq();
  }
  if(["0","ERROR"].includes(p[MENU]))return {type:"goTo",goTo:extensionPath(base),removeParams:CLEAR};
  if(p[MENU]==="6")return faq();
  if(p[MENU]==="7")return account();
  if(state.keys.includes(p[MENU])){
    // Map the single stable, previously offered key, ignoring stale consent
    // fields. A selection callback cannot also approve the quoted price.
    const result=await pay({...clean(p),isaacPackage:p[MENU]});
    return {...result,removeParams:CLEAR};
  }
  return main();
}
