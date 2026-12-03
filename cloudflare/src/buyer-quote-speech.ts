/** Speech-only pronunciation of the quote that was already calculated by the
 * payment store. The authoritative text, quote signature and consent do not
 * change. Unsupported future number shapes fail closed to that exact text. */
const unitsMale=["אפס","אחד","שניים","שלושה","ארבעה","חמישה","שישה","שבעה","שמונה","תשעה","עשרה"];
const unitsFemale=["אפס","אחת","שתיים","שלוש","ארבע","חמש","שש","שבע","שמונה","תשע","עשר"];
const teensMale=["אחד עשר","שנים עשר","שלושה עשר","ארבעה עשר","חמישה עשר","שישה עשר","שבעה עשר","שמונה עשר","תשעה עשר"];
const teensFemale=["אחת עשרה","שתים עשרה","שלוש עשרה","ארבע עשרה","חמש עשרה","שש עשרה","שבע עשרה","שמונה עשרה","תשע עשרה"];
const tens=["","","עשרים","שלושים","ארבעים","חמישים","שישים","שבעים","שמונים","תשעים"];
const hundreds=["","מאה","מאתיים","שלוש מאות","ארבע מאות","חמש מאות","שש מאות","שבע מאות","שמונה מאות","תשע מאות"];
const thousands=["","אלף","אלפיים","שלושת אלפים","ארבעת אלפים","חמשת אלפים","ששת אלפים","שבעת אלפים","שמונת אלפים","תשעת אלפים"];

function cardinal(n:number,female:boolean,construct=false):string {
  if(n<=10) {
    if(n===2&&construct)return female?"שתי":"שני";
    return (female?unitsFemale:unitsMale)[n];
  }
  if(n<20)return (female?teensFemale:teensMale)[n-11];
  if(n<100)return tens[Math.floor(n/10)]+(n%10?" ו"+cardinal(n%10,female):"");
  if(n<1000)return hundreds[Math.floor(n/100)]+(n%100?" "+(n%100<20||n%100%10===0?"ו":"")+cardinal(n%100,female):"");
  return thousands[Math.floor(n/1000)]+(n%1000?" "+(n%1000<100?"ו":"")+cardinal(n%1000,female):"");
}

export function buyerQuoteSpeech(text:string):string|null {
  let unsupported=false;
  const spoken=text.replace(/(\d+(?:\.\d+)?) (דקות|שקלים|חודשים|תשלומים|ימים)/g,(_match,raw:string,unit:string)=>{
    const n=Number(raw),female=unit==="דקות";
    if(!Number.isSafeInteger(n)||n<1||n>9999){unsupported=true;return _match;}
    if(n===1) {
      const singular:Record<string,string>={דקות:"דקה",שקלים:"שקל",חודשים:"חודש",תשלומים:"תשלום",ימים:"יום"};
      return singular[unit]+" "+(female?"אחת":"אחד");
    }
    return cardinal(n,female,true)+" "+unit;
  }).replaceAll("מע״מ","מס ערך מוסף")
    .replace("אנא אשרו מחדש","אָנָּא אַשְּׁרוּ מֵחָדָשׁ");
  return unsupported||/\d/.test(spoken)?null:spoken;
}
