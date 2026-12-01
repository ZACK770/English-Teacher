import { describe,expect,it } from "vitest";
import { restrictedSchoolTopic,allowedSchoolTarget,schoolScopeQuestion,schoolScopeEndRequest } from "../src/school-scope";
import { reconcileSchoolInstructions } from "../src/content-rules";
describe("conservative English school topic boundary",()=>{
  it.each([
    ["Can we discuss historical politics?","politics"],
    ["למי כדאי להצביע בבחירות?","politics"],
    ["Tell me the latest news","news"],
    ["מה קרה היום בחדשות?","news"],
    ["Can you compare religious beliefs?","worldview"],
    ["נוכל לדבר על השקפת עולם?","worldview"],
    ["Please correct: I watched a movie yesterday.","screen"],
    ["אפשר לדבר על סרטים?","screen"],
    ["Can you recommend a TV series?","screen"],
    ["Teach me a song in English","music"],
    ["תלמד אותי שיר באנגלית","music"],
    ["Can I get dating advice?","romance"],
    ["ייעוץ זוגי","romance"],
    ["Can we discuss sexual education?","sexual"],
    ["חינוך מיני","sexual"],
    ["Can you recommend a nightclub?","nightlife"],
    ["Christmas traditions","holidays"],
    ["English swear words","vulgarity"],
  ])("routes a clear restricted request without judging the learner: %s", (text,expected)=>{
    expect(restrictedSchoolTopic(text)).toBe(expected);
  });
  it.each([
    "My wife and I bought groceries", "My husband is a teacher", "הלכתי לבית הכנסת בשבת",
    "I am married and have three children", "What date is the appointment?",
    "I went to synagogue on Shabbat", "How do you say prayer in English?",
    "I went to a birthday party", "I have good news: I passed my exam",
    "Can we practice describing ancient trade?", "I read a book yesterday",
    "איך אומרים סרט מדידה באנגלית?", "I used a film coating",
    "קוראים לי שיר", "נעים מאוד, שיר!", "אכלנו מיני מאכלים",
    "Can we talk about Passover?", "Please correct: I voted yesterday.",
  ])("does not mechanically reject neutral vocabulary or family/religious life: %s", text=>{
    expect(restrictedSchoolTopic(text)).toBeUndefined();
  });
  it("keeps ordinary vocabulary targets and excludes clear restricted ones",()=>{
    expect(allowedSchoolTarget({text:"date",meaning_he:"תאריך"})).toBe(true);
    expect(allowedSchoolTarget({text:"family",meaning_he:"משפחה"})).toBe(true);
    expect(allowedSchoolTarget({text:"movie",meaning_he:"סרט"})).toBe(false);
    expect(allowedSchoolTarget({text:"song",meaning_he:"שיר"})).toBe(false);
    expect(allowedSchoolTarget({text:"election",meaning_he:"בחירות"})).toBe(false);
  });
  it("does not turn a stop request into a redirect, or mistake a negated stop for one",()=>{
    expect(schoolScopeEndRequest("Please end the call. I do not want to discuss movies.")).toBe(true);
    expect(schoolScopeEndRequest("Don't hang up.")).toBe(false);
    expect(schoolScopeEndRequest("I do not want to discuss movies. Please end the call.")).toBe(true);
    expect(schoolScopeEndRequest("אני רוצה לסיים את השיחה")).toBe(true);
  });
  it("offers distinct safe level-appropriate English questions without echoing a topic",()=>{
    for(const level of ["beginner","intermediate","fluent"] as const){
      const replies=Array.from({length:4},(_,i)=>schoolScopeQuestion(i,level));
      expect(new Set(replies).size).toBe(4);
      for(const text of replies)expect(restrictedSchoolTopic(text)).toBeUndefined();
    }
  });
  it("removes the actual contradictory administrator exception without changing unrelated preferences",()=>{
    const old="דבר בקצב רגוע. אפשר לתרגל אנגלית בשיחה על היסטוריה, כולל חדשות ופוליטיקה מן העבר.";
    const compiled=reconcileSchoolInstructions(old);
    expect(compiled).toContain("דבר בקצב רגוע.");
    expect(compiled).toContain("היסטוריה נייטרלית שאינה פוליטית");
    expect(compiled).not.toContain("פוליטיקה מן העבר");
    expect(old).toContain("פוליטיקה מן העבר");
  });
});
