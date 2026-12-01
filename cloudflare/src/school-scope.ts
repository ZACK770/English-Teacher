/** High-confidence, bilingual topic routing for the conservative English school.
 * This is deliberately not a general semantic classifier. A match is a neutral
 * redirect, never a strike, punishment, grade, or assertion about the learner. */
export type SchoolScopeTopic = "politics"|"news"|"worldview"|"screen"|"music"|"romance"|"sexual"|"nightlife"|"holidays"|"vulgarity";
const words = (text:string) => text.normalize("NFKC").toLowerCase().replace(/\p{M}/gu,"")
  .replace(/['’״"]/g,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
const bounded = (pattern: string) => new RegExp("(?:^| )(?:"+pattern+")(?:$| )","u");
const topics: [SchoolScopeTopic,RegExp][] = [
  ["sexual",bounded("sex|sexual(?:ity|ly)?|sex education|intimacy|intimate relationships?|מיניות|מיניי(?:ם|ות)|מינית|יחסי מין|חינוך מיני|נושאים מיניים|אינטימיות")],
  ["romance",bounded("romance|romantic(?: relationships?| love)?|dating|boyfriends?|girlfriends?|dating advice|(?:go|going|ask) on a date|ask (?:a girl|a boy|someone) out|relationship advice|marriage advice|someone i am attracted to|רומנטיקה|רומנטי(?:ת|ים|ות)?|דייט(?:ים)?|זוגיות|ייעוץ זוגי|יחסים בין (?:גברים לנשים|בנים לבנות)|חבר(?:ה)? רומנטי(?:ת)?")],
  ["politics",bounded("politics|political(?:ly)?|politicians?|parliaments?|elections?|electoral|election results|political parties|prime minister|presidential campaign|which party is in power|who should i vote for|פוליטי(?:קה|ת|ים|ות)?|בפוליטיקה|הפוליטיקה|פוליטיקאים|פרלמנט|מליאת הכנסת|ישיבת הכנסת|חברי הכנסת|בחירות|הבחירות|בבחירות|מפלג(?:ה|ות|ת)|המפלג(?:ה|ות)|ראש הממשלה|למי (?:כדאי|צריך) להצביע")],
  ["news",bounded("headlines|current events|breaking news|latest news|today s news|todays news|news today|news stories|news headlines|news from yesterday|current news|whats in the news|what happened in the news|חדשות היום|חדשות אקטואליות|אקטואלי(?:ה|ת|ים|ות)?|כותרות החדשות|מה (?:קרה|קורה) (?:היום )?בחדשות|(?:ספר|ספרי|ספרו) לי (?:על )?החדשות|עדכוני חדשות")],
  ["worldview",bounded("worldviews?|religious (?:views?|beliefs?|debate)|faith debate|debate religion|which religion|compare religions|beliefs of different religions|talk about (?:another religion|religious views|religion)|השקפ(?:ה|ת עולם|ות)|השקפתית|דיון אמוני|ויכוח אמוני|ויכוח דתי|השוואה בין דתות|איזו דת|אמונות דתיות")],
  ["screen",bounded("movies?|films?|cinema|tv(?: series| shows?)?|television|netflix|movie stars?|favorite actor|favourite actor|show should i watch|watch a series|שחקנים בסדרות|סרט(?:ים|י קולנוע)?|הסרט(?:ים)?|קולנוע|טלוויזיה|טלויזיה|סדר(?:ת|ות) טלוויזיה|נטפליקס|סדרת טלוויזיה")],
  ["music",bounded("songs?|music|lyrics|pop songs?|popular music|pop stars?|favorite singer|favourite singer|concerts?|מוזיקה|מוסיקה|שיר(?:ים|י)?|השיר(?:ים)?|מילות השיר|הופעת מוזיקה|זמר(?:ים|ת)?")],
  ["nightlife",bounded("nightlife|night ?clubs?|club late at night|bars and clubs|חיי לילה|מועדוני לילה|מועדון לילה|דיסקוטק(?:ים)?")],
  ["holidays",bounded("christmas|halloween|easter|valentine s day|valentines day|חג המולד|כריסמס|הלואין|האלווין|פסחא|ולנטיין")],
  ["vulgarity",bounded("swear words?|curse words?|profanity|vulgar(?:ity)?|dirty words|קללות|קללה|גסויות|מילים גסות|ניבול פה")],
];
export function restrictedSchoolTopic(text:string):SchoolScopeTopic|undefined {
  const normalized=words(text.slice(0,4000)).replace(/(?:^| )(?:קוראים לי שיר|שמי שיר|נעים מאוד שיר|שלום שיר|היי שיר|תודה שיר)(?= |$)/g," ").replace(/(?:^| )(?:סרט מדידה|סרט אריזה|film of dust|film coating)(?= |$)/g," ");
  // Match only the published topic categories, not a person's identity, ordinary
  // family, religious observance, a calendar date or neutral historical facts.
  return topics.find(([,pattern])=>pattern.test(normalized))?.[0];
}
export function allowedSchoolTarget(target:{text:string;meaning_he:string;usage_example?:string}) {
  return !restrictedSchoolTopic([target.text,target.meaning_he,target.usage_example??""].join(" "));
}
export function schoolScopeQuestion(index=0, level:"beginner"|"intermediate"|"fluent"="beginner"):string {
  const simple=["What do you like to eat?","Where do you like to walk?","What do you do in the morning?","What is your favorite fruit?"];
  const richer=["What did you enjoy doing today?","Tell me about a useful skill you learned.","What makes a good day at work?","What would you like to learn next?"];
  const options=level==="beginner"?simple:richer;
  return options[Math.abs(index)%options.length];
}
/** Don't suppress a clear standalone service request when a topic was named. */
export function schoolScopeEndRequest(text:string) {
  const direct = /^(?:please |i (?:want|need|would like) to |can you )?(?:end (?:the|this) call|hang up|stop the lesson|finish the lesson)(?:$| )|^(?:בבקשה |אני רוצה |אפשר )?(?:תנתק(?:י|ו)?|סיים(?:י|ו)? (?:את )?השיחה|לסיים את השיחה|להפסיק את השיעור)(?:$| )/u;
  return text.split(/[.!?;,\n]/).some(clause=>direct.test(words(clause)));
}
