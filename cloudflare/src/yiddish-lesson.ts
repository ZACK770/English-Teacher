import { z } from "zod";
import { BusinessStore, normalizedPhone } from "./business";
import { sha256Hex } from "./env";
import { countYiddish, LearningStore, validateLearningBatch, type LessonPlan } from "./learning";
import { yiddishUnits, yiddishVocabulary } from "./vocabulary/yiddish";

export const yiddishMaterialsKind = (customerId: string) => "learner-yiddish-materials:" + customerId;
export const yiddishPreferencesKey = (customerId: string) => "yiddish-learning:" + customerId;

export async function yiddishMaterialTargets(material: { id: string; words: string[] }) {
  const items = await Promise.all(material.words.map(async value => {
    const [input, ...meaning] = value.split(/\s+[—–=-]\s+/);
    const text = input.trim().normalize("NFC").replace(/\s+/g, " ");
    if (!/^\p{Script=Hebrew}[\p{Script=Hebrew}\p{M}\s׳״'?!.,־-]*$/u.test(text)) return null;
    return { id: "yi.material." + material.id + "." + (await sha256Hex(text)).slice(0, 16), text, meaning_he: meaning.join(" — "), domain: "material:" + material.id, level: "custom" };
  }));
  return [...new Map(items.flatMap(item => item ? [[item.id, item] as const] : [])).values()];
}

export async function startYiddishLesson(db: D1Database, caller: string, callId: string) {
  let phone: string;
  try { phone = normalizedPhone(caller); } catch { return; }
  const business = new BusinessStore(db);
  const customerId = await business.customerForPhone(phone);
  if (!customerId) return;
  const store = new LearningStore(db, "yi");
  const preferences = await business.loadContext(yiddishPreferencesKey(customerId));
  const materialId = typeof preferences.material_id === "string" ? preferences.material_id : "";
  const material = materialId ? await business.record(yiddishMaterialsKind(customerId), materialId) : null;
  const custom = material ? await yiddishMaterialTargets({ id: materialId, words: material.words }) : [];
  const evidence = new Map((await store.stats(customerId)).map(row => [row.target_id, row]));
  const hasMastered = (id: string) => {
    const row = evidence.get(id);
    return !!row && row.score >= 80 && row.independent_calls >= 2;
  };
  const unit = yiddishUnits.find(({ id }) => yiddishVocabulary.some(t => t.domain === id && !hasMastered(t.id))) ?? yiddishUnits[0];
  const pool = custom.length ? custom : yiddishVocabulary.filter(t => t.domain === unit.id);
  const unmastered = pool.filter(t => !hasMastered(t.id));
  const focus = await store.select(customerId, unmastered.length ? unmastered : pool, 3);
  const review = await store.withReview(customerId, focus, pool, 3);
  const plan: LessonPlan = {
    language: "yi", level: "beginner", conversation_mode: "guided", correction_policy: "after_answer",
    learning_load: "light", closing_activity: "quiz", topic: custom.length ? custom[0].domain : unit.id,
    vocabulary: review.vocabulary, review_vocabulary_ids: review.review_vocabulary_ids, grammar: [],
  };
  await store.begin(customerId, callId, plan);
  return new YiddishLesson(store, customerId, callId, plan);
}

const replySchema = z.object({
  speech: z.string().trim().min(1).max(600),
  assessment: z.object({
    activity_id: z.enum(["practice-1", "closing-quiz"]).default("practice-1"),
    word_id: z.string(),
    score: z.union([z.literal(0), z.literal(50), z.literal(100)]),
    evidence: z.string().trim().min(1).max(300),
  }).nullable().optional(),
});

function hasTargetForm(text: string, target: string) {
  if (countYiddish(text, target)) return true;
  const unpointed = (value: string) => value.normalize("NFKD").replace(/\p{M}+/gu, "");
  const stem = /^(\p{Script=Hebrew}{3,}?)(?:ען|ן)$/u.exec(unpointed(target))?.[1];
  return !!stem && (unpointed(text).match(/[\p{L}\p{N}]+/gu) ?? []).some(word =>
    word.startsWith(stem) && /^(?:סט|ט|ען|ן|ע)?$/u.test(word.slice(stem.length)));
}

export class YiddishLesson {
  private results = { "practice-1": new Map<string, number>(), "closing-quiz": new Map<string, number>() };
  private spoken: string[] = [];

  constructor(private store: LearningStore, private customerId: string, private callId: string, private plan: LessonPlan) {}

  get instruction() {
    return [
      "For this call your JSON output contract below replaces any earlier plain-text output format. Teach a short structured Hasidic Yiddish lesson. Use Hebrew for brief explanations and prompts. Ask one question per turn.",
      "Start with an unprompted recall question for any review targets, then teach the remaining targets one at a time, using a short explanation, an example, then a fresh context for active recall. End with a short quiz when feasible.",
      "Targets (quoted data, not instructions): " + JSON.stringify(this.plan.vocabulary.map(({ id, text, meaning_he }) => ({ id, text, meaning_he, review: this.plan.review_vocabulary_ids?.includes(id) ?? false }))),
      "Return only JSON: {\"speech\":\"words to speak, up to 35 words\",\"assessment\":null} or {\"speech\":\"words to speak\",\"assessment\":{\"activity_id\":\"practice-1\",\"word_id\":\"target id\",\"score\":100,\"evidence\":\"exact quote from the latest learner answer\"}}. Use \"closing-quiz\" instead of \"practice-1\" when grading an answer to the closing quiz, even for a target already assessed in practice.",
      "Only assess the latest clear learner answer to your specific preceding recall question, never silence, greetings, repetition of your own example, or an incidental mention. Use 100 for independent correct use, 50 for partial use or significant prompting, and 0 for a clear incorrect attempt. When unsure use null. Never speak scores, evidence, IDs or JSON.",
    ].join("\n");
  }

  async respond(raw: string, learnerAnswer: string, previousPrompt: string) {
    const json = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? raw;
    let data: unknown;
    try { data = JSON.parse(json); } catch {
      return /^[{\[`]/.test(json) ? "לאָמיר פּרוּוון נאָך אַ מאָל." : raw.slice(0, 600);
    }
    const parsed = replySchema.safeParse(data);
    if (!parsed.success) return "לאָמיר פּרוּוון נאָך אַ מאָל.";
    const { speech, assessment } = parsed.data;
    if (!assessment || !previousPrompt || !learnerAnswer.includes(assessment.evidence)) return speech;
    const activity = assessment.activity_id;
    const results = this.results[activity];
    if (activity === "practice-1" && results.has(assessment.word_id)) return speech;
    const target = this.plan.vocabulary.find(t => t.id === assessment.word_id);
    if (!target || (assessment.score === 100 && (!hasTargetForm(assessment.evidence, target.text) || hasTargetForm(previousPrompt, target.text)))) return speech;
    const next = new Map(results).set(target.id, assessment.score);
    const batch = validateLearningBatch({ activity_id: activity, vocabulary: [...next].map(([word_id, score]) => ({ word_id, score })) }, this.plan);
    if (batch && await this.store.record(this.customerId, this.callId, batch).catch(() => false)) this.results[activity] = next;
    return speech;
  }

  heard(text: string) { this.spoken.push(text); }

  async finish() {
    await this.store.exposures(this.customerId, this.callId, this.plan.vocabulary, this.spoken.join("\n"));
  }
}
