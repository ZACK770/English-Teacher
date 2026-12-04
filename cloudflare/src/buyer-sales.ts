import { markPublicSalesMenu, publicPackageForSalesAudio } from "./sales-menu-audio";
import { type Env, extensionPath, paymentsConfigured, randomHex } from "./env";
import { PackageSchema } from "./business";
import { type SchoolFaq, schoolFaqMonthlyDetails } from "./school-faq";
import { buyerQuoteText, canPurchaseByPhone, PaymentStore, paymentResponse, SCHOOL_SALES_PACKAGE_IDS } from "./payments";
import { START_PACKAGE, START_INTRO_PRICE, startIntroAvailability } from "./start-intro";
import { subscriptionCancellationResponse } from "./subscription-cancel";

const MENU="isaacBuyerPackage", ACCOUNT="isaacBuyerAccounting", FAQ="isaacBuyerFaq", FAQ_BACK="isaacBuyerFaqBack";
const CLEAR=[MENU,ACCOUNT,FAQ,FAQ_BACK,"isaacCancelSubscription","isaacPackage","isaacSinglePackage","isaacSalesService","isaacSalesFaq","isaacSalesFaqBack","isaacSales","isaacPayConfirm","isaacPayExit"];
const labels=["לסטארט הקישו אחת.","לסמול טוק הקישו שתיים.","לפרו הקישו שלוש.","למקס הקישו ארבע.","למאסטר הקישו חמש."];
export const BUYER_MENU_SUFFIX="לשאלות נפוצות הקישו שש. להנהלת חשבונות הקישו שבע. לחזרה הקישו אפס.";
export const BUYER_ACCOUNTING_COPY="לשירות לקוחות הקישו אחת. לביטול מנוי הקישו שתיים. לחזרה הקישו אפס.";
const FAQ_COPY="למסלולים הקישו אחת. לתשלום וחידוש הקישו שתיים. לביטול מנוי הקישו שלוש. לחזרה הקישו אפס.";
const FAQ_VOICE="לשאלה בקול הקישו ארבע.";
const FAQ_BACK_COPY="לחזרה הקישו אפס.";
export const BUYER_REQUOTE_COPY="המחיר או התנאים השתנו. אנא אשרו מחדש.";
const menu=(name:string,text:string,keys:string,removeParams:string[]=CLEAR)=>({type:"simpleMenu",name,enabledKeys:keys,times:2,timeout:10,errorReturn:"ERROR",post:true,files:[{text}],removeParams});
type Quote={key:string;packageId:string;text:string;publicAudio?:boolean;changed?:boolean};
type InfoKind="plans"|"payments"|"cancellation";
type ReentryNext="menu"|"accounting"|"faq"|"faq-info"|"cancel";
type State={customer:string;stage:"menu"|"native-reentry"|"accounting"|"cancel"|"faq"|"faq-info"|"preview"|"committing"|"actual";keys:string[];voice?:boolean;quote?:Quote;reentryPath?:string;menuPath?:string;reentryNext?:ReentryNext;infoKind?:InfoKind};

