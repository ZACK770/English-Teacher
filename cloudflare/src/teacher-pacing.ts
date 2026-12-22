// Keep wait and normal standalone. Slow down also on explicit pacing feedback
// inside a longer turn, without swallowing the rest of the learner's question.
export function teacherPacing(text:string){
  const s=text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
    .replace(/[^\p{L}]+/gu," ").trim().replace(/^(?:בבקשה|please) /,"").replace(/ (?:בבקשה|please)$/,"");
  if(/^(?:(?:רק )?רגע(?: רגע){0,2}|חכה|חכי|(?:חכה|חכי|תמתין|תמתיני|תחכה|תחכי|תן לי|תני לי) (?:רגע|שנייה|שניה)|תן לי לחשוב|תני לי לחשוב|רגע אני חושב[ת]?|hold on a second|give me a moment|let me think)$/.test(s))return "wait";
  if(/^(?:(?:אפשר |אתה יכול |את יכולה |תוכל |תוכלי )?(?:לדבר |תדבר |תדברי |דבר |דברי )?(?:קצת )?(?:יותר לאט|לאט יותר)|(?:תדבר|תדברי|דבר|דברי) לאט|(?:can you |could you )?speak (?:slower|more slowly)|slow down)$/.test(s))return "slow";
  const quotedOrNegative=/(?:^| )(?:איך אומרים|מה (?:זה|פירוש|הפירוש|התרגום)|לתרגם|תרגם|תרגמי|באנגלית|בעברית|אמרתי לו|אמרתי לה|אמרו לי|אל|בלי|לא (?:רוצה|צריך|ביקשתי|יותר|לאט|לדבר|תדבר|תדברי))(?: |$)/.test(s);
  if(!quotedOrNegative && (
    /(?:^| )(?:ת?דבר[וי]?|תגיד[וי]?|תאמר[וי]?|תקרא[וי]?) (?:את זה )?(?:קצת )?(?:יותר )?לאט(?: |$)/.test(s)
    || /^(?:לאט ){0,2}לאט$/.test(s)
    || /^(?:אני |לאט |אתה |את |יותר ).*(?:יותר יותר לאט|לאט לאט)$/.test(s)
    || /(?:^| )רק (?:את )?(?:ה )?(?:שתי |שני )?ה?מילים (?:ה)?ראשונות לאט(?: |$)/.test(s)
    || /(?:^| )(?:אני לא (?:מבין|מבינה|מבחין|מבחינה)|אתה מדבר|את מדברת|אתה אומר|את אומרת).*(?: יותר לאט| לאט יותר| מהר מדי| מדי מהר)$/.test(s)
  ))return "slow";
  if(/^(?:חזור לקצב הרגיל|תחזור לקצב הרגיל|תחזרי לקצב הרגיל|בקצב רגיל|normal speed)$/.test(s))return "normal";
}
