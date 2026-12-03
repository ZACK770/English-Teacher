import { describe,it,expect } from "vitest";
import { previousSceneReturnStart,learnerThreadClarification } from "../src/learner-thread-guard";

describe("learner-led exchange guard",()=>{
  it.each([
    "Since we were practicing ordering a drink, would you like water?",
    "  Since we were practising ordering a drink, do you drink water?",
    "So, let's start with our scene. You are at a cafe.",
    "To practice our goal, how would you ask for water?",
    "As your waiter, would you like water?",
    "נחזור לסצנה הקודמת.",
  ])("detects explicit old-scene return: %s",text=>{
    const index=previousSceneReturnStart(text);
    expect(index).not.toBeUndefined();
    expect(text.slice(0,index).trim()).toBe("");
  });
  it("preserves an English definition and context where the target naturally fits",()=>{
    const safe="A habit is often automatic, like drinking water every morning.";
    expect(previousSceneReturnStart(safe)).toBeUndefined();
    const text=safe+"\n\nSince we were practicing ordering a drink...";
    expect(text.slice(0,previousSceneReturnStart(text)).trim()).toBe(safe);
    expect(previousSceneReturnStart("Do you have a habit of drinking water before bed?")).toBeUndefined();
  });
  it("clarifies unexpected numbered fragments without guessing, but respects a real numbered exercise",()=>{
    expect(learnerThreadClarification("Item 3, before going to bed.","What habits do you have?")).toBe("Sorry, what do you usually do before bed?");
    expect(learnerThreadClarification("Item 3, before going to bed.","Which item on the list?")).toBeUndefined();
    expect(learnerThreadClarification("I tend to read before going to bed.","What habits do you have?")).toBeUndefined();
  });
});
