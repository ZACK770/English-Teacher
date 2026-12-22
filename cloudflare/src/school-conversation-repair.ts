// Narrow, whole-turn checks. A translation exercise or a mixed request still
// goes through the school model and its normal content and tool safeguards.
function normalize(text:string) {
  return text.normalize("NFKC").toLowerCase().replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
export function schoolConversationHelp(text:string, previous:string) {
  const t=normalize(text);
  const alternate=(a:string,b:string)=>previous===a?b:a;
  if (/^(?:הלו|שומעים|(?:אתה |את )?שומע(?:ת)? אותי|(?:אני )?לא שומע(?:ת)?(?: אותך| כלום)?|לא שומעים(?: אותך)?)$/.test(t))
    return alternate("אני כאן. שומעים אותי עכשיו?","אם הקול עדיין חלש, כדאי לבדוק את עוצמת השמע בטלפון. שומעים טוב יותר?");
  if (/^(?:can you hear me|i can ?t hear you)$/.test(t))
    return alternate("Can you hear me now?","Please check the call volume. Is that better?");
  if (/^(?:מה (?:זה|זאת) (?:ספיקול|ספיקולל|ספיקואל)|מה עושים (?:פה|כאן) בספיקול)$/.test(t))
    return alternate("ספיקול הוא קו לתרגול אנגלית בטלפון. אפשר לתרגל שיחה או ללמוד מילים. מה מעניין אותך?","אפשר לבחור רמה ונושא באזור האישי, במקש שתיים בתפריט הראשי.");
  if (/^(?:יש לי שאלה|אפשר (?:לשאול )?שאלה)(?: על ספיקול)?$/.test(t))
    return alternate("בטח, מה השאלה?","אפשר לשאול עכשיו. מה רצית לדעת?");
}

// Detect the retired instruction even if a cached prompt or an earlier model
// response revives it. Never put it in the spoken transcript or model history.
export function stockSchoolRefusal(chunk:string) {
  return /(?:^| )(?:אני (?:כאן|פה) (?:רק )?|אני רק |רק )כדי לתרגל (?:איתך )?אנגלית(?: |$)/.test(normalize(chunk));
}

export function refusalRecovery(text:string,previous:string) {
  const t=normalize(text);
  const alternate=(a:string,b:string)=>previous===a?b:a;
  if (/(?:^| )(?:בעברית|עברית|hebrew)(?: |$)/.test(t))
    return alternate("נסביר בעברית. איזה חלק להסביר?","ניקח דוגמה קצרה. המילה water פירושה מים.");
  if (/^(?:(?:אני )?לא (?:הבנתי|מבינה|מבין)|מה|מה זה|מה זה אומר|מה אמרת)$/.test(t))
    return alternate("נעצור רגע. איזו מילה לא הייתה ברורה?","ננסה דוגמה פשוטה יותר. Hello זה שלום.");
  if (/^(?:hello|hi|hey)$/.test(t)) return alternate("Hello! How are you?","Hi! What would you like to practice?");
  if (/^(?:(?:אפשר |דבר |תדבר |תדברי )?ב?אנגלית|(?:speak )?english(?: only| please)?)$/.test(t))
    return alternate("Sure. What would you like to practice?","Let’s speak English. How was your day?");
}
