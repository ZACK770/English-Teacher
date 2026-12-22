import {visiblePhone} from "./phone";
import {servicePolicyReply} from "./service-policy-faq";
import {schoolPlanComparison,schoolFaqReply,schoolFaqMonthlyDetails, type SchoolFaq} from "./school-faq";

type Kind="complaint"|"service"|"cancel_request";
export type ServiceIntake = (input:{kind:Kind;details?:string;callback?:boolean;callbackPhone?:string})=>Promise<{id:string;state:"open"|"closed";callbackQueued:boolean}>;
export type ServiceTurn = {text:string;returnTo?:"sales"|"service"};
export const SERVICE_VOICE_GREETING="שלום, אני נציג השירות הווירטואלי של ספיקול. איך אפשר לעזור?";
export const SALES_VOICE_GREETING="שלום, כאן נציג המידע של ספיקול. אפשר לשאול אותי בקול על המנויים, המחיר, דקות השיחה והתשלום. אם רוצים לחזור לתפריט החבילות, פשוט אומרים חזרה לתפריט.";
const norm=(s:string)=>s.normalize("NFKC").replace(/[\u0591-\u05c7]/g,"").replace(/[^\p{L}\p{N}\s]/gu," ").replace(/\s+/g," ").trim().toLowerCase();
const PLAN_NAMES=[[/סטארט|סטרט|\bstart\b/,"סטארט"],[/סמול טוק|סמולטוק|\bsmall talk\b/,"סמול טוק"],[/\bpro\b|(?:^| )פרו(?: |$)/,"פרו"],[/מאסטר|מסטר|\bmaster\b/,"מאסטר"],[/(?:^| )מקס(?: |$)|\bmax\b/,"מקס"]] as const;
const affirmative=/^(?:כן|כן בבקשה|נכון|מאשר|מאשרת|בסדר|בהחלט|yes|correct)$/;
const negative=/^(?:לא|לא תודה|אין צורך|לא רוצה|בלי סיבה|no|no thanks)$/;
const callback=/(?:תחזרו אלי|תחזרו אליי|שיחזרו אלי|שיחזרו אליי|שיתקשרו אלי|שיתקשרו אליי|תתקשרו אלי|תתקשרו אליי|רוצה שיחזרו|רוצה שיחה חוזרת|מבקש(?:ת)? שיחה חוזרת|(?:please |i want you to )?call me back|i want (?:a |the )?callback)/;
const nonAction=/(?:^| )(?:לא|אינני|בלי|אם|איך|האם|אפשר|מה יקרה|מתי|למה|האם אפשר|איך אפשר)(?: |$)|\b(?:don t|dont|do not|not|if|can i|could i|how|what|whether|is it possible)\b/;
const thirdParty=/(?:מנוי|מינוי) (?:של (?:אבא|אמא|חבר|אח|אשתי|בעלי|בן|בת|מישהו)|שלו|שלה|שלהם)|\b(?:his|her|their|someone else s|my father s|my mother s) subscription\b/;
const explicitServiceRequest=/^(?:שלום )?(?:אני )?(?:רוצה|מבקש(?:ת)?|מעוניי?נ(?:ת)?) (?:להשאיר|לפתוח|לשלוח) (?:פניי?ה|בקשת שירות)(?: |$)/;
const noCallback=/אין צורך (?:לחזור|להתקשר|בשיחה חוזרת)|בלי (?:לחזור|להתקשר) אלי|אל תחזרו|אל תתקשרו|לא לחזור|לא צריך שיחה חוזרת|לא רוצה שיחזרו|לא רוצה שיחה חוזרת|\b(?:don t|dont|do not) (?:want (?:a )?callback|call me back)\b/;
const unknown="אין לי תשובה מאומתת לשאלה הזאת. אפשר לשאול על מחיר, דקות, חידוש ותשלום, או לומר שאני רוצה להשאיר בקשת שירות.";

export class ServiceVoiceConversation {
  private plan="";
  private intakeKind?:Kind;
  private awaiting:"reason"|"callback"|"alternate_phone"|null=null;
  private pendingPhone="";
  private callbackConfirmed=false;
  private cancellationWithdrawn=false;
  constructor(private load:()=>Promise<SchoolFaq>,private save:ServiceIntake,private callbackPhone:string,private source:"sales"|"service",private semantic?:(raw:string,faq:SchoolFaq,planName?:string)=>Promise<string|undefined>,private withdrawCallback?:()=>Promise<boolean>, private withdrawCancellation?:()=>Promise<boolean>){}

