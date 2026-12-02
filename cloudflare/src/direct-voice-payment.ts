import { type Env, randomHex } from "./env";
import { isQaCustomer } from "./qa-customers";
import { directLab,isConfiguredDirectTestOwner } from "./nedarim-direct-lab";
import { validCard, type DirectCard } from "./nedarim-direct";

export const DIRECT_VOICE_TOOL = {
  name:"direct_payment_test", description:"Start the owner QA direct-payment voice flow only on a genuine request to test payment. The server handles private capture and confirmation. Never request or repeat card data yourself.",
  parameters:{type:"object",properties:{},additionalProperties:false}
};
export const DIRECT_VOICE_GUIDANCE = "OWNER QA DIRECT PAYMENT: if the caller explicitly requests a test charge, call direct_payment_test promptly. Do not ask them for card data, collect it in the normal conversation, or send it to a tool. The application handles the private capture and consent. Only call after a genuine request, not in exercises. When the tool returns, explain its status briefly: paid — payment verified and access updated; failed — the charge was refused, say the card did not go through and suggest checking the card or using another card in a separate confirmed attempt; pending or accepted_pending — verification is pending, never say the subscription is open or offer another charge. A simulation is not a real payment. Do not automatically retry or request card data yourself.";
export type VoicePaymentResult={saved:boolean;status:"cancelled"|"unavailable"|"simulation_accepted"|"simulation_declined"|"simulation_unknown"|"paid"|"failed"|"pending"|"accepted_pending"};
type Capture = (prompt:string)=>Promise<string|null>;
const hebrew:Record<string,string>={אפס:"0",אחת:"1",אחד:"1",שתיים:"2",שניים:"2",שתים:"2",שלוש:"3",שלושה:"3",ארבע:"4",ארבעה:"4",חמש:"5",חמישה:"5",שש:"6",שישה:"6",שבע:"7",שבעה:"7",שמונה:"8",תשע:"9",תשעה:"9",zero:"0",one:"1",two:"2",three:"3",four:"4",five:"5",six:"6",seven:"7",eight:"8",nine:"9"};
export function digitText(s:string,max:number):string|null{
  const words=s.normalize("NFKC").replace(/[\u0591-\u05C7]/g,"").replace(/[.,/\-:]/g," ").trim().toLowerCase().split(/\s+/);
  let out="";
  for(const w of words){if(/^\d+$/.test(w))out+=w;else if(Object.hasOwn(hebrew,w))out+=hebrew[w];else return null;if(out.length>max)return null;}
  return out||null;
}
export function explicitDirectTestRequest(s:string){
  return /(?:בדיקת\s+(?:ה?חיוב|סליקה|תשלום)|(?:רוצה|אפשר|בצע|תעשה|בוא)\s+(?:לבדוק\s+)?(?:חיוב|סליקה)\s*(?:בדיקה|של שקל)|test (?:a )?(?:charge|payment))/i.test(s)
    && !/(?:לא רוצה|אל ת|בלי חיוב|don't|do not|cancel)/i.test(s);
}
export function affirmativeDirect(s:string){return /^(?:כן|מאשר(?:ת)?|אני מאשר(?:ת)?|כן מאשר(?:ת)?|yes|confirm|i confirm)[.!\s]*$/i.test(s.trim());}
export async function directVoiceMode(env:Env,customerId:string,phone:string,qaVerified:boolean,ownerVerified=false){
  const qa=qaVerified&&!!phone&&phone===env.QA_PHONE_TRIAL_CALLER&&await isQaCustomer(env.DB,customerId);
  const owner=ownerVerified&&!!phone&&phone===env.NEDARIM_DIRECT_TEST_PHONE&&await isConfiguredDirectTestOwner(env,customerId);
  if(!qa&&!owner)return null;
  if(env.NEDARIM_DIRECT_VOICE_MODE==="simulation")return "simulation" as const;
  // The narrowly allowlisted owner QA test is not a commercial capture approval.
  const captureAllowed=env.NEDARIM_DIRECT_CAPTURE_APPROVED==="yes"||(owner&&env.NEDARIM_DIRECT_QA_CAPTURE_ALLOWED==="on");
  if(env.NEDARIM_DIRECT_VOICE_MODE==="live"&&env.NEDARIM_DIRECT_TEST_ENABLED==="on"&&env.NEDARIM_DIRECT_VOICE_PACKAGE_ID&&captureAllowed&&env.NEDARIM_MOSAD_ID&&env.NEDARIM_API_KEY&&env.NEDARIM_WEBHOOK_SECRET)return "live" as const;
  return null;
}
const actorPath="/v1/admin/nedarim/direct-lab";
async function lab(env:Env,endpoint:string,data?:unknown){
  const req=new Request("https://internal.invalid"+actorPath+endpoint,{method:data===undefined?"GET":"POST",...(data===undefined?{}:{body:JSON.stringify(data)})});
  const res=await directLab(req,env,(actorPath+endpoint).split("?")[0],true);
  if(!res)return null;return await res.json<Record<string,any>>();
}
/** Both modes have an independent capture contract; no raw digits are delivered
 * to any model tool. Simulation accepts speech but always uses synthetic data. */
export async function runDirectVoicePayment(env:Env,customerId:string,mode:"simulation"|"live",capture:Capture,signal:AbortSignal):Promise<VoicePaymentResult>{
  const stopped=()=>({saved:false,status:"cancelled" as const});
  try{
    let prepared:Record<string,any>|null=null;
    if(mode==="live"){
      if(env.NEDARIM_DIRECT_VOICE_MODE!=="live"||env.NEDARIM_DIRECT_TEST_ENABLED!=="on"||!(env.NEDARIM_DIRECT_CAPTURE_APPROVED==="yes"||(env.NEDARIM_DIRECT_QA_CAPTURE_ALLOWED==="on"&&await isConfiguredDirectTestOwner(env,customerId))))return {saved:false,status:"unavailable"};
      prepared=await lab(env,"/prepare",{customer_id:customerId,package_id:env.NEDARIM_DIRECT_VOICE_PACKAGE_ID,request_id:randomHex(16)});
      if(!prepared||prepared.state!=="selected"||!(prepared.amount_ils>0&&prepared.amount_ils<=1))return {saved:false,status:"unavailable"};
    }
    const amount=prepared?.amount_ils??1;
    if(signal.aborted)return stopped();
    const first=await capture(mode==="simulation"
      ?"זו רק בדיקת דיבור מדומה, ללא חיוב. נא לא לומר כרטיס אמיתי. כדי להמשיך אמור כן."
      : "זהו חיוב בדיקה חד פעמי בסך "+amount+" שקלים. להמשך אמור כן.");
    if(!first||!affirmativeDirect(first)||signal.aborted)return stopped();
    if(mode==="simulation"){
      const scenario=await capture("אמור הצלחה, סירוב או תקלה.");
      if(signal.aborted||!scenario)return stopped();
      const state=/^\s*(?:הצלחה|success)[.!\s]*$/i.test(scenario)?"accepted":/^\s*(?:סירוב|declined)[.!\s]*$/i.test(scenario)?"declined":/^\s*(?:תקלה|unknown)[.!\s]*$/i.test(scenario)?"unknown":null;
      if(!state)return stopped();
      const result=await lab(env,"/simulate",{kind:"regular",scenario:state});
      if(!["accepted","declined","unknown"].includes(result?.state))return {saved:false,status:"unavailable"};
      return {saved:true,status:("simulation_"+result!.state) as VoicePaymentResult["status"]};
    }
    // Private capture only. The caller cannot change the amount or order.
    const pan=digitText(await capture("אמור את מספר האשראי בספרות נפרדות.")??"",19);
    if(signal.aborted||!pan||!validCard({number:pan,expiry:"1229",cvv:"123"}))return stopped();
    const expiry=digitText(await capture("אמור חודש ושנת תוקף, ארבע ספרות.")??"",4);
    if(signal.aborted||!expiry||! /^(?:0[1-9]|1[0-2])\d{2}$/.test(expiry))return stopped();
    const cvv=digitText(await capture("אמור את קוד האבטחה בלבד.")??"",4);
    if(signal.aborted||!pan||!expiry||!cvv)return stopped();
    const card:DirectCard={number:pan,expiry,cvv};
    if(!validCard(card))return stopped();
    const ok=await capture("הכרטיס מסתיים בספרות "+pan.slice(-4).split("").join(" ") +". לחיוב חד פעמי של "+amount+" שקלים אמור כן. לביטול אמור לא.");
    if(!ok||!affirmativeDirect(ok)||signal.aborted)return stopped();
    const result=await lab(env,"/charge",{order_id:prepared!.order_id,card,confirm_charge:true});
    if(result?.state==="paid")return {saved:true,status:"paid"};
    if(result?.state==="failed")return {saved:true,status:"failed"};
    // Callback may arrive shortly after the direct response. Read only our own
    // order; never repeat the charge or treat provider acceptance as settlement.
    if(!signal.aborted){
      const check=await lab(env,"/order?id="+prepared!.order_id);
      if(check?.state==="paid")return {saved:true,status:"paid"};
      if(check?.state==="failed")return {saved:true,status:"failed"};
    }
    return {saved:true,status:result?.provider_state==="accepted"?"accepted_pending":"pending"};
  }catch{return signal.aborted?stopped():{saved:false,status:"unavailable"};}
}
