import { describe, expect, it } from "vitest";
import { TranscriptCoach } from "../src/lesson-coach";
import { EnglishDelivery } from "../src/english-delivery";
import type { LessonPlan } from "../src/learning";
import { learnerRepair, requestedPracticeDirection, uncertainOpenAnswer } from "../src/lesson-turn-repair";
import { LESSON_SPOKEN_CONTRACT } from "../src/lesson-speech-guard";

const plan:LessonPlan = {
  language:"en", phone_curriculum:true, level:"beginner", conversation_mode:"guided",
  correction_policy:"after_answer", learning_load:"light", closing_activity:"roleplay", topic:"everyday",
  vocabulary:[{id:"water",text:"water",meaning_he:"מים",domain:"everyday",level:"beginner"}], grammar:[],
};
const coach=()=>new TranscriptCoach(plan,"active",true);

describe("short repair, honest success and in-call learning direction",()=>{
  it("explains instead of falling into another repeat, and changes its clarification if it did not land",()=>{
    const c=coach();
    c.tutorCompleted("What would you like to drink?");
    let d=c.observeLearner("לא הבנתי.");
    expect(d).toMatchObject({outcome:"help",action:"explain",unsuccessful_attempts:0});
    expect(d.directive).toContain("exact last misunderstood");
    expect(d.directive).toContain("then wait");
    expect(d.directive).toContain("Do not echo");
    expect(d.recovery_reply).toBe("מה להזמין לשתייה?");
    c.tutorCompleted(d.recovery_reply!); // actually played the first new local gloss
    d=c.observeLearner("עדיין לא הבנתי.");
    expect(d).toMatchObject({outcome:"help",action:"explain",unsuccessful_attempts:0});
    expect(d.directive).toContain("earlier clarification did not land");
    expect(d.directive).toContain("same meaning differently");
    expect(d.recovery_reply).toBe("לשתייה — מים או תה?");
    expect(c.knownAssistedOnlyTargets()).toEqual([]);
  });
  it("distinguishes hearing from meaning and preserves a true one-time request to hear the question again",()=>{
    expect(learnerRepair("לא שמעתי.")).toBe("hearing");
    expect(learnerRepair("What do you mean?")).toBe("meaning");
    const c=coach();c.tutorCompleted("What would you like to drink?");
    const heard=c.observeLearner("What did you say?");
    expect(heard.directive).toContain("last short question or key phrase once");
    expect(heard.recovery_reply).toBe("What would you like to drink?");
    c.tutorCompleted("What would you like to drink?");
    expect(c.observeLearner("לא הבנתי").directive).toContain("earlier clarification did not land");
  });
  it("does not praise a bare acknowledgement to an open question, but accepts real yes/no answers",()=>{
    const c=coach();c.tutorCompleted("What would you like to drink?");
    const d=c.observeLearner("Yes.");
    expect(d).toMatchObject({outcome:"unknown",action:"explain"});
    expect(d.directive).toContain("not a clear answer");
    expect(d.directive).toContain("Do not praise");
    expect(d.directive).toContain("one neutral");
    expect(d.recovery_reply).toBe("לשתייה — מים או תה?");
    c.tutorCompleted("What would you like to drink?");
    expect(c.observeLearner("No").recovery_reply).toBe("התכוונת לוותר על זה?");
    c.tutorCompleted("Would you like water?");
    expect(c.observeLearner("Yes.").action).not.toBe("explain");
    expect(uncertainOpenAnswer("כן","מה תרצה לשתות?")).toBe("ack");
    expect(uncertainOpenAnswer("What?","How do you say מה in English?")).toBeUndefined();
  });
  it("preserves a supplied target echo even when the exact word is a short acknowledgement",()=>{
    const c=new TranscriptCoach({...plan,vocabulary:[{id:"yes",text:"yes",meaning_he:"כן",domain:"everyday",level:"beginner"}]},"active",true);
    c.tutorCompleted('במצב הזה אומרים "yes". מה תאמרו עכשיו?');
    const yes=c.observeLearner("yes");
    expect(yes.action).not.toBe("explain");
    expect(yes.recovery_reply).toBeUndefined();
    const hello=new TranscriptCoach({...plan,vocabulary:[{id:"hello",text:"hello",meaning_he:"שלום",domain:"everyday",level:"beginner"}]},"active",true);
    hello.tutorCompleted('במצב הזה אומרים "hello". מה תאמרו עכשיו?');
    expect(hello.observeLearner("hello").immediate_imitation).toBe(true);
  });
  it("handles a connection check without grading it as practice success",()=>{
    const c=coach();c.tutorCompleted("Where would you like to go?");
    const d=c.observeLearner("Hello?");
    expect(d).toMatchObject({outcome:"unknown",action:"explain"});
    expect(d.directive).toContain("checking the connection");
    expect(d.directive).toContain("No praise");
    expect(d.recovery_reply).toBe("אני כאן. מה רצית לומר?");
  });
  it("honors a temporary new practical topic even at beginner level, without scope or saved grade changes",()=>{
    const c=coach();c.tutorCompleted("Coffee or water?");
    const unnamed=c.observeLearner("אפשר לתרגל משהו אחר?");
    expect(unnamed).toMatchObject({action:"follow_topic",outcome:"unknown"});
    expect(unnamed.directive).toContain("Offer one fresh");
    expect(unnamed.recovery_reply).toContain("תחנת רכבת");
    expect(c.learnerLedThread()).toBe(true);
    expect(c.deliveryFluent()).toBe(false);
    c.tutorCompleted("What would you like to practise?");
    const named=c.observeLearner("Can we practice buying a train ticket?");
    expect(named).toMatchObject({action:"follow_topic",outcome:"unknown"});
    expect(named.directive).toContain("Start the named permitted");
    expect(named.recovery_reply).toContain("Where would you like to go?");
    expect(c.unheardTargets()).toEqual(["water"]);
    const restricted=coach();restricted.tutorCompleted("Coffee or tea?");
    expect(restricted.observeLearner("Can we practice discussing politics?").action).not.toBe("follow_topic");
    expect(requestedPracticeDirection("I want to learn mathematics")).toBeUndefined();
  });
  it("shows a real order as successful action, without asserting mastery",()=>{
    const c=coach();c.tutorCompleted("Would you like some soup?");
    const d=c.observeLearner("Soup, please.");
    expect(d.directive).toContain("Show the success in character");
    expect(d.directive).toContain("not generic praise");
    expect(d.recovery_reply).toBe("Here is your soup. Anything else?");
    expect(c.knownAssistedOnlyTargets()).toEqual([]); // no grade for the supplied choice
    c.tutorCompleted("What would you like?");
    expect(c.observeLearner("Water, please.").recovery_reply).toBeUndefined(); // independently chosen word: normal assessment path
  });
  it("provisionally raises conversational challenge after one complex independent utterance without promotion",()=>{
    const state=new EnglishDelivery();
    state.observe("What are your study goals?","I have been trying to improve my English for work.");
    expect(state.fluent).toBe(false);
    expect(state.newlyObserved).toBe(false);
    expect(state.guidance()).toContain("actual meaning");
    expect(state.guidance()).toContain("not a saved level");
    const c=coach();c.tutorCompleted("Where do you work?");
    const provisional=c.observeLearner("I have been trying to improve my English for work.");
    expect(provisional.recovery_reply).toContain("Which situations at work");
    expect(c.deliveryFluent()).toBe(false);
    const copy=new EnglishDelivery();
    copy.observe("Repeat: I have been trying to improve my English for work.","I have been trying to improve my English for work.");
    expect(copy.guidance()).toBeUndefined();
    expect(LESSON_SPOKEN_CONTRACT).toContain("real-world action itself show success");
  });
});
