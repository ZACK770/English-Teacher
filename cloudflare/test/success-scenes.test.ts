import { describe, expect, it } from "vitest";
import { coherentPrioritySlice, successUnits, successSceneInstruction } from "../src/success-scenes";
import { lessonInstruction, type LessonPlan, type LearningTarget, validateLearningBatch } from "../src/learning";
const target = (text: string, id = text): LearningTarget => ({ id, text, meaning_he: "", domain: "material:test", level: "custom" });
const plan = (vocabulary: LearningTarget[]): LessonPlan => ({ level: "beginner", conversation_mode: "guided", correction_policy: "after_activity", learning_load: "normal", closing_activity: "quiz", topic: "custom", vocabulary, grammar: [] });
describe("curriculum-preserving success scenes", () => {
  it("groups compatible words and does not invent a story using unrelated targets", () => {
    const words = ["clouds", "steering wheel", "cat", "grave", "coffee", "water", "please"].map(w => target(w));
    const units = successUnits(words);
    expect(units.map(u => u.targetIds)).toEqual([["clouds"], ["steering wheel"], ["cat"], ["grave"], ["coffee", "water", "please"]]);
    expect(units.flatMap(u => u.targetIds).sort()).toEqual(words.map(w => w.id).sort());
  });
  it("selects a coherent cluster within the same priority without skipping a higher priority target", () => {
    const ranked = ["coffee","clouds","cat","water","tea","grave"].map((w,i) => ({target:target(w),distance:0,score:i===5?100:50}));
    expect(coherentPrioritySlice(ranked,3).map(r=>r.target.id)).toEqual(["coffee","water","tea"]);
    const higher = [{...ranked[0],score:0},...ranked.slice(1)];
    expect(coherentPrioritySlice(higher,3).map(r=>r.target.id)).toEqual(["coffee","clouds","cat"]);
  });
  it("keeps cold review separate and every remaining exact target", () => {
    const words = ["coffee", "water", "please"].map(w => target(w));
    expect(successUnits(words, ["coffee"])).toEqual([{ goal: "order a drink politely", targetIds: ["water", "please"] }]);
  });
  it("does not lose custom targets at scale, mutate selection or turn support words into assessed targets", () => {
    const words = Array.from({ length: 10000 }, (_, i) => target("custom expression " + i));
    const copy = JSON.stringify(words);
    expect(successUnits(words).flatMap(u => u.targetIds)).toEqual(words.map(w => w.id));
    expect(JSON.stringify(words)).toBe(copy);
    const p = plan([target("coffee")]);
    expect(validateLearningBatch({ activity_id: "practice-1", vocabulary: [{word_id:"water",score:100}] },p)).toBeNull();
  });
  it("adds scaffold, success and honest assessment to telephone English without changing existing mode or grading", () => {
    const p = plan([target("coffee"),target("water")]);
    const text = lessonInstruction(p,true);
    expect(text.split("\n")[1]).toMatch(/^SUCCESS-ORIENTED TEACHING/);
    expect(text).not.toContain("Lead an engaging, economical lesson");
    expect(text).toContain("order a drink politely");
    expect(text).toContain("Accept a sensible unlisted drink");
    expect(text).toContain("State the concrete mini-goal in Hebrew and set up its scenario on the first practice turn, before any English example or exercise.");
    expect(text).toContain("Praise only by naming what the learner actually said and what it accomplished.");
    expect(text).toContain("do not praise mere repetition");
    expect(text).toContain("The scene itself is the strongest praise");
    expect(text).toContain("Keep praise to a few words");
    expect(text).toContain("usually under 25 spoken words");
    expect(text).toContain("Let the learner speak more than you");
    expect(text).toContain("Deepen the exchange before naturally bringing in the next assigned target");
    expect(text).toContain("Never score immediate repetition of a model utterance, even if correct.");
    expect(text).toContain("Keep assessment tool calls, tool syntax and scores out of spoken text.");
    expect(text).toContain("Never require inventing a scenario");
    expect(text).toContain("CLOSING: a brief direct quiz");
    expect(text).toContain("During the activity");
    expect(text).toContain("0 (assessable attempt incorrect)");
    expect(lessonInstruction(p,false)).not.toContain("SUCCESS-ORIENTED");
    expect(successSceneInstruction({...p,language:"yi"})).toBe("");
    expect(successSceneInstruction(plan([]))).toBe("");
  });
  it("turns greetings and please into a concrete exchange rather than a word list", () => {
    const text = successSceneInstruction(plan(["hello", "goodbye", "please"].map(w => target(w))));
    expect(text).toContain("play a shopkeeper");
    expect(text).toContain('NEVER make the learner recite "Hello, goodbye, please"');
    expect(text).toContain("The scene is the lesson");
    expect(text).toContain("without drilling their meanings");
    expect(text).toContain("reserve it for a natural break after a completed exchange");
  });
  it("keeps review inside the phone scene without changing web recall", () => {
    const p = { ...plan([target("coffee"), target("water")]), review_vocabulary_ids: ["coffee"] };
    const text = lessonInstruction(p, true);
    expect(text).toContain('REVIEW FROM PRIOR LESSONS (IDs, not proof of mastery): ["coffee"]');
    expect(text).toContain("elicit previously practiced words from memory inside the scene, not as a separate opening drill");
    expect(text).not.toContain("At the start of practice, naturally elicit");
    expect(lessonInstruction(p, false)).toContain("At the start of practice, naturally elicit");
  });
});