  private async open(kind:Kind,details?:string):Promise<ServiceTurn>{
    const r=await this.save({kind,...(details?{details}:{})});
    this.intakeKind=kind;
    if(r.state==="closed"){
      this.awaiting=null;
      return{text:"הבקשה הזאת כבר נסגרה לטיפול. אם יש צורך חדש אפשר לפנות לשירות הלקוחות."};
    }
    this.awaiting="reason";
    return {text:kind==="cancel_request"?"בקשת הביטול נקלטה לטיפול. המנוי עדיין לא בוטל. אם תרצו, אפשר לספר לי את הסיבה, או לומר לא."
      :kind==="complaint"?"התלונה נקלטה לטיפול. אפשר לספר לי בקצרה מה קרה, או לומר שאין צורך."
      :"בקשת השירות נקלטה לטיפול. אפשר לפרט מה נדרש, או לומר שאין צורך."};
  }
  async respond(raw:string):Promise<ServiceTurn>{
    const text=norm(raw);
    if(!text)return{text:"לא הצלחתי להבין. אפשר לחזור על השאלה?"};
    if(/^(?:חזרה(?: לתפריט(?: החבילות| השירות)?)?|לתפריט(?: החבילות| השירות)?|סיימתי|זה הכל|תודה רבה שלום|return to menu|goodbye)$/.test(text)) return {text:"תודה, חוזרים לתפריט.",returnTo:/חבילות/.test(text)?"sales":this.source};
    const cancel=/(?:רוצה|מבקש(?:ת)?|מעוניי?נ(?:ת|ים)?) לבטל (?:את )?(?:המנוי|מנוי|המינוי)|(?:תבטלו|בטלו) (?:לי )?(?:את )?המנוי|\bcancel my subscription\b/.test(text)&&!nonAction.test(text)&&!thirdParty.test(text);
    const complaint=/(?:יש לי תלונה|רוצה להתלונן|מבקש(?:ת)? להתלונן|לא מרוצה|בעיה בשירות|יש תקלה|יש לי בעיה|השירות לא עובד|הקו לא עובד|אין לי גישה)/.test(text);
    const firstClause=raw.trim().split(/[.!;]/,1)[0];
    const request=explicitServiceRequest.test(text) && !firstClause.includes("?") &&
      !nonAction.test(norm(firstClause).replace(noCallback,"")) && !thirdParty.test(text);
    const service=request || !firstClause.includes("?") && !nonAction.test(text) && /(?:רוצה (?:להשאיר )?בקשת שירות|צריך(?:ה)? (?:עזרה|נציג)|בקשת שירות|נציג אנושי)/.test(text);
    if (cancel && this.cancellationWithdrawn) return {text:"כבר משכתם את בקשת הביטול מהשיחה הזאת. לבקשה חדשה יש לפנות שוב לשירות הלקוחות."};
    if(cancel&&this.intakeKind!=="cancel_request")return this.open("cancel_request");
    const retract = /^(?:אני )?(?:כבר )?(?:לא רוצה לבטל(?: את המנוי)?|לא מבקש(?:ת)? לבטל(?: את המנוי)?|חזרתי בי מבקשת הביטול|אל תבטלו(?: לי)?(?: את המנוי)?|i don t want to cancel(?: my subscription)?)$/.test(text);
    if (this.intakeKind === "cancel_request" && retract) {
      const withdrawn = await this.withdrawCancellation?.().catch(() => false);
      this.awaiting = null;
      if (!withdrawn) return {text:"לא הצלחתי לאמת שבקשת הביטול נמשכה. נציג צריך לבדוק את מצב הבקשה והמנוי."};
      this.cancellationWithdrawn = true;
      this.intakeKind = undefined;
      return {text:"נרשם שחזרתם בכם מבקשת הביטול מהשיחה הזאת. מצב המנוי אצל הסולק דורש בדיקה נפרדת."};
    }
    if(noCallback.test(text)){
      // Declining a return call and requesting a service case are independent.
      // Save the caller's details before acknowledging either on the phone.
      const opened=request ? await this.open("service", raw.slice(0,600)) : undefined;
      const receipt=opened ? (this.awaiting==="reason" ? "בקשת השירות נקלטה לטיפול. " : opened.text+" ") : "";
      this.awaiting=null;
      if(this.callbackConfirmed){
        const withdrawn=await this.withdrawCallback?.().catch(()=>false);
        if(withdrawn){this.callbackConfirmed=false;return{text:receipt+"בקשת החזרה בוטלה עבור צוות השירות. לא תבוצע שיחה אוטומטית."};}
        return{text:receipt+"בקשת חזרה כבר נרשמה, ולא הצלחתי לאמת שבוטלה. אפשר לפנות לשירות הלקוחות לעדכון."};
      }
      return{text:receipt+"לא נרשמה בקשת חזרה חדשה."};
    }
    if(this.awaiting==="alternate_phone"){
      if(negative.test(text)){this.awaiting=null;return{text:"לא נרשמה בקשת חזרה."};}
      const number=/^[0-9 +()\-]+$/.test(raw.trim())?visiblePhone(raw):null;
      if(!number)return{text:"לא הצלחתי לזהות את המספר. אפשר לומר את המספר בספרות, או לומר לא."};
      this.pendingPhone=number;this.awaiting="callback";
      return{text:"לחזרה של צוות השירות למספר "+number.split("").join(" ")+", אמרו כן לאישור, או לא."};
    }
    if(callback.test(text)&&!nonAction.test(text)&&!thirdParty.test(text)){
      if(!this.intakeKind){const opened=await this.open("service");if(opened.text.includes("כבר נסגרה"))return opened;}
      if(!this.callbackPhone||/מספר אחר|מספר שונה|למספר הזה/.test(text)){this.awaiting="alternate_phone";return{text:"מה המספר לחזרה? נא לומר את המספר בספרות. אבקש לאשר אותו לפני הרישום."};}
      this.pendingPhone=this.callbackPhone;
      this.awaiting="callback";return{text:"לחזרה של צוות השירות למספר שממנו התקשרתם, "+this.pendingPhone.split("").join(" ")+", אמרו כן לאישור, או לא. לא תבוצע שיחה אוטומטית."};
    }
    if(this.awaiting==="callback"){
      if(affirmative.test(text)){
        const r=await this.save({kind:this.intakeKind??"service",callback:true,callbackPhone:this.pendingPhone});
        this.awaiting=null;this.callbackConfirmed ||= r.callbackQueued;
        return{text:r.callbackQueued?"הבקשה לחזרה נרשמה לצוות השירות. אין לי מועד חזרה מאומת.":"לא התקבל אישור לרישום בקשת החזרה. אפשר לפנות לשירות הלקוחות."};
      }
      if(negative.test(text)){this.awaiting=null;return{text:"בסדר, לא נרשמה בקשת חזרה. אפשר לשאול שאלה נוספת."};}
      if(/מספר אחר|מספר שונה/.test(text)){this.awaiting="alternate_phone";return{text:"מה המספר לחזרה? נא לומר אותו בספרות."};}
      return{text:"כדי לאשר את אותו מספר בדיוק, אמרו כן. כדי לוותר, אמרו לא."};
    }
    if(this.awaiting==="reason"&&this.intakeKind){
      if(negative.test(text)){this.awaiting=null;return{text:"אין חובה להסביר. הבקשה שכבר נקלטה נשארת לטיפול."};}
      // A direct pricing question remains a question, not complaint details.
      if(!/מחיר|כמה עולה|כמה דקות|כמה זמן|איך משלמים|מתחדש|מבצע|הבדל בין החבילות|הכי זול/.test(text)){
        const r=await this.save({kind:this.intakeKind,details:raw.slice(0,1000)});this.awaiting=null;
        return{text:r.state==="closed"?"הבקשה כבר נסגרה לטיפול.":"תודה, הפרטים נוספו לבקשה הקיימת. אפשר לשאול שאלה נוספת או לחזור לתפריט."};
      }
    }
    if(complaint)return this.open("complaint",raw.slice(0,600));
    if(service)return this.open("service",request?raw.slice(0,600):undefined);
    const named=PLAN_NAMES.find(([pattern])=>pattern.test(text)); if(named)this.plan=named[1];
    const faq=await this.load();
    const comparison=schoolPlanComparison(raw,faq);
    if(comparison){this.plan=comparison.plan??"";return {text:comparison.text};}
    const follow=/^(?:ו?מה (?:המחיר|העלות|מקבלים)|ו?כמה (?:זה עולה|עולה|דקות|זמן|משלמים)|ו?מה (?:אחרי|לאחר) חודש|ו?איך (?:משלמים|מבטלים)|ו?זה מתחדש|ו?אחרי החודש הראשון|חודש הבא)/.test(text);
    const contextual=this.plan&&follow&&!named?raw+" במנוי "+this.plan:raw;
    if(/^(?:כמה עולה|מה המחיר|תן לי מחירים|מה החבילות|מה המחירים|כמה דקות יש)$/.test(text)&&!this.plan)return{text:schoolFaqMonthlyDetails(faq)};
    const question=this.plan&&follow&&/(?:אחרי|לאחר|חודש הבא)/.test(text)?"האם מנוי "+this.plan+" מתחדש":/^(?:מה (?:ההנחה|המבצע)|יש עדיין מבצע|יש מבצע עכשיו)$/.test(text)?"יש לכם מבצע?":contextual;
    const policy=servicePolicyReply(contextual,faq,this.plan||undefined);if(policy)return{text:policy};
    const answer=schoolFaqReply(question,faq);
    if(answer)return{text:answer};
    if(/^(?:תודה|בסדר|מעולה|אוקיי)$/.test(text))return{text:"בשמחה. יש עוד שאלה?"};
    const semantic=await this.semantic?.(raw,faq,this.plan||undefined).catch(()=>undefined);
    return{text:semantic||unknown};
  }
}