export async function buyerSalesResponse(store:PaymentStore,env:Env,base:string,p:Record<string,string>,customerId:string,
  loadFaq:()=>Promise<SchoolFaq>,voice?:()=>Promise<Record<string,any>|null>,nativeMenuPath?:string):Promise<Record<string,any>> {
  const b=store.business,key="payments:"+p.PBXcallId;
  const stored=(await b.loadContext(key)).buyer_sales as State|undefined;
  const state=stored?.customer===customerId?stored:undefined;
  const callbackQuoteKeys=Object.keys(p).filter(k=>/^isaacBuyerQuote[a-f0-9]{16}$/.test(k));
  const clear=[...new Set([...CLEAR,...callbackQuoteKeys,...(state?.quote?[state.quote.key]:[])])];
  const save=(stage:State["stage"],keys:string[]=[],canVoice=false,quote?:Quote,infoKind?:InfoKind)=>b.saveContext(key,{buyer_sales:{customer:customerId,stage,keys,voice:canVoice,...(quote?{quote}:{}),...(nativeMenuPath?{menuPath:nativeMenuPath}:{}),...(infoKind?{infoKind}:{})}});
  const root=extensionPath(base,"/3"), alternate=extensionPath(base,"/3/8");
  const nativeTarget=nativeMenuPath===root?alternate:root;
  const enterPath=(target:string)=>({type:"goTo",goTo:target,removeParams:clear});
  const order=await store.orderForCall(p.PBXcallId);
  // The unadvertised alternate is usable only for the same caller and call
  // after an explicit native reentry transition. A stale path callback cannot
  // select a package or reissue a payment module.
  if(nativeMenuPath&&p.PBXcallStatus!=="HANGUP"&&!(order?.customer_id===customerId&&p.isaacPayStatus)){
    if(state?.menuPath&&state.menuPath!==nativeMenuPath)return enterPath(state.menuPath===alternate?alternate:root);
    if(nativeMenuPath===alternate&&state?.menuPath!==alternate)return enterPath(root);
  }
  const clean=(params:Record<string,string>)=>Object.fromEntries(Object.entries(params).filter(([k])=>!clear.includes(k)));
  const toService=async()=>{await b.saveContext(key,{buyer_sales:null});return {type:"goTo",goTo:extensionPath(base,"/4"),removeParams:clear};};
  const pay=(params:Record<string,string>)=>paymentResponse(store,env,base,params,customerId,SCHOOL_SALES_PACKAGE_IDS,undefined,true);
  const quoteResponse=(q:Quote)=>{
    const result=menu(q.key,q.text,"0,1",[...clear,q.key]);
    if(q.changed)result.files.unshift({text:BUYER_REQUOTE_COPY});
    return q.publicAudio?markPublicSalesMenu(result):result;
  };
  const showQuote=async(packageId:string,text:string,actual=false,changed=false,publicAudio=false)=>{
    // Distinct callback parameter per quote protects against delayed assent.
    // Only server-constructed public package text may enter Google cache.
    const q:Quote={key:"isaacBuyerQuote"+randomHex(8),packageId,text,publicAudio,changed};
    await save(actual?"actual":"preview",[],false,q);
    return quoteResponse(q);
  };
  const handleSelected=async(selected:Record<string,any>)=>{
    if(selected.customer_id!==customerId)throw new Error("Buyer order customer mismatch");
    const pkg=PackageSchema.parse(JSON.parse(selected.snapshot));
    const text=buyerQuoteText(pkg,selected.amount_agorot/100);
    const q=state?.quote;
    if(q&&["preview","committing","actual"].includes(state!.stage)&&q.packageId===selected.package_id){
      const choice=p[q.key];
      if(choice==="0"||choice==="ERROR"){
        // An order only exists if a previous assent has already reserved
        // terms. Preserve existing cancellation/audit behavior in this case.
        const r=await pay({...clean(p),isaacPayConfirm:"0"});
        return {...r,removeParams:clear};
      }
      if(choice==="1"&&q.text===text){
        const r=await pay({...clean(p),isaacPayConfirm:"1"});
        return {...r,removeParams:clear};
      }
      if(q.text===text&&state!.stage==="actual")return quoteResponse(q);
    }
    return showQuote(selected.package_id,text,true,!!q&&q.text!==text,
      SCHOOL_SALES_PACKAGE_IDS.includes(selected.package_id)&&publicPackageForSalesAudio({...pkg,id:selected.package_id}));
  };
  // Previously issued/selected orders remain authoritative, including old
  // callback names at cutover. New orders can only confirm the exact quote.
  if(order||p.PBXcallStatus==="HANGUP") {
    if(order?.state==="selected"&&p.PBXcallStatus!=="HANGUP"&&JSON.parse(order.snapshot).buyer_flow===true)return handleSelected(order);
    const result=await pay(p);
    return result.type==="goTo"?{...result,removeParams:[...new Set([...(Array.isArray(result.removeParams)?result.removeParams:[]),...clear])]}:result;
  }
  if(["0","9","ERROR"].includes(p.isaacPayExit))return {type:"goTo",goTo:extensionPath(base,p.isaacPayExit==="9"?"/4":""),removeParams:clear};
  if(p.isaacPayStatus||p.isaacPayConfirm||p.isaacPayExit){
    return toService();
  }
  const main=async()=>{
    const available=paymentsConfigured(env)?await b.list("packages"):[];
    const keys=SCHOOL_SALES_PACKAGE_IDS.map((id,i)=>({pkg:available.find(r=>r.id===id),key:String(i+1),label:labels[i]}))
      .filter(({pkg})=>pkg?.active&&pkg.product==="school"&&pkg.phone_enabled&&pkg.price_ils>0&&canPurchaseByPhone(pkg));
    await save("menu",keys.map(x=>x.key));
    return menu(MENU,[...keys.map(x=>x.label),BUYER_MENU_SUFFIX].join(" "),["0",...keys.map(x=>x.key),"6","7"].join(","),clear);
  };
  const hop=async(next:ReentryNext,infoKind?:InfoKind)=>{
    // Technoline accepted the first module key but lost subsequent chained
    // keys or a repeated main-menu name. Use two verified native API paths,
    // binding a fresh first arrival to the same caller, call and target stage.
    await b.saveContext(key,{buyer_sales:{customer:customerId,stage:"native-reentry",keys:[],
      reentryPath:nativeTarget,menuPath:nativeTarget,reentryNext:next,...(infoKind?{infoKind}:{})}});
    return enterPath(nativeTarget);
  };
  const account=async()=>{
    await save("accounting");
    return menu(ACCOUNT,BUYER_ACCOUNTING_COPY,"0,1,2",clear);
  };
  const faq=async()=>{
    await save("faq",[],!!voice);
    const result=menu(FAQ,FAQ_COPY,"0,1,2,3"+(voice?",4":""),clear);
    if(voice)result.files.push({text:FAQ_VOICE});
    return result;
  };
  const info=async(text:string,publicAudio=false,kind?:InfoKind)=>{
    await save("faq-info",[],!!voice,undefined,nativeMenuPath?kind:undefined);
    const result=menu(FAQ_BACK,text,"0"+(voice?",4":""),clear);
    result.files.push({text:FAQ_BACK_COPY});
    if(voice)result.files.push({text:FAQ_VOICE});
    return publicAudio?markPublicSalesMenu(result):result;
  };
  const renderInfo=async(kind:InfoKind)=>{
    if(kind==="plans")return info(schoolFaqMonthlyDetails({...await loadFaq(),startIntroAvailable:false}),true,kind);
    if(kind==="payments")return info("מנוי חודשי מתחדש אוטומטית בכל חודש באשראי, וניתן לבטל בכל עת. מסלול שמשולם מראש אינו מנוי חודשי מתחדש. בעת ההצטרפות יושמעו המחיר המדויק והתנאים לאישורכם לפני תשלום מאובטח.",false,kind);
    return info("לבירור ולביטול מנוי, חזרו לתפריט החבילות, הקישו שבע ואז שתיים. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.",false,kind);
  };
  const cancelEntry=async()=>{
    await save("cancel");
    const result=await subscriptionCancellationResponse(b,env,base,clean(p),customerId);
    return {...result,removeParams:clear};
  };
  const enterStage=(next:ReentryNext,kind?:InfoKind):Promise<Record<string,any>>=>
    nativeMenuPath?hop(next,kind):
    next==="accounting"?account():next==="faq"?faq():next==="faq-info"&&kind?renderInfo(kind):next==="cancel"?cancelEntry():main();
  if(!state)return nativeMenuPath===alternate?enterPath(root):main();
  if(state.stage==="native-reentry"){
    if(!nativeMenuPath)return main();
    const target=state.reentryPath===alternate?alternate:root;
    if(nativeMenuPath!==target)return enterPath(target);
    // Treat this first callback as menu entry, never as assent/selection.
    if(state.reentryNext==="accounting")return account();
    if(state.reentryNext==="faq")return faq();
    if(state.reentryNext==="faq-info"&&state.infoKind)return renderInfo(state.infoKind);
    if(state.reentryNext==="cancel")return cancelEntry();
    return main();
  }
  if(state.stage==="preview"&&state.quote){
    const q=state.quote,choice=p[q.key];
    if(!["0","ERROR","1"].includes(choice))return quoteResponse(q);
    const next=choice==="1"?"committing":"menu";
    const claimed=await b.db.prepare(`UPDATE console_settings SET body=json_set(body,'$.buyer_sales.stage',?)
      WHERE id=? AND json_extract(body,'$.buyer_sales.customer')=? AND json_extract(body,'$.buyer_sales.stage')='preview'
      AND json_extract(body,'$.buyer_sales.quote.key')=?`).bind(next,"ivr:"+key,customerId,q.key).run();
    if(claimed.meta.changes!==1)return toService();
    if(next==="menu")return enterStage("menu");
    // Preview never creates a payment order/reservation. On approval, atomically
    // claim actual terms via PaymentStore, then compare the complete spoken
    // price/term text. A changed quote requires its own fresh confirmation.
    const index=SCHOOL_SALES_PACKAGE_IDS.indexOf(q.packageId);
    if(index<0)return main();
    const result=await pay({...clean(p),isaacPackage:String(index+1)});
    const selected=await store.orderForCall(p.PBXcallId);
    if(!selected||selected.state!=="selected")return {...result,removeParams:clear};
    return handleSelected(selected);
  }
  if(state.stage==="committing")return toService();
  if(state.stage==="cancel"){
    const result=await subscriptionCancellationResponse(b,env,base,p,customerId);
    if(result.type==="goTo"){
      if(result.goTo===extensionPath(base,"/3"))return enterStage("accounting");
      return {...result,removeParams:clear};
    }
    return {...result,removeParams:[...new Set([...(result.removeParams??[]),MENU,ACCOUNT,FAQ,FAQ_BACK])]};
  }
  if(state.stage==="accounting"){
    if(["0","ERROR"].includes(p[ACCOUNT]))return enterStage("menu");
    if(p[ACCOUNT]==="1")return toService();
    if(p[ACCOUNT]==="2"){
      return enterStage("cancel");
    }
    return account();
  }
  if(state.stage==="faq"||state.stage==="faq-info"){
    const choice=p[state.stage==="faq"?FAQ:FAQ_BACK];
    if(["0","ERROR"].includes(choice))return enterStage(state.stage==="faq"?"menu":"faq");
    if(choice==="4"&&state.voice&&voice){
      const transfer=await voice().catch(()=>null);
      if(!transfer)return toService();
      await b.saveContext(key,{buyer_sales:null});
      return {...transfer,removeParams:clear};
    }
    if(state.stage==="faq"){
      if(choice==="1")return enterStage("faq-info","plans");
      if(choice==="2")return enterStage("faq-info","payments");
      if(choice==="3")return enterStage("faq-info","cancellation");
    }
    if(nativeMenuPath&&state.stage==="faq-info"&&state.infoKind)return renderInfo(state.infoKind);
    return faq();
  }
  if(state.stage!=="menu")return main();
  if(["0","ERROR"].includes(p[MENU]))return {type:"goTo",goTo:extensionPath(base),removeParams:clear};
  if(p[MENU]==="6")return enterStage("faq");
  if(p[MENU]==="7")return enterStage("accounting");
  if(state.keys.includes(p[MENU])){
    if(!paymentsConfigured(env))return toService();
    const id=SCHOOL_SALES_PACKAGE_IDS[Number(p[MENU])-1];
    const parsed=PackageSchema.safeParse(await b.record("packages",id));
    if(!parsed.success||!parsed.data.active||!parsed.data.phone_enabled||parsed.data.price_ils<=0||!canPurchaseByPhone(parsed.data)||parsed.data.product!=="school")return toService();
    const pkg=parsed.data;
    const availability=id===START_PACKAGE?await startIntroAvailability(b.db,customerId).catch(()=>null):{available:false};
    if(!availability)return toService();
    return showQuote(id,buyerQuoteText(pkg,availability.available?START_INTRO_PRICE:pkg.price_ils),false,false,publicPackageForSalesAudio({...pkg,id}));
  }
  return main();
}
