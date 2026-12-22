// Only standalone commands. A learner may be practising "wait" as vocabulary.
export function teacherPacing(text:string){
  const s=text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
    .replace(/[^\p{L}]+/gu," ").trim().replace(/^(?:בבקשה|please) /,"").replace(/ (?:בבקשה|please)$/,"");
  if(/^(?:(?:רק )?רגע(?: רגע){0,2}|חכה|חכי|(?:חכה|חכי|תמתין|תמתיני|תחכה|תחכי|תן לי|תני לי) (?:רגע|שנייה|שניה)|תן לי לחשוב|תני לי לחשוב|רגע אני חושב[ת]?|hold on a second|give me a moment|let me think)$/.test(s))return "wait";
  if(/^(?:(?:אפשר |אתה יכול |את יכולה |תוכל |תוכלי )?(?:לדבר |תדבר |תדברי |דבר |דברי )?(?:קצת )?(?:יותר לאט|לאט יותר)|(?:תדבר|תדברי|דבר|דברי) לאט|(?:can you |could you )?speak (?:slower|more slowly)|slow down)$/.test(s))return "slow";
  if(/^(?:חזור לקצב הרגיל|תחזור לקצב הרגיל|תחזרי לקצב הרגיל|בקצב רגיל|normal speed)$/.test(s))return "normal";
}
