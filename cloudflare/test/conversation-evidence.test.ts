import { describe, expect, it, vi } from "vitest";
import { ConversationEvidence, conversationCandidates, assessConversationEvidence } from "../src/conversation-evidence";
import type { LearningTarget } from "../src/learning";
const word=(text:string,meaning_he:string,id=text):LearningTarget=>({id,text,meaning_he,domain:"everyday",level:"beginner"});
const breakfast=word("breakfast","ארוחת בוקר"), coffee=word("coffee","קפה"), tea=word("tea","תה"), cat=word("cat","חתול");
const bank=word("bank","בנק","bank-money"), shore=word("bank","גדת נהר","bank-river");

describe("independent conversation evidence",()=>{
  it("does not turn an out-of-scope utterance into an independent vocabulary grade",()=>{
    const movie=word("movie","סרט");
    expect(conversationCandidates([{role:"tutor",text:"What did you do today?"},{role:"learner",text:"I watched a movie yesterday."}],[movie])).toEqual([]);
  });
  it("recognizes exact non-target words but excludes supplied words, mere fragments, and partial ASR",()=>{
    const tracker=new ConversationEvidence();
    tracker.observe({role:"tutor",text:"Would you like cof",rawText:"Would you like cof"});
    tracker.observe({role:"tutor",text:"fee?",rawText:"fee?",finished:true});
    tracker.observe({role:"learner",text:"I would like breakfast with coffee and tea.",finished:true});
    tracker.observe({role:"learner",text:"I catch a cat",finished:false});
    expect(conversationCandidates(tracker.snapshot(),[breakfast,coffee,tea,cat]).map(c=>c.target.id).sort()).toEqual(["breakfast","tea"]);
  });
  it("never assumes a meaning for homonyms or grants credit for a repetition, translation question or substring",()=>{
    const turns=[
      {role:"tutor",text:"Tell me about your day."},
      {role:"learner",text:"I went to the bank to withdraw money."},
      {role:"tutor",text:"Repeat after me: breakfast."},
      {role:"learner",text:"I like breakfast."},
      {role:"tutor",text:"What else happened?"},
      {role:"learner",text:"What does tea mean?"},
      {role:"tutor",text:"Tell me something."},
      {role:"learner",text:"I can catch a ball."},
    ] as const;
    const candidates=conversationCandidates(turns,[breakfast,tea,cat,bank,shore]);
    expect(candidates.map(c=>c.target.id).sort()).toEqual(["bank-money","bank-river"]);
  });
  it("accepts only the assessor's valid candidate indices, not arbitrary IDs or text",async()=>{
    const candidates=conversationCandidates([{role:"tutor",text:"What did you do?"},{role:"learner",text:"I went to the bank to get money."}],[bank,shore]);
    const approve=candidates.find(c=>c.target.id===bank.id)!.id;
    const reply=(value:unknown)=>vi.fn(async()=>Response.json({choices:[{message:{content:JSON.stringify(value)}}],usage:{cost:.001}})) as unknown as typeof fetch;
    expect(await assessConversationEvidence(candidates,"model","key",reply({approved:[approve]}))).toEqual({approved:[bank],cost:.001});
    for(const bad of [{approved:[999]},{approved:["0"]},{approved:[approve,approve]},{approved:[approve],score:100},{approved:"yes"}])
      expect(await assessConversationEvidence(candidates,"model","key",reply(bad))).toBeNull();
  });
  it("rejects unrelated word lists and a word used only as a title, before the model",()=>{
    expect(conversationCandidates([{role:"tutor",text:"What do you want?"},{role:"learner",text:"Breakfast cat school please."}],[breakfast,cat])).toHaveLength(0);
    expect(conversationCandidates([{role:"tutor",text:"What movie?"},{role:"learner",text:"The film was called Cat."}],[cat])).toHaveLength(0);
    expect(conversationCandidates([{role:"tutor",text:"Where did you go?"},{role:"learner",text:"I went to Bank of America."}],[bank,shore])).toHaveLength(0);
    expect(conversationCandidates([{role:"tutor",text:"Tell me about your day."},{role:"learner",text:"I can say breakfast, coffee, tea."}],[breakfast,coffee,tea])).toHaveLength(0);
  });
  it("normalizes multi-word expressions but abstains when the learner only repeats a supplied phrase",()=>{
    const target=word("thank you","תודה");
    expect(conversationCandidates([{role:"tutor",text:"Here you go."},{role:"learner",text:"Thank you!"}],[target])).toHaveLength(1);
    expect(conversationCandidates([{role:"tutor",text:"Say thank you."},{role:"learner",text:"Thank you!"}],[target])).toHaveLength(0);
  });
});
