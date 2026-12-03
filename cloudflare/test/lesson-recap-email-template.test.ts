import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {URL as FileURL} from "node:url";
import {recapEmailMessage} from "../src/lesson-recap-email";
import {recapStatusLabels,type LessonRecap} from "../../src/lessonRecap";

const recap:LessonRecap={
  version:1,
  lesson:{started_at:"2026-12-03T10:00:00Z",learner_turns:7,tutor_turns:8,topic:"everyday"},
  words:[
    {id:"hello",text:"Hello",meaning_he:"שלום",status:"independent",assigned:false},
    {id:"please",text:"Please",meaning_he:"בבקשה",status:"assisted",assigned:true},
    {id:"thanks",text:"Thank you",meaning_he:"תודה",status:"review",assigned:false},
    {id:"mentioned",text:"Good morning",meaning_he:"בוקר טוב",status:"mentioned",assigned:false},
    {id:"never_assessed",text:"UNASSESSED",meaning_he:"לא נבדק",status:"not_assessed",assigned:true},
  ],
  evidence:{learner_used:0,independent:1,assisted:1,review:1,mentioned:1,not_assessed:1},
  prep:{kind:"new_candidates",items:[{id:"family",text:"Family",meaning_he:"משפחה"},{id:"home",text:"Home",meaning_he:"בית"}],topic:"everyday",level:"beginner"},
};
const portal="https://speakool.net/learn";
const logo="https://speakool.net/brand/speakcall/logo-en-reverse.png";
function visibleText(html:string){
  return html.replace(/<!--[\s\S]*?-->/g,"").replace(/<head>[\s\S]*?<\/head>/,"").replace(/<[^>]+>/g," ")
    .replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'")
    .replace(/\s+/g," ").trim();
}
describe("branded SpeakCall recap email",()=>{
  it("preserves the educational content, status labels and exact safe portal link in HTML and plain text",()=>{
    const message=recapEmailMessage(recap);
    const lines=[
      "שלום, הנה סיכום השיחה שלך בספיקול.",
      "המילים מהשיחה שלך",
      "Hello — שלום · "+recapStatusLabels.independent,
      "Please — בבקשה · "+recapStatusLabels.assisted,
      "Thank you — תודה · "+recapStatusLabels.review,
      "Good morning — בוקר טוב · "+recapStatusLabels.mentioned,
      "לקראת האימון הבא","מילים שכדאי להכיר:","Family — משפחה","Home — בית",
      "נסו לומר את המילה באנגלית, ואז בדקו את התשובה.","אפשר לראות את הסיכום גם באזור האישי לאחר הזדהות:",portal
    ];
    expect(message.subject).toBe("סיכום השיחה שלך בספיקול");
    expect(message.text).toBe(lines.join("\n"));
    const visible=visibleText(message.html);
    let prev=-1;
    for(const line of lines){const pos=visible.indexOf(line);expect(pos,line).toBeGreaterThan(prev);prev=pos;}
    expect(message.text).not.toContain("UNASSESSED");
    expect(message.html).not.toContain("UNASSESSED");
    expect(message.html).toContain('<span dir="ltr" lang="en"');
    expect(message.html).toContain('<html lang="he" dir="rtl">');
    expect([...message.html.matchAll(/href="([^"]+)"/g)].map(m=>m[1])).toEqual([portal]);
    expect([...message.html.matchAll(/src="([^"]+)"/g)].map(m=>m[1])).toEqual([logo]);
    expect(message.html).not.toMatch(/<script|<form|<iframe|utm_|token=|javascript:/i);
  });
  it("uses the canonical landing's existing PNG wordmark and actual palette, not an email-only invented brand",()=>{
    const message=recapEmailMessage(recap);
    const css=readFileSync(new FileURL("../../public/brand/speakcall/brand.css",import.meta.url),"utf8").toUpperCase();
    for(const hex of ["#111A1A","#1B2726","#F0F5EF","#A9BBB4","#35423E","#C0F67D","#25362D"]){
      expect(css).toContain(hex);expect(message.html).toContain(hex);
    }
    const asset=readFileSync(new FileURL("../../public/brand/speakcall/logo-en-reverse.png",import.meta.url));
    expect(asset.subarray(1,4).toString()).toBe("PNG");expect(asset.readUInt32BE(16)).toBe(1416);expect(asset.readUInt32BE(20)).toBe(341);
    expect(message.html).toContain('alt="SpeakCall — ספיקול"');
    expect(message.html).toContain('width:100%;max-width:600px');
    expect(message.html).toContain('role="presentation"');
    expect(message.html).toContain("font-family:Heebo,Arial");
    expect(message.html).not.toContain("<link");
  });
  it("renders every source-provided example and exercise in both parts, without changing evidence",()=>{
    const words=recap.words.map((w,i)=>i===0?{...w,usage_en:"Hello, how are you?",exercise_he:"אמרו שלום ואז בנו משפט עצמאי."}:w);
    const prep={...recap.prep,items:recap.prep.items.map((w,i)=>i===1?{...w,usage_en:"I am at home.",exercise_he:"תרגמו בית ובנו משפט קצר."}:w)};
    const message=recapEmailMessage({...recap,words,prep});
    for(const line of ["Hello — שלום · "+recapStatusLabels.independent,"דוגמה לשימוש: Hello, how are you?","תרגול קצר: אמרו שלום ואז בנו משפט עצמאי.",
      "Home — בית","דוגמה לשימוש: I am at home.","תרגול קצר: תרגמו בית ובנו משפט קצר."]){
      expect(message.text).toContain(line);expect(visibleText(message.html)).toContain(line);
    }
    expect(message.text).not.toContain("UNASSESSED");
    expect(message.html).not.toContain("השלמת שליטה");
  });
  it("distinguishes an actual persisted next lesson plan from suggestions and renders official theme/exercise only",()=>{
    const planned={...recap.prep,kind:"planned",theme_he:"להזמין ארוחת בוקר בבית קפה",exercise_he:"נסו להזמין תה ולשאול מה המחיר."};
    // Forward-compatible projection supplied by the shared recap source.
    const message=recapEmailMessage({...recap,prep:planned as unknown as LessonRecap["prep"]});
    for(const line of ["התוכנית לאימון הבא","נושא האימון: להזמין ארוחת בוקר בבית קפה","מילות האימון המתוכנן:","Family — משפחה",
      "תרגול קצר לפני האימון: נסו להזמין תה ולשאול מה המחיר.","זהו התכנון שנשמר לאימון הבא; הוא עשוי להשתנות לפי בקשתך והתקדמותך."]){
      expect(message.text).toContain(line);expect(visibleText(message.html)).toContain(line);
    }
    expect(message.text).not.toContain("everyday");
    const suggestions=recapEmailMessage({...recap,prep:{...planned,kind:"new_candidates"} as LessonRecap["prep"]});
    expect(suggestions.text).toContain("מילים שכדאי להכיר:");
    expect(suggestions.text).not.toContain("התכנון שנשמר");
    expect(suggestions.text).not.toContain("להזמין ארוחת בוקר");
  });
  it("retains an actual theme-only course plan without inventing words or saying the plan is unknown",()=>{
    const themeOnly={kind:"planned",theme_he:"שיחה על הבית",items:[],topic:"everyday",level:"beginner"} as unknown as LessonRecap["prep"];
    const result=recapEmailMessage({...recap,prep:themeOnly});
    for(const line of ["התוכנית לאימון הבא","נושא האימון: שיחה על הבית","טרם נקבעו מילות יעד בתכנון הזה.","להכנה קצרה, בחרו חפץ לידכם ותארו אותו באנגלית במשפט אחד."]){
      expect(result.text).toContain(line);expect(visibleText(result.html)).toContain(line);
    }
    expect(result.text).not.toContain("עוד לא נקבע נושא");
    expect(result.text).not.toContain("מילות האימון המתוכנן:");
    expect(result.text).not.toContain("נסו לומר את המילה באנגלית");
  });
  it("keeps empty/review-only meaning truthful and escapes dynamic bilingual words and phrases",()=>{
    const empty=recapEmailMessage({...recap,words:[recap.words.at(-1)!],prep:{kind:"none",items:[],topic:null,level:null}});
    expect(empty.text).toContain("הפעם לא נשמרו מילים לחזרה.");
    expect(visibleText(empty.html)).toContain("הפעם לא נשמרו מילים לחזרה.");
    expect(empty.text).toContain("לקראת האימון הבא");
    expect(empty.html).toContain("לקראת האימון הבא");
    const fallback="עוד לא נקבע נושא לשיחה הבאה. בחרו חפץ לידכם ותארו אותו באנגלית במשפט אחד.";
    expect(empty.text).toContain(fallback);expect(visibleText(empty.html)).toContain(fallback);
    expect(empty.html).not.toContain("התכנון שנשמר");
    const injection=recapEmailMessage({...recap,words:[{...recap.words[0],text:"A <script> & B",meaning_he:"שיעור \"א\""}],
      prep:{...recap.prep,kind:"review_fallback",items:[{id:"one",text:"A & B",meaning_he:"א' וב'"}]}});
    expect(injection.html).not.toContain("<script>");
    expect(injection.html).toContain("A &lt;script&gt; &amp; B");
    expect(visibleText(injection.html)).toContain('A <script> & B — שיעור "א"');
    expect(injection.text).toContain("כדאי לחזור על:");
    expect(injection.html).toContain("כדאי לחזור על:");
    expect(injection.html).not.toContain("מילים שכדאי להכיר:");
  });
});
