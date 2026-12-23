import { expect, it } from "vitest";
import { LessonBarge } from "../src/vad/barge";

const interim = { playing:true, final:false, nowMs:1800 };
const final = { ...interim, final:true };

it("defers short partials without swallowing exercise answers",()=>{
  const gate = new LessonBarge();
  for (const text of ["כן", "לא", "no", "I", "tea", "yes", "2", "A", "תודה", "okay"]) {
    expect(gate.ignore(text,interim),text).toBe(true);
    expect(gate.ignore(text,final),text).toBe(false);
  }
  expect(gate.ignore("yes",{...interim,playing:false})).toBe(false);
});

it("rejects noise and direct asides during playback, not family vocabulary",()=>{
  const gate = new LessonBarge();
  for (const text of ["אממ...", "הממ", "[noise]", "ממממ", "אמא תביאי את זה", "אני לא מדברת איתך", "I was talking to someone else"]) {
    expect(gate.ignore(text,interim),text).toBe(true);
    expect(gate.ignore(text,final),text).toBe(true);
  }
  for(const text of ["אמא","אבא","אני מדבר עם המורה","My dad lives in London","אמא, איך אומרים את זה באנגלית?"]) {
    expect(gate.ignore(text,final),text).toBe(false);
  }
});

it("requires ordered overlap and forgets playback echo after four seconds",()=>{
  const gate = new LessonBarge();
  gate.spoken("נהדר! היום נלמד להזמין כוס קפה.",1000);
  for(const text of ["היום נלמד להזמין", "היום נלמד להזמין כוס קפה", "היום נלמד להזמין כוס תה"]) {
    expect(gate.ignore(text,interim)).toBe(true);
    expect(gate.ignore(text,final)).toBe(true);
  }
  expect(gate.ignore("היום כוס להזמין נלמד קפה",final)).toBe(false);
  expect(gate.ignore("היום נלמד להזמין",{...final,playing:false,nowMs:4999})).toBe(true);
  expect(gate.ignore("היום נלמד להזמין",{...final,playing:false,nowMs:5000})).toBe(false);
  expect(new LessonBarge().ignore("היום נלמד להזמין",final)).toBe(false);
});

it("protects modeled answers and explicit repetition across speech chunks",()=>{
  const gate = new LessonBarge();
  gate.spoken("Would you like some coffee?",1000);
  expect(gate.ignore("would you like some coffee",final)).toBe(true);
  expect(gate.ignore("I would like some coffee",final)).toBe(false);
  gate.spoken("Repeat after me: I like coffee.",1100);
  expect(gate.ignore("Repeat after me, I like coffee",final)).toBe(true);
  expect(gate.ignore("I like coffee",final)).toBe(false);
  gate.spoken("ננסה לומר ביחד",1200);
  gate.spoken("Would you like some coffee?",1350);
  expect(gate.ignore("Would you like some coffee?",final)).toBe(false);
  gate.spoken("אני רוצה כוס קפה",1500);
  expect(gate.ignore("אני רוצה כוס קפה",final)).toBe(false);
});

it("keeps commands, corrections, billing and safety-related requests out of echo rejection",()=>{
  for(const text of ["אני רוצה לסיים את השיחה","רגע","לא הבנתי","תסביר לי שוב","איך מבטלים מנוי","תשלום עם כרטיס אשראי","Please stop the lesson","Can you repeat that?","I don't understand"]) {
    const gate = new LessonBarge();
    gate.spoken(text,1000);
    expect(gate.ignore(text,interim),text).toBe(false);
    expect(gate.ignore(text,final),text).toBe(false);
  }
});

it("keeps short drafts reversible, accepts non-echo finals and responds to commands immediately",()=>{
  const gate = new LessonBarge();
  gate.spoken("היום נלמד להזמין קפה.",1000);
  for(const text of ["coffee", "cold water", "שלום", "אני רוצה", "כן", "לא", "yes", "no", "2"]){
    expect(gate.ignore(text,interim),text).toBe(true);
    expect(gate.ignore(text,final),text).toBe(false);
  }
  for(const text of ["עצור", "רגע", "לא הבנתי", "לאט", "stop", "help", "repeat", "hang up"])
    expect(gate.ignore(text,interim),text).toBe(false);
});

it("filters acknowledgments over a statement but keeps question and practice responses",()=>{
  const gate = new LessonBarge();
  gate.spoken("Let's start with a short introduction.",1000);
  for(const text of ["okay", "got it", "הבנתי", "בסדר"]){
    expect(gate.ignore(text,final),text).toBe(true);
    expect(gate.ignore(text,{...final,playing:false}),text).toBe(false);
  }
  gate.spoken("Is that clear?",1300);
  expect(gate.ignore("okay",final)).toBe(false);
  const practice = new LessonBarge();
  practice.spoken("Repeat after me: okay.",1000);
  expect(practice.ignore("okay",final)).toBe(false);
});

it("rejects clipped teaching cues without rejecting the language exercise",()=>{
  const gate = new LessonBarge();
  gate.spoken("Repeat after me: good morning.",1000);
  expect(gate.ignore("repeat after me",final)).toBe(true);
  expect(gate.ignore("good morning",final)).toBe(false);
  gate.spoken("היום נלמד לומר good morning.",1300);
  expect(gate.ignore("היום נלמד",final)).toBe(true);
  expect(gate.ignore("היום נלמד",{...final,playing:false})).toBe(false);
  expect(gate.ignore("היום חם",final)).toBe(false);
  expect(gate.ignore("good morning",final)).toBe(false);
});

it("only opens the reply window for the current prompt and its modeled exercise",()=>{
  const gate=new LessonBarge();
  gate.spoken("In English we say hello.",1000);
  expect(gate.expectsAnswer(1500)).toBe(false);
  gate.spoken("Repeat after me.",1100,2500);
  gate.spoken("Good morning.",1200,3500);
  gate.spoken("The word morning means בוקר.",1300,4500);
  expect(gate.expectsAnswer(2400)).toBe(false);
  expect(gate.expectsAnswer(2500)).toBe(true);
  expect(gate.expectsAnswer(3500)).toBe(true);
  expect(gate.expectsAnswer(4600)).toBe(false);
  gate.spoken("הכול ברור?",4800);
  expect(gate.expectsAnswer(4900)).toBe(true);
  gate.startReply();
  expect(gate.expectsAnswer(5000)).toBe(false);
});
