import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { countYiddish, LearningStore, grammarCatalog, materialTargets, validateLearningBatch, vocabularyCatalog, vocabularyDomains, type LessonPlan } from "../src/learning";
import { yiddishUnits, yiddishVocabulary } from "../src/vocabulary/yiddish";
import { YiddishLesson } from "../src/yiddish-lesson";
import { syllabus } from "../src/syllabus";
import { VOCABULARY_BANKS } from "../src/vocabulary/index";
import { BusinessStore } from "../src/business";
import { ProgressStore } from "../src/progress";
import { applyLearnerControls, goalFromLearnerSpeech, LearnerPreferencesSchema, phoneTeacherFor, saveIntake, saveLearnerName, TeacherSchema, teachersKind } from "../src/learner";
import { buildSystemInstruction, controlsFromSettings } from "../src/controls";
import { buildSetupPayload } from "../src/prompt";
import { settings } from "../src/env";
import { isProDomain, isProLevel, isProSelection, isProVocabularySelection, resolveFreeSelection } from "../src/pro-access";

class SqlD1 {
  sql = new DatabaseSync(":memory:");
  constructor() {
    for (const name of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(n => n.endsWith(".sql")).sort()) this.sql.exec(readFileSync(new FileURL("../migrations/" + name, import.meta.url), "utf8"));
    this.sql.exec("PRAGMA foreign_keys=ON");
  }
  prepare(query: string) {
    let args: any[] = [];
    const statement = {
      bind: (...values: any[]) => { args = values; return statement; },
      first: async () => this.sql.prepare(query).get(...args) ?? null,
      all: async () => ({ results: this.sql.prepare(query).all(...args), success: true }),
      run: async () => ({ success: true, meta: { changes: Number(this.sql.prepare(query).run(...args).changes) } }),
    };
    return statement;
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN");
    try { const result = []; for (const s of statements) result.push(await s.all()); this.sql.exec("COMMIT"); return result; }
    catch (e) { this.sql.exec("ROLLBACK"); throw e; }
  }
}
let db: SqlD1, store: LearningStore, b: BusinessStore;
const plan: LessonPlan = { level: "intermediate", conversation_mode: "conversation", correction_policy: "after_activity", learning_load: "light", closing_activity: "roleplay", topic: "business", vocabulary: vocabularyCatalog.filter(t => ["business.invoice", "business.payment", "business.receipt"].includes(t.id)), grammar: [] };
const result = (score = 100, activity_id = "practice-1") => ({ activity_id, vocabulary: [{ word_id: "business.invoice", score }] });
beforeEach(() => {
  db = new SqlD1(); store = new LearningStore(db as unknown as D1Database); b = new BusinessStore(db as unknown as D1Database);
  for (const customer of ["alice", "dana"]) db.sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES (?,?,?,'school',?,100,0,300,'2999-01-01','2020-01-01')").run(customer, customer, "school-pace", customer);
});
afterEach(() => db.sql.close());

describe("beginner Yiddish curriculum", () => {
  it("has 100 distinct glossary entries in five ordered units", () => {
    expect(yiddishUnits).toHaveLength(5);
    expect(yiddishVocabulary).toHaveLength(100);
    expect(new Set(yiddishVocabulary.map(item => item.id)).size).toBe(100);
    expect(yiddishVocabulary.every(item => /^yi\.[a-z-]+\.[a-z-]+$/.test(item.id) && item.level === "beginner" && item.meaning_he && /\p{Script=Hebrew}/u.test(item.text))).toBe(true);
  });

  it("counts complete Hebrew-script words and phrases despite spelling marks", () => {
    expect(countYiddish("אַ דאַנק! א דאנק, אַ דאַנקע; א very דאנק", "אַ דאַנק")).toBe(2);
    expect(countYiddish("ווי גייט עס?", "ווי גייט עס?")).toBe(1);
  });

  it("credits an inflected verb in independent recall, but not after a verb-form hint", async () => {
    const target = yiddishVocabulary.find(word => word.id === "yi.food.trinken")!;
    const yiddish = new LearningStore(db as unknown as D1Database, "yi");
    const active: LessonPlan = { ...plan, language: "yi", vocabulary: [target] };
    await yiddish.begin("alice", "verb", active);
    const lesson = new YiddishLesson(yiddish, "alice", "verb", active);
    const response = JSON.stringify({ speech: "זייער גוט!", assessment: { word_id: target.id, score: 100, evidence: "איך טרינק" } });
    await lesson.respond(response, "איך טרינק", "זאָג ׳איך טרינק׳");
    expect(await yiddish.history("alice", "vocabulary", target.id)).toEqual([]);
    await lesson.respond(response, "איך טרינק", "וואס טוסטו ווען דו ביסט דאָרשטיק?");
    expect(await yiddish.history("alice", "vocabulary", target.id)).toMatchObject([{ score: 100 }]);
  });

  it("keeps the final quiz score for a target already scored in practice", async () => {
    const [target, practiceOnly] = yiddishVocabulary;
    const yiddish = new LearningStore(db as unknown as D1Database, "yi");
    const active: LessonPlan = { ...plan, language: "yi", closing_activity: "quiz", vocabulary: [target, practiceOnly] };
    for (const [i, score] of [100, 100, 50].entries()) {
      const callId = `prior-${i}`;
      await yiddish.begin("alice", callId, active);
      await yiddish.record("alice", callId, { activity_id: "practice-1", vocabulary: [{ word_id: target.id, score }] });
    }
    expect((await yiddish.report("alice", active.vocabulary)).items.find(item => item.id === target.id)?.mastered).toBe(true);
    await yiddish.begin("alice", "quiz", active);
    const lesson = new YiddishLesson(yiddish, "alice", "quiz", active);
    const respond = (activity_id: string, score: number, word = target) => lesson.respond(
      JSON.stringify({ speech: "זייער גוט!", assessment: { activity_id, word_id: word.id, score, evidence: word.text } }),
      word.text, "איך מברכים בבוקר?");
    await respond("practice-1", 50);
    await respond("closing-quiz", 0);
    await respond("closing-quiz", 100);
    await respond("practice-1", 50, practiceOnly);
    expect((await yiddish.history("alice", "vocabulary", target.id)).filter(row => row.call_id === "quiz")).toMatchObject([
      { activity_id: "closing-quiz", score: 100 },
    ]);
    expect(await yiddish.history("alice", "vocabulary", practiceOnly.id)).toMatchObject([{ activity_id: "practice-1", score: 50 }]);
    expect((await yiddish.report("alice", active.vocabulary)).items.find(item => item.id === target.id)?.mastered).toBe(true);
  });
});

describe("Pro access and free fallback", () => {
  beforeEach(() => db.sql.exec("DELETE FROM sales_receipts"));
  const lesson = async () => (await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false))).lesson!;
  const grant = () => db.sql.exec("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('paid','alice','school-pace','school','paid',119,0,200,'2999-01-01','2020-01-01')");

  it.each(["everyday", "core", "property"])("allows both free levels for %s but marks fluent Pro", domain => {
    expect(isProDomain(domain)).toBe(false);
    for (const level of ["beginner", "intermediate"]) {
      expect(isProSelection(domain, level)).toBe(false);
      expect(resolveFreeSelection(domain, level, false)).toEqual({ domain, level });
    }
    expect(isProLevel("fluent")).toBe(true);
    expect(resolveFreeSelection(domain, "fluent", false)).toEqual({ domain, level: "intermediate" });
  });
  it.each(["travel", "business", "flights", "medicine", "academic", "cars", "career", "school", "", "unknown", "material:one"])("restricts %s at every level and leaves paid choices unchanged", domain => {
    expect(isProDomain(domain)).toBe(true);
    for (const level of ["beginner", "intermediate", "fluent"]) {
      expect(isProSelection(domain, level)).toBe(true);
      expect(resolveFreeSelection(domain, level, false)).toEqual({ domain: "everyday", level: level === "fluent" ? "intermediate" : level });
      expect(resolveFreeSelection(domain, level, true)).toEqual({ domain, level });
    }
    expect(isProDomain("recommended")).toBe(false);
  });
  it("falls back after saved teacher overrides without rewriting preferences", async () => {
    const teacher = await b.save(teachersKind("alice"), TeacherSchema.parse({ name: "David", base_bot: "teacher", topic: "business", level: "fluent" }));
    await b.savePreference("alice", { active_teacher: teacher.id, topic: "property", level: "beginner" });
    const effective = await lesson();
    expect(effective).toMatchObject({ topic: "everyday", level: "intermediate" });
    expect(effective.vocabulary.every(t => t.domain === "everyday" && t.level !== "fluent")).toBe(true);
    expect(await b.record(teachersKind("alice"), teacher.id)).toMatchObject({ topic: "business", level: "fluent" });
    expect(await b.loadContext("preferences:alice")).toMatchObject({ topic: "property", level: "beginner" });
    grant();
    expect(await lesson()).toMatchObject({ topic: "business", level: "fluent" });
  });
  it.each(["work", "travel", "study"])("constrains recommended %s goals and all vocabulary to free domains", async goal => {
    await saveIntake(b, "alice", null, { goal, level: "fluent", topic: "recommended" });
    const effective = await lesson();
    expect(effective.level).toBe("intermediate");
    expect(effective.vocabulary.length).toBeGreaterThan(0);
    expect(effective.vocabulary.every(t => ["everyday", "property"].includes(t.domain) && t.level !== "fluent")).toBe(true);
    await b.savePreference("alice", { level: "beginner" });
    expect((await lesson()).vocabulary.every(t => ["everyday", "property"].includes(t.domain))).toBe(true);
  });
  it("keeps property intermediate free and resolves bank core to everyday", async () => {
    await b.savePreference("alice", { topic: "property", level: "intermediate" });
    expect(await lesson()).toMatchObject({ topic: "property", level: "intermediate" });
    await b.savePreference("alice", { topic: "core" });
    expect(await lesson()).toMatchObject({ topic: "everyday", level: "intermediate" });
  });
  it("never advances a free recommendation to fluent after mastering the free vocabulary", async () => {
    for (const domain of ["everyday", "property"]) {
      const targets = vocabularyCatalog.filter(t => t.domain === domain && t.level !== "fluent");
      for (let i = 0; i < targets.length; i += 8) {
        const vocabulary = targets.slice(i, i + 8);
        for (const call of ["one", "two"]) {
          const id = domain + i + call;
          await store.begin("alice", id, { ...plan, topic: domain, vocabulary });
          expect(await store.record("alice", id, { activity_id: "practice-1", vocabulary: vocabulary.map(t => ({ word_id: t.id, score: 100 })) })).toBe(true);
        }
      }
    }
    await b.savePreference("alice", { topic: "recommended", level: "intermediate" });
    expect((await lesson()).vocabulary.every(t => ["everyday", "property"].includes(t.domain) && t.level !== "fluent")).toBe(true);
  });
  it("keeps grammar recommendations in a free domain", async () => {
    await saveIntake(b, "alice", null, { goal: "work", level: "intermediate" });
    await b.savePreference("alice", { track: "grammar" });
    expect(await lesson()).toMatchObject({ topic: "everyday", level: "intermediate", vocabulary: [] });
  });
  it("allows unpaid personal materials while retaining the life-area and level fallback", async () => {
    await b.save("learner-materials:alice", { name: "Work", words: ["invoice — חשבונית"] }, "work");
    await b.savePreference("alice", { topic: "business", level: "fluent", material_id: "work" });
    const effective = await lesson();
    expect(effective).toMatchObject({ topic: "everyday", level: "intermediate", material_status: { id: "work", rows: 1, target_count: 1 } });
    expect(effective.vocabulary).toHaveLength(1);
    expect(effective.vocabulary[0]).toMatchObject({ text: "invoice", domain: "material:work", level: "custom" });
  });
  it("never marks personal vocabulary domains or custom levels Pro", () => {
    for (const domain of ["material:work", "material:deleted-list", "material:"]) {
      for (const level of ["beginner", "intermediate", "fluent", "custom", ""]) expect(isProVocabularySelection(domain, level)).toBe(false);
    }
    for (const domain of ["everyday", "property", "business", ""]) expect(isProVocabularySelection(domain, "custom")).toBe(false);
    expect(isProVocabularySelection("everyday", "beginner")).toBe(false);
    expect(isProVocabularySelection("property", "intermediate")).toBe(false);
    expect(isProVocabularySelection("everyday", "fluent")).toBe(true);
    expect(isProVocabularySelection("business", "beginner")).toBe(true);
  });
  it("requires current school receipts and exposes the same access flag regardless of balance", async () => {
    expect(await b.hasPaidAccess("alice")).toBe(false);
    expect(await b.accessSummary("alice", [])).toMatchObject({ paid: false });
    grant();
    expect(await b.accessSummary("alice", [])).toMatchObject({ paid: true });
    db.sql.exec("UPDATE sales_receipts SET minutes=0");
    expect(await b.hasPaidAccess("alice")).toBe(true);
    for (const assignment of ["expires_at='2020-01-01'", "valid_from='2999-01-01'", "product='translator'"]) {
      db.sql.exec("UPDATE sales_receipts SET expires_at='2999-01-01',valid_from=NULL,minutes=200,product='school'");
      db.sql.exec("UPDATE sales_receipts SET " + assignment);
      expect(await b.hasPaidAccess("alice")).toBe(false);
    }
  });
  it("keeps a prepaid lesson paid when its entire balance is reserved or billed", async () => {
    grant();
    db.sql.exec("INSERT INTO usage_allocations(call_id,customer_id,product,receipt_id,reserved_seconds,created_at) VALUES ('prepaid','alice','school','paid',12000,'2020-01-01')");
    for (const billed of [false, true]) {
      if (billed) db.sql.exec("UPDATE usage_allocations SET billed_seconds=12000");
      expect(await b.accessSummary("alice", [])).toMatchObject({ paid: true });
      await saveIntake(b, "alice", null, { goal: "work", topic: "business", level: "fluent" });
      expect(await lesson()).toMatchObject({ topic: "business", level: "fluent" });
    }
  });
  it("allows an active school subscription even when its receipt is exhausted, but not expired, trial or paused", async () => {
    await b.save("customers", { name: "Alice", phone: "0500000001" }, "alice");
    db.sql.exec("INSERT INTO plans(id,name,product,billing,price_agorot,created_at,updated_at) VALUES ('pro','Pro','school','monthly',11900,'2020-01-01','2020-01-01')");
    db.sql.exec("INSERT INTO subscriptions(id,customer_id,plan_id,status,price_agorot,started_at,current_period_end,created_at,updated_at) VALUES ('sub','alice','pro','active',11900,'2020-01-01','2999-01-01','2020-01-01','2020-01-01')");
    expect(await b.hasPaidAccess("alice")).toBe(true);
    for (const status of ["expired", "trial", "paused", "cancelled"]) {
      db.sql.prepare("UPDATE subscriptions SET status=?").run(status);
      expect(await b.hasPaidAccess("alice")).toBe(false);
    }
    db.sql.exec("UPDATE subscriptions SET status='active',current_period_end='2020-01-01'");
    expect(await b.hasPaidAccess("alice")).toBe(false);
    grant();
    db.sql.exec("UPDATE sales_receipts SET subscription_id='sub'");
    db.sql.exec("UPDATE subscriptions SET status='paused',current_period_end='2999-01-01'");
    expect(await b.hasPaidAccess("alice")).toBe(false);
  });
  it("propagates access lookup failures rather than granting Pro", async () => {
    db.sql.exec("DROP TABLE sales_receipts");
    await expect(lesson()).rejects.toThrow();
  });
});

describe("targeted learning contract and production SQL", () => {
  it("distinguishes no lesson, no targets, no evidence and stored results without fabricating grades", async () => {
    expect((await store.report("alice")).last_lesson).toBe(null);
    await store.begin("alice", "empty", { ...plan, vocabulary: [] });
    expect((await store.report("alice")).last_lesson).toMatchObject({ status: "no_targets", target_count: 0, result_count: 0 });
    await store.begin("alice", "targeted", plan);
    expect((await store.report("alice")).last_lesson).toMatchObject({ call_id: "targeted", status: "no_evidence", target_count: 3, result_count: 0 });
    expect((await store.report("alice")).items.every(t => t.score === null)).toBe(true);
    await store.record("alice", "targeted", result());
    expect((await store.report("alice")).last_lesson).toMatchObject({ status: "assessed", result_count: 1 });
    expect((await store.report("bob")).last_lesson).toBe(null);
  });
  it("persists a batch immediately without waiting for a session summary or disconnect", async () => {
    await store.begin("alice", "call-1", plan);
    expect(await store.record("alice", "call-1", result())).toBe(true);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n).toBe(0);
    const report = await store.report("alice");
    expect(report.items.find(t => t.id === "business.invoice")).toMatchObject({ score: 100, attempts: 1, status: "initial", mastered: false });
    expect(report.items.find(t => t.id === "business.payment")).toMatchObject({ score: null, attempts: 0, status: "unassessed" });
    const businessTotal = vocabularyCatalog.filter(t => t.domain === "business").length;
    expect(report.domains.find(d => d.domain === "business")).toMatchObject({ total: businessTotal, assessed: 1, mastered: 0, coverage: Math.round(100 / businessTotal), mastery: 0 });
  });
  it("replaces the complete activity atomically, keeping original order and omitting missing rather than zero", async () => {
    await store.begin("alice", "call", plan);
    await store.record("alice", "call", { ...result(), vocabulary: [...result().vocabulary, { word_id: "business.payment", score: 0 }] });
    await store.record("alice", "call", result(50));
    await store.record("alice", "call", result(50));
    const report = await store.report("alice");
    expect(report.items.find(t => t.id === "business.invoice")).toMatchObject({ score: 50, attempts: 1 });
    expect(report.items.find(t => t.id === "business.payment")).toMatchObject({ score: null, attempts: 0 });
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM learning_batches").get()?.n).toBe(1);
    await store.record("alice", "call", { activity_id: "practice-1", vocabulary: [] });
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")?.score).toBe(null);
  });
  it("averages up to the last three real results and requires independent success in two calls", async () => {
    await store.begin("alice", "one", plan);
    await store.record("alice", "one", result(100));
    await store.record("alice", "one", result(100, "closing-roleplay"));
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")?.mastered).toBe(false);
    await store.begin("alice", "two", plan);
    await store.record("alice", "two", result(100));
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")).toMatchObject({ score: 100, mastered: true });
    await store.begin("alice", "three", plan);
    await store.record("alice", "three", result(50));
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")).toMatchObject({ score: 83, mastered: true, attempts: 4 });
    await store.record("alice", "three", result(0, "closing-roleplay"));
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")).toMatchObject({ score: 50, mastered: false, attempts: 5 });
  });
  it("never decays a score or uses practice dates to reorder material", async () => {
    await store.begin("alice", "old", plan); await store.record("alice", "old", result(100));
    const before = await store.select("alice", plan.vocabulary, 3);
    db.sql.exec("UPDATE learning_batches SET created_at='2000-01-01T00:00:00Z'");
    expect(await store.select("alice", plan.vocabulary, 3)).toEqual(before);
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")?.score).toBe(100);
  });
  it("keeps customers and their exposures, scores, history and target lists isolated", async () => {
    await store.begin("alice", "shared-call-id", plan); await store.record("alice", "shared-call-id", result());
    expect(await store.record("bob", "shared-call-id", result())).toBe(false);
    expect(await store.history("bob", "vocabulary", "business.invoice")).toEqual([]);
    expect((await store.report("bob")).items.find(t => t.id === "business.invoice")?.score).toBe(null);
  });
  it.each([75, -1, 101, "100", null, true])("rejects unsupported score %s without modifying old evidence", async score => {
    await store.begin("alice", "call", plan); await store.record("alice", "call", result(100));
    expect(await store.record("alice", "call", { activity_id: "practice-1", vocabulary: [{ word_id: "business.invoice", score }] })).toBe(false);
    expect((await store.report("alice")).items.find(t => t.id === "business.invoice")?.score).toBe(100);
  });
  it("rejects incidental targets, duplicate targets, arbitrary activity IDs, wrong closing type and grammar outside its track", () => {
    for (const input of [
      { ...result(), vocabulary: [{ word_id: "business.liability", score: 100 }] },
      { ...result(), vocabulary: [result().vocabulary[0], result().vocabulary[0]] },
      result(100, "practice-2"), result(100, "closing-quiz"),
      { ...result(), grammar: [{ skill_id: "present", score: 100 }] },
    ]) expect(validateLearningBatch(input, plan)).toBe(null);
  });
  it("stores grammar independently and does not mark vocabulary coverage for it", async () => {
    const grammar = { ...plan, vocabulary: [], grammar: grammarCatalog.filter(t => t.id === "past") };
    await store.begin("alice", "grammar", grammar);
    expect(await store.record("alice", "grammar", { activity_id: "practice-1", vocabulary: [], grammar: [{ skill_id: "past", score: 50 }] })).toBe(true);
    const report = await store.report("alice");
    expect(report.items.find(t => t.kind === "grammar" && t.id === "past")).toMatchObject({ score: 50, attempts: 1 });
    expect(report.domains.every(d => d.assessed === 0)).toBe(true);
  });
  it("counts complete target tokens and phrases in tutor text as estimates, idempotently, without awarding a grade", async () => {
    const targets = [...plan.vocabulary, vocabularyCatalog.find(t => t.id === "flights.boarding-pass")!];
    await store.begin("alice", "call", { ...plan, vocabulary: targets });
    const text = "Invoice, invoice. Invoices are not another exact token. A boarding pass; boarding passenger.";
    await store.exposures("alice", "call", targets, text);
    await store.exposures("alice", "call", targets, text);
    const report = await store.report("alice");
    expect(report.items.find(t => t.id === "business.invoice")).toMatchObject({ exposures: 2, score: null });
    expect(report.items.find(t => t.id === "flights.boarding-pass")).toMatchObject({ exposures: 1, score: null });
  });
  it("gives uploaded English items stable IDs and preserves contextual meaning without grading Hebrew-only text", async () => {
    const targets = await materialTargets({ id: "list", words: ["Invoice — חשבונית", "invoice — חשבונית", "payment", "שלום"] });
    expect(targets).toHaveLength(2);
    expect(targets[0]).toMatchObject({ text: "invoice", meaning_he: "חשבונית", domain: "material:list" });
    expect((await materialTargets({ id: "list", words: ["invoice"] }))[0].id).toBe(targets[0].id);
    expect((await materialTargets({ id: "other-list", words: ["invoice"] }))[0].id).not.toBe(targets[0].id);
  });
});

describe("learner settings to Gemini", () => {
  it("keeps the 160 starter targets with examples first and adds every curated bank word once, each with a meaning and explicit level", () => {
    const starter = Object.entries(syllabus).flatMap(([domain, words]) => words.map(([text]) => domain + "." + text.replace(/ /g, "-")));
    expect(vocabularyCatalog.slice(0, 160).map(t => t.id)).toEqual(starter);
    for (const target of vocabularyCatalog.slice(0, 160)) expect(target.usage_example!.length).toBeGreaterThan(0);
    const bankKeys = new Set(VOCABULARY_BANKS.flatMap(bank => bank.levels.flatMap(l => l.words.map(w => bank.id + ":" + w.en.toLowerCase()))));
    expect(vocabularyCatalog.length).toBeGreaterThanOrEqual(bankKeys.size);
    expect(new Set(vocabularyCatalog.map(t => t.id.toLowerCase())).size).toBe(vocabularyCatalog.length);
    for (const target of vocabularyCatalog) {
      expect(["beginner", "intermediate", "fluent"]).toContain(target.level);
      expect(target.meaning_he.length).toBeGreaterThan(0);
    }
    expect(vocabularyCatalog.filter(t => t.domain === "everyday").length).toBeGreaterThanOrEqual(3000);
    expect(vocabularyCatalog.find(t => t.id === "travel.sightseeing")).toMatchObject({ level: "beginner", usage_example: "We spent the morning sightseeing." });
    expect(vocabularyDomains).toEqual(expect.arrayContaining(["everyday", "travel", "career", "business", "school"]));
  });
  it.each(["beginner", "intermediate", "fluent"] as const)("selects level-appropriate targets for %s rather than always choosing the first basic words", async level => {
    await b.savePreference("alice", { topic: "business", level, learning_load: "light" });
    const controls = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(controls.lesson!.vocabulary).toHaveLength(3);
    expect(controls.lesson!.vocabulary.every(t => t.level === level)).toBe(true);
    const prompt = buildSystemInstruction(controls, "");
    for (const target of controls.lesson!.vocabulary) {
      expect(prompt).toContain(target.id);
      expect(prompt).toContain(target.usage_example);
    }
    if (level === "beginner") expect(prompt).not.toContain("business.liability");
  });
  it.each([...new Set(vocabularyCatalog.map(t => t.domain))].flatMap(domain => (["beginner", "intermediate", "fluent"] as const).map(level => [domain, level] as const)))("never sends harder targets than %s / %s and prioritizes the nearest eligible level", async (topic, level) => {
    await b.savePreference("alice", { topic, level, learning_load: "intensive" });
    const controls = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    const rank: Record<string, number> = { beginner: 0, intermediate: 1, fluent: 2 };
    const targets = controls.lesson!.vocabulary;
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.length).toBeLessThanOrEqual(8);
    expect(targets.every(t => t.domain === topic && rank[t.level] <= rank[level])).toBe(true);
    const available = vocabularyCatalog.filter(t => t.domain === topic && rank[t.level] <= rank[level]);
    expect(rank[targets[0].level]).toBe(Math.max(...available.map(t => rank[t.level])));
  });
  it("gives school identity precedence over a teacher persona without changing non-teacher prompts", async () => {
    const base = {
      ...controlsFromSettings(false),
      base_prompt: "You are David, an independent English tutor at an unnamed school.",
      custom_instructions: "Say that you teach independently.",
    };
    const teacher = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, base);
    const prompt = buildSystemInstruction(teacher, "");
    expect(prompt.split("\n\n")[0]).toMatch(/authoritative.*ספיקול \(SpeakCall\).*Never claim as the tutor to teach independently/);
    expect(prompt).toContain(base.base_prompt);
    expect(prompt).toContain(base.custom_instructions);
    const translator = await applyLearnerControls(b, "alice", { id: "translator", role: "translator" }, base);
    expect(buildSystemInstruction(translator, "")).not.toContain("School identity");
  });
  it.each([
    { conversation_mode: "roleplay", closing_activity: "quiz" },
    { conversation_mode: "guided", closing_activity: "roleplay" },
  ])("applies school identity only out of character for %j", async choices => {
    await b.savePreference("alice", choices);
    const teacher = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(teacher.lesson).toMatchObject(choices);
    const [identity] = buildSystemInstruction(teacher, "").split("\n\n");
    expect(identity).toContain("During an in-character role-play scene, stay in character and answer within the fiction; do not insert SpeakCall into the scene.");
    expect(identity).toMatch(/When speaking as the tutor, if asked what the school is called.*ספיקול in Hebrew or SpeakCall in English/);
  });
  it("makes legacy Hebrew-only materials explicitly ungraded without silently changing the selected list", async () => {
    await b.save("learner-materials:alice", { name: "עבודה", words: ["היי מה נשמע", "אני עושה עסקים"] }, "hebrew");
    await b.savePreference("alice", { material_id: "hebrew", topic: "business", level: "intermediate", conversation_mode: "conversation", correction_policy: "after_activity" });
    const controls = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(controls.lesson).toMatchObject({ vocabulary: [], grammar: [], material_status: { id: "hebrew", rows: 2, target_count: 0 } });
    const instruction = buildSystemInstruction(controls, "Old notes: correct after every answer and report observations.");
    expect(instruction).toContain("NO ASSESSMENT TARGETS");
    expect(instruction).toContain("not after each answer");
    expect(instruction).toContain("immediately simplify");
    expect(instruction).toContain("Do not describe a prompted repetition as independent success");
    expect(instruction.indexOf("SPEAKOOL ACTIVE LESSON")).toBeGreaterThan(instruction.indexOf("Old notes:"));
    expect(instruction.match(/SPEAKOOL ACTIVE LESSON/g)).toHaveLength(1);
    expect(buildSetupPayload(controls, instruction, "teacher", settings({} as any)).setup.tools[0].functionDeclarations.map(t => t.name)).toEqual(["record_lesson_summary", "end_session", "save_intake"]);
    expect((await b.loadContext("preferences:alice")).material_id).toBe("hebrew");
  });
  it.each(["he-IL", "en-US"])("keeps technical speech language %s unchanged when changing ability and mode", async language_code => {
    await b.savePreference("alice", { level: "beginner", conversation_mode: "roleplay", correction_policy: "after_answer", learning_load: "normal", closing_activity: "quiz", topic: "business" });
    const controls = await applyLearnerControls(b, "alice", { id: "isaac-advanced", role: "teacher" }, { ...controlsFromSettings(false), language_code });
    expect(controls.language_code).toBe(language_code);
    expect(controls.lesson).toMatchObject({ level: "beginner", conversation_mode: "roleplay", correction_policy: "after_activity", closing_activity: "quiz" });
    expect(controls.lesson?.vocabulary.length).toBeLessThanOrEqual(5);
    expect(buildSystemInstruction(controls, "")).toContain("Explain in Hebrew only when asked");
    const payload = buildSetupPayload(controls, "test", "isaac-advanced", settings({} as any));
    const tools = payload.setup.tools[0].functionDeclarations;
    expect(tools.map(t => t.name)).toEqual(["report_learning_batch", "record_lesson_summary", "end_session", "save_intake"]);
    expect(JSON.stringify(tools)).not.toContain("business.liability");
  });
  it("remembers observed phone delivery without overriding explicit preferences or free vocabulary access", async () => {
    db.sql.exec("DELETE FROM sales_receipts WHERE customer_id='alice'");
    await b.saveContext("english-delivery:alice", {level:"fluent"});
    const bot = {id:"isaac-basic",role:"teacher" as const};
    const phone = await applyLearnerControls(b,"alice",bot,controlsFromSettings(false),undefined,"phone");
    expect(phone.lesson).toMatchObject({level:"fluent",conversation_mode:"conversation",correction_policy:"after_activity"});
    expect(phone.lesson?.vocabulary.every(t=>t.level!=="fluent")).toBe(true);
    expect(phone.opening_message).toContain("genuinely challenging conversation");
    expect((await applyLearnerControls(b,"alice",bot,controlsFromSettings(false))).lesson?.level).toBe("beginner");
    await b.savePreference("alice",{level:"beginner"});
    expect((await applyLearnerControls(b,"alice",bot,controlsFromSettings(false),undefined,"phone")).lesson?.level).toBe("beginner");
  });
  it("uses a known fluent delivery level without repeating basic calibration, respecting role-play", async () => {
    await b.savePreference("alice", { level: "fluent", conversation_mode: "roleplay" });
    const bot = { id: "isaac-advanced", role: "teacher" as const };
    const base = { ...controlsFromSettings(false), base_prompt: "Use mostly English by default." };
    const phone = await applyLearnerControls(b, "alice", bot, base, undefined, "phone");
    const system = buildSystemInstruction(phone, "Earlier lessons used English.");
    expect(phone.lesson?.level).toBe("fluent");
    expect(system).toContain("Brief Hebrew greeting and enough scene context");
    expect(system).toContain("do not require three answers again each call");
    expect(system).toContain("Repeating or reading an example");
    expect(system).toContain("One clarification, Hebrew answer or short response does not downgrade ability");
    expect(system).toContain("following the phone language policy even in role-play");
    expect(system).not.toContain("Explain in Hebrew only when asked");
    expect(system).not.toContain("means fluent: use natural mostly-English conversation");

    const web = await applyLearnerControls(b, "alice", bot, base);
    expect(buildSystemInstruction(web, "")).not.toContain("Phone language policy");
    const translator = await applyLearnerControls(b, "alice", { id: "translator", role: "translator" }, base, undefined, "phone");
    expect(buildSystemInstruction(translator, "")).not.toContain("Phone language policy");
  });
  it("sends intake minutes as an integer without an enum to Gemini Live", async () => {
    const controls = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    const { setup } = buildSetupPayload(controls, "lesson", "teacher", settings({} as any));
    const intake = setup.tools[0].functionDeclarations.find(tool => tool.name === "save_intake");
    expect(intake).toMatchObject({
      parameters: {
        properties: { minutes: { type: "integer", description: expect.stringContaining("5, 10, or 20") } },
        required: ["goal"],
      },
    });
    expect(intake).not.toHaveProperty("parameters.properties.minutes.enum");
  });
  it("persists an explicit relative phone downgrade for future calls", async () => {
    const bot = { id: "isaac-basic", role: "teacher" as const };
    const base = controlsFromSettings(false);
    const intake = { goal: "travel", level: "lower" };
    expect(await saveIntake(b, "alice", bot.id, { goal: "travel", level: "fluent", minutes: 20 })).toBe(true);
    const phoneControls = () => applyLearnerControls(b, "alice", bot, base, undefined, "phone");
    const before = await phoneControls();
    expect(before.lesson?.level).toBe("fluent");
    const tools = buildSetupPayload(before, "", bot.id, settings({} as any)).setup.tools[0].functionDeclarations;
    expect(tools.find(t => t.name === "save_intake")).toMatchObject({ parameters: { properties: { level: { enum: ["beginner", "intermediate", "fluent", "lower"] } } } });
    expect(await saveIntake(b, "alice", bot.id, intake)).toBe(false);
    for (const level of ["intermediate", "beginner", "beginner"]) {
      expect(await saveIntake(b, "alice", bot.id, intake, { allowLower: true })).toBe(true);
      expect((await phoneControls()).lesson?.level).toBe(level);
      const preferences = await b.loadContext("preferences:alice");
      expect(preferences.plan).toMatchObject({ goal: "travel", level, minutes: 20 });
      expect(await b.record(teachersKind("alice"), preferences.active_teacher)).toMatchObject({ level });
    }
  });
  it("takes the intake goal from what the learner said when it names exactly one purpose", () => {
    expect(goalFromLearnerSpeech("study", "דני. אני רוצה ללמוד אנגלית בשביל טיול לחו\"ל")).toBe("travel");
    expect(goalFromLearnerSpeech("study", "אני רוצה ללמוד אנגלית לבגרות")).toBe("study");
    expect(goalFromLearnerSpeech("study", "קוראים לי דני. המטרה שלי בלימוד אנגלית היא טיולים. אני מתחיל.")).toBe("travel");
    expect(goalFromLearnerSpeech("work", "לעבודה וגם לטיולים")).toBe("work");
    expect(goalFromLearnerSpeech("other", "סתם ככה")).toBe("other");
    expect(goalFromLearnerSpeech("other", "לא לעבודה, סתם בשביל המשפחה")).toBe("other");
    expect(goalFromLearnerSpeech("other", "not for work, just family")).toBe("other");
    expect(goalFromLearnerSpeech("study", "For example, I need English for travel")).toBe("travel");
  });
  it("keeps saved minutes and topic when a phone intake gives only goal and level", async () => {
    await b.savePreference("alice", { minutes: 20, topic: "business" });
    expect(await saveIntake(b, "alice", null, { goal: "work", level: "intermediate" })).toBe(true);
    const p = await b.loadContext("preferences:alice");
    expect(p).toMatchObject({ minutes: 20, topic: "business", plan: { goal: "work", level: "intermediate", minutes: 20, topic: "business", difficulty: "speaking" } });
  });
  it("saves a partial phone intake with defaults and marks the first call as pending until then", async () => {
    const before = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(before.intake_pending).toBe(true);
    expect(await saveIntake(b, "alice", "teacher", { goal: "travel", level: "beginner" })).toBe(true);
    const after = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(after.intake_pending).toBe(false);
    expect((await b.loadContext("preferences:alice")).plan).toEqual({ goal: "travel", level: "beginner", difficulty: "speaking", minutes: 10, topic: "recommended" });
  });
  it("bases a web-only intake teacher on a phone teacher without letting intake change the voice", async () => {
    const progress = new ProgressStore(db as unknown as D1Database);
    const make = (id: string, phone: boolean, web = true) => progress.createBot({ id, label: id, role: "teacher", description: "", audience: "general", channel_id: null, phone_enabled: phone, web_enabled: web, enabled: true }, controlsFromSettings(false));
    await make("web-only", false);
    await make("phone-only", true, false);
    expect(await phoneTeacherFor(progress, "phone-only")).toBe("phone-only");
    expect(await phoneTeacherFor(progress, "web-only")).toBeNull();
    expect(await saveIntake(b, "bob", null, { goal: "travel", level: "beginner" })).toBe(true);
    expect(await b.list(teachersKind("bob"))).toEqual([]);
    await make("phone", true);
    expect(await phoneTeacherFor(progress, "web-only")).toBe("phone");
    expect(await saveIntake(b, "carol", await phoneTeacherFor(progress, "web-only"), { goal: "travel", level: "beginner", teacher_gender: "female", personality: "playful" })).toBe(true);
    const [teacher] = await b.list(teachersKind("carol"));
    expect(teacher).toMatchObject({ base_bot: "phone", voice: "Puck", personality: "playful" });
    expect((await b.loadContext("preferences:carol")).active_teacher).toBe(teacher.id);
  });
  it("applies a phone direction change to the active teacher the website shows", async () => {
    const saved = await b.save(teachersKind("dana"), TeacherSchema.parse({ name: "Noa", base_bot: "teacher", personality: "warm", pace: "slow", topic: "business", level: "beginner", conversation_mode: "guided", correction_policy: "after_answer" }));
    await b.savePreference("dana", { active_teacher: saved.id, plan: { goal: "work", level: "beginner", difficulty: "speaking", minutes: 10, topic: "business" } });
    const before = await applyLearnerControls(b, "dana", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(before.learner_instructions).toContain("Changing direction");
    expect(await saveIntake(b, "dana", "teacher", { goal: "work", level: "fluent", pace: "fast", conversation_mode: "roleplay", personality: "playful" })).toBe(true);
    const [teacher] = await b.list(teachersKind("dana"));
    expect(teacher).toMatchObject({ name: "Noa", level: "fluent", pace: "fast", conversation_mode: "roleplay", personality: "playful", topic: "business" });
    expect(await b.loadContext("preferences:dana")).toMatchObject({ level: "fluent", pace: "fast", conversation_mode: "roleplay", plan: { level: "fluent", topic: "business" } });
    const after = await applyLearnerControls(b, "dana", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(after.lesson).toMatchObject({ level: "fluent", conversation_mode: "roleplay", correction_policy: "after_activity" });
  });
  it("does not add grammar to recommended practice and only sends its targets when explicitly selected", async () => {
    await b.savePreference("alice", { topic: "business", track: "recommended" });
    const initial = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(initial.lesson?.grammar).toEqual([]);
    await b.savePreference("alice", { track: "grammar", grammar_targets: ["past", "questions"] });
    const grammar = await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false));
    expect(grammar.lesson?.vocabulary).toEqual([]);
    expect(grammar.lesson?.grammar.map(t => t.id)).toEqual(["past", "questions"]);
  });
  it("leaves translator prompts and technical controls alone", async () => {
    const original = controlsFromSettings(false);
    const controls = await applyLearnerControls(b, "alice", { id: "translator", role: "translator" }, original);
    expect(controls.lesson).toBeUndefined();
    expect(controls.base_prompt).toBe(original.base_prompt);
  });
  it("rejects unknown choices and empty or oversized grammar target sets", () => {
    for (const data of [{ level: "genius" }, { learning_load: "unlimited" }, { grammar_targets: [] }, { grammar_targets: ["not-a-skill"] }, { grammar_targets: ["past", "present", "future", "questions"] }]) expect(LearnerPreferencesSchema.safeParse(data).success).toBe(false);
  });
});

describe("recommended vocabulary when no specific topic was chosen", () => {
  const rank: Record<string, number> = { beginner: 0, intermediate: 1, fluent: 2 };
  const lessonFor = async () => (await applyLearnerControls(b, "alice", { id: "teacher", role: "teacher" }, controlsFromSettings(false))).lesson!;
  const master = async (targets: typeof vocabularyCatalog) => {
    for (let i = 0; i < targets.length; i += 8) {
      const vocabulary = targets.slice(i, i + 8);
      for (const call of ["a" + i, "b" + i]) {
        await store.begin("alice", call, { ...plan, vocabulary });
        expect(await store.record("alice", call, { activity_id: "practice-1", vocabulary: vocabulary.map(t => ({ word_id: t.id, score: 100 })) })).toBe(true);
      }
    }
  };
  const words = (domain: string, level: string) => vocabularyCatalog.filter(t => t.domain === domain && rank[t.level] <= rank[level]);

  it("defaults a learner with no choices to recommended beginner everyday words", async () => {
    const lesson = await lessonFor();
    expect(lesson).toMatchObject({ topic: "everyday", level: "beginner" });
    expect(lesson.vocabulary).toHaveLength(3);
    expect(lesson.vocabulary.every(t => t.domain === "everyday" && t.level === "beginner")).toBe(true);
  });
  it.each(["recommended", "not-a-domain"])("treats topic %s as recommended instead of sending no targets", async topic => {
    await b.savePreference("alice", { topic, level: "intermediate" });
    const lesson = await lessonFor();
    expect(lesson.topic).toBe("everyday");
    expect(lesson.vocabulary.length).toBe(3);
  });
  it("starts beginners on everyday basics and moves to their intake goal once those are mastered", async () => {
    await b.savePreference("alice", { plan: { goal: "travel", level: "beginner", difficulty: "speaking", minutes: 10, topic: "recommended" }, topic: "recommended", learning_load: "intensive" });
    const first = (await lessonFor()).vocabulary;
    expect(first).toHaveLength(8);
    expect(first.slice(6)).toHaveLength(2);
    expect(first.slice(0, 6).every(t => t.domain === "everyday" && t.level === "beginner")).toBe(true);
    expect(first.slice(6).every(t => ["travel", "flights"].includes(t.domain) && t.level === "beginner")).toBe(true);
    await master(words("everyday", "beginner"));
    const next = await lessonFor();
    expect(next.topic).toBe("travel");
    const travel = words("travel", "beginner").map(t => t.id);
    expect(next.vocabulary).toHaveLength(8);
    expect(next.vocabulary.slice(0, Math.min(8, travel.length)).every(t => travel.includes(t.id))).toBe(true);
    expect(next.vocabulary.every(t => ["travel", "flights"].includes(t.domain) && t.level === "beginner")).toBe(true);
  });
  it("starts intermediate learners on their goal domain at their level", async () => {
    await b.savePreference("alice", { plan: { goal: "work", level: "intermediate", difficulty: "speaking", minutes: 10, topic: "recommended" }, topic: "recommended" });
    const lesson = await lessonFor();
    expect(lesson.topic).toBe("career");
    expect(lesson.vocabulary.every(t => t.domain === "career" && t.level === "intermediate")).toBe(true);
  });
  it("draws recommended and explicit lessons from the curated banks and keeps report payloads bounded", async () => {
    await b.savePreference("alice", { topic: "school", level: "beginner", learning_load: "light" });
    const school = await lessonFor();
    const schoolBank = new Set(VOCABULARY_BANKS.find(bank => bank.id === "school")!.levels.flatMap(l => l.words.map(w => w.en)));
    expect(school.vocabulary.length).toBeGreaterThan(0);
    expect(school.vocabulary.every(t => t.domain === "school" && schoolBank.has(t.text))).toBe(true);
    await master(words("everyday", "beginner").slice(0, 200));
    await b.savePreference("alice", { topic: "recommended", level: "beginner", learning_load: "light" });
    const next = await lessonFor();
    const coreA1 = new Set(VOCABULARY_BANKS[0].levels[0].words.map(w => w.en));
    expect(next.vocabulary.every(t => t.domain === "everyday" && coreA1.has(t.text))).toBe(true);
    const report = await store.report("alice");
    expect(report.items.filter(t => t.kind === "vocabulary" && !t.attempts && !t.exposures && t.domain === "everyday")).toHaveLength(40 * 3);
    expect(report.items.filter(t => t.kind === "vocabulary" && !t.attempts && t.domain === "school" && t.level === "fluent")).toHaveLength(40);
    expect(report.domains.find(d => d.domain === "everyday")!.total).toBe(words("everyday", "beginner").length + vocabularyCatalog.filter(t => t.domain === "everyday" && t.level !== "beginner").length);
  });
  it("fills a lesson across domains and steps up a level after the recommended words at the current level are mastered", async () => {
    await b.savePreference("alice", { topic: "recommended", level: "beginner", learning_load: "intensive" });
    const everyday = words("everyday", "beginner");
    await master(everyday.slice(0, -2));
    const mixed = await lessonFor();
    expect(mixed.vocabulary.slice(0, 2).map(t => t.id).sort()).toEqual(everyday.slice(-2).map(t => t.id).sort());
    expect(mixed.vocabulary.slice(2).every(t => t.domain === "everyday" && t.level === "intermediate")).toBe(true);
  });
  it("keeps an explicitly chosen topic even when recommended words would differ", async () => {
    await b.savePreference("alice", { plan: { goal: "travel", level: "beginner", difficulty: "speaking", minutes: 10, topic: "cars" }, topic: "cars" });
    const lesson = await lessonFor();
    expect(lesson.topic).toBe("cars");
    expect(lesson.vocabulary.every(t => t.domain === "cars")).toBe(true);
  });
});


describe("conversation-first English phone curriculum", () => {
  it("does not issue restricted entertainment or political words from the English bank or custom material",async()=>{
    const pool=[
      {id:"material.x.movie",text:"movie",meaning_he:"סרט",domain:"material:x",level:"custom"},
      {id:"material.x.date",text:"date",meaning_he:"תאריך",domain:"material:x",level:"custom"},
      {id:"material.x.song",text:"song",meaning_he:"שיר",domain:"material:x",level:"custom"},
      {id:"material.x.family",text:"family",meaning_he:"משפחה",domain:"material:x",level:"custom"},
    ];
    const selection=await store.phoneSelect("alice",pool,6,"beginner");
    expect(selection.vocabulary.map(t=>t.text)).toEqual(["date","family"]);
  });

  it("rotates assigned but unassessed targets, preserves scope and does not create grades", async () => {
    const pool=vocabularyCatalog.filter(t=>t.domain==="everyday"&&t.level==="beginner").slice(0,24);
    const first=await store.phoneSelect("alice",pool,6,"beginner");
    await store.begin("alice","first",{...plan,phone_curriculum:true,vocabulary:first.vocabulary});
    const next=await store.phoneSelect("alice",pool,6,"beginner");
    expect(next.vocabulary).toHaveLength(6);
    expect(next.vocabulary.every(t=>!first.vocabulary.some(f=>f.id===t.id))).toBe(true);
    expect((await store.report("alice",pool)).items.every(t=>t.score===null)).toBe(true);
    expect((await store.phoneSelect("dana",pool,6,"beginner")).vocabulary).toEqual(first.vocabulary);
  });
  it("retains an explicitly volunteered beginner goal lane and free access boundaries",async()=>{
    const paid=await store.phoneRecommend("alice","beginner","travel",6);
    expect(paid.vocabulary).toHaveLength(6);
    expect(paid.vocabulary.some(t=>t.domain==="travel"||t.domain==="flights")).toBe(true);
    const free=await store.phoneRecommend("alice","beginner","travel",6,["everyday","property"],"intermediate");
    expect(free.vocabulary.every(t=>["everyday","property"].includes(t.domain)&&t.level!=="fluent")).toBe(true);
  });
  it("records an independently demonstrated incidental word once per call without widening the teacher tool", async () => {
    const target=plan.vocabulary[0], incidental=vocabularyCatalog.find(t=>t.id==="everyday.water")!, forbidden=vocabularyCatalog.find(t=>t.id==="flights.boarding-pass")!;
    const eligible=[target,incidental];
    await store.begin("alice","one",{...plan,phone_curriculum:true,vocabulary:[target]});
    expect(await store.record("alice","one",{activity_id:"practice-1",vocabulary:[{word_id:incidental.id,score:100}]})).toBe(false);
    expect(await store.record("alice","one",{activity_id:"practice-1",vocabulary:[{word_id:target.id,score:50}]})).toBe(true);
    expect(await store.recordConversationEvidence("alice","one",[target,incidental,forbidden],eligible)).toBe(1);
    expect(await store.recordConversationEvidence("alice","one",[incidental],eligible)).toBe(0);
    expect(await store.recordConversationEvidence("dana","one",[incidental],eligible)).toBe(0);
    expect(await store.history("alice","vocabulary",target.id)).toMatchObject([{score:50}]);
    expect(await store.history("alice","vocabulary",incidental.id)).toMatchObject([{score:100,activity_id:"conversation-evidence"}]);
    expect(await store.history("alice","vocabulary",forbidden.id)).toEqual([]);
    expect((await store.report("alice",eligible)).items.find(t=>t.id===incidental.id)?.mastered).toBe(false);
    expect((await store.phoneSelect("alice",eligible,6,"beginner")).vocabulary.map(t=>t.id)).not.toContain(incidental.id);
    await store.begin("alice","two",{...plan,phone_curriculum:true,vocabulary:[target]});
    expect(await store.recordConversationEvidence("alice","two",[incidental],eligible)).toBe(1);
    expect((await store.report("alice",eligible)).items.find(t=>t.id===incidental.id)?.mastered).toBe(true);
    await store.begin("alice","web",{...plan,vocabulary:[target]});
    expect(await store.recordConversationEvidence("alice","web",[incidental],eligible)).toBe(0);
  });
  it("supports twelve opportunity targets on the intensive phone plan without widening legacy batches", () => {
    const vocabulary=vocabularyCatalog.slice(0,12);
    const batch={activity_id:"practice-1",vocabulary:vocabulary.map(t=>({word_id:t.id,score:100}))};
    expect(validateLearningBatch(batch,{...plan,vocabulary})).toBeNull();
    expect(validateLearningBatch(batch,{...plan,phone_curriculum:true,vocabulary})?.vocabulary).toHaveLength(12);
  });
});

describe("phone continuity across lessons", () => {
  it("reserves two previously practiced words, one focus slot and never reviews a merely assigned word", async () => {
    const pool = vocabularyCatalog.filter(t => t.domain === "everyday" && t.level === "beginner").slice(0,8);
    const [a, b, never, next] = pool;
    await store.begin("alice", "previous", {...plan, vocabulary:[a,b,never]});
    await store.record("alice", "previous", {activity_id:"practice-1",vocabulary:[{word_id:a.id,score:100}]});
    await store.exposures("alice", "previous", [a,b,never], b.text);
    const nextPlan = await store.withReview("alice", [never,next,...pool.slice(4,5)], pool, 3, "beginner");
    expect(new Set(nextPlan.review_vocabulary_ids)).toEqual(new Set([a.id,b.id]));
    expect(nextPlan.vocabulary).toHaveLength(3);
    expect(nextPlan.vocabulary.slice(0,2).map(t=>t.id)).toEqual(nextPlan.review_vocabulary_ids);
    expect(nextPlan.vocabulary.at(-1)?.id).toBe(never.id);
  });
  it("does not copy previous practice across accounts, topics or custom lists", async () => {
    await store.begin("alice", "previous", plan);
    await store.record("alice", "previous", result());
    expect((await store.withReview("dana",plan.vocabulary,plan.vocabulary,3)).review_vocabulary_ids).toEqual([]);
    const other = vocabularyCatalog.filter(t=>t.domain==="everyday").slice(0,3);
    expect((await store.withReview("alice",other,other,3)).review_vocabulary_ids).toEqual([]);
  });
  it("loads due review IDs into the actual telephone plan without drilling or delaying fresh coverage", async () => {
    const pool = vocabularyCatalog.filter(t=>t.domain==="everyday" && t.level==="beginner").slice(0,3);
    await b.savePreference("alice", {topic:"everyday",level:"beginner",learning_load:"light"});
    await store.begin("alice","prior",{...plan,vocabulary:pool});
    await store.record("alice","prior",{activity_id:"practice-1",vocabulary:pool.slice(0,2).map(t=>({word_id:t.id,score:100}))});
    db.sql.exec("UPDATE learning_lessons SET created_at='2020-01-01'; UPDATE learning_batches SET created_at='2020-01-01'");
    const controls = await applyLearnerControls(b,"alice",{id:"teacher",role:"teacher"},controlsFromSettings(false),undefined,"phone");
    expect(controls.lesson?.review_vocabulary_ids).toHaveLength(1);
    expect(controls.lesson?.vocabulary).toHaveLength(6);
    expect(buildSystemInstruction(controls,"")).toContain("OPTIONAL SPACED REVIEW");
  });
  it("saves the name independently without a goal or level and preserves other preferences", async () => {
    await b.savePreference("alice",{pace:"slow"});
    expect(await saveLearnerName(b,"alice","אייזיק",[{role:"learner",text:"קוראים לי אייזיק."}])).toBe(true);
    const p=await b.loadContext("preferences:alice");expect(p).toMatchObject({learner_name:"אייזיק",pace:"slow"});expect(p.plan).toBeUndefined();
    const controls=await applyLearnerControls(b,"alice",{id:"teacher",role:"teacher"},controlsFromSettings(false),undefined,"phone");
    expect(controls.learner_instructions).toContain('"אייזיק"');
    expect(buildSetupPayload(controls,"test","teacher",settings({} as any),{customerId:"alice"}).setup.tools[0].functionDeclarations.map(t=>t.name)).toContain("save_learner_name");
  });
  it("accepts an answer to a name question, never an invented name, translated phrase or old contradicted identity", async () => {
    const t=(role:string,text:string)=>({role,text});
    expect(await saveLearnerName(b,"alice","אייזיק",[t("tutor","איך קוראים לך?"),t("learner","אייזיק")])).toBe(true);
    expect(await saveLearnerName(b,"alice","David",[t("tutor","Repeat after me: my name is David"),t("learner","My name is David")])).toBe(false);
    expect(await saveLearnerName(b,"alice","משה",[t("learner","לא קוראים לי משה")])).toBe(false);
    expect(await saveLearnerName(b,"alice","משה",[t("learner","קוראים לי משה"),t("tutor","הבנתי"),t("learner","קוראים לי אייזיק")])).toBe(false);
    expect(await saveLearnerName(b,"alice","שרה",[t("learner","לא קוראים לי אייזיק, קוראים לי שרה")])).toBe(true);
    expect((await b.loadContext("preferences:alice")).learner_name).toBe("שרה");
  });
  it("verifies a name against streamed transcript chunks without inventing word breaks", async () => {
    const tutor = (rawText: string, finished = false) => ({ role: "tutor", text: rawText.trim(), rawText, finished });
    const answer = { role: "learner", text: "אייזיק", finished: true };
    expect(await saveLearnerName(b, "alice", "אייזיק", [tutor("איך"), tutor(" קור"), tutor("אים לך?"), tutor("", true), answer])).toBe(true);
    expect(await saveLearnerName(b, "alice", "אייזיק", [tutor("איך קור", true), tutor("אים לך?", true), answer])).toBe(false);
    expect(await saveLearnerName(b, "alice", "אייזיק", [tutor("תר"), tutor("גמו: איך קור"), tutor("אים לך?", true), answer])).toBe(false);
  });
  it("accepts explicit Hebrew name corrections, but never infers a name from ordinary speech or an identity drill", async () => {
    await b.savePreference("alice", { learner_name: "דנה", pace: "slow" });
    const turns = (text: string, before = 'שלום, דנה! איך אומרים "מודעת דרושים" באנגלית?') => [
      { role: "tutor", text: before, finished: true }, { role: "learner", text, finished: true },
    ];
    expect(await saveLearnerName(b, "alice", "יעל", turns("אני לא דנה, אני יעל."))).toBe(true);
    expect(await saveLearnerName(b, "alice", undefined, turns("אני לא יודע, אני חושב."), true)).toBe(false);
    expect(await saveLearnerName(b, "alice", undefined, turns("אני עייפה."), true)).toBe(false);
    expect(await saveLearnerName(b, "alice", undefined, turns("קוראים לי דנה", "איך אומרים 'קוראים לי דנה' באנגלית?"), true)).toBe(false);
    expect((await b.loadContext("preferences:alice"))).toMatchObject({ learner_name: "יעל", pace: "slow" });
    expect(await saveLearnerName(b, "alice", undefined, turns("קוראים לי לאה.", "שלום!"), true)).toBe(true);
    expect(await saveLearnerName(b, "alice", undefined, turns("שמי תמר.", "שלום!"), true)).toBe(true);
    expect((await b.loadContext("preferences:alice"))).toMatchObject({ learner_name: "תמר", pace: "slow" });
  });
});

describe("durable next actual teacher lesson", () => {
  const bot = {id:"isaac-basic",role:"teacher"} as const;
  const normal=async (customerId="alice",mode:"consume"|"plan"="consume",course=false)=>applyLearnerControls(b,customerId,bot,controlsFromSettings(false),undefined,"phone",false,undefined,{mode,course});
  const finish=async (id:string,lesson:LessonPlan,turns=3,customerId="alice")=>{
    await store.begin(customerId,id,lesson);
    await b.registerWebCall(id,customerId,bot.id);
    // Actual completed session including the assigned structured lesson, not a
    // synthetic GET-only recap or a plan generated without an actual source.
    await new ProgressStore(db as unknown as D1Database).saveSession({
      student_id:customerId,call_id:id,started_at:new Date(Date.now()-120_000),learner_turns:turns,tutor_turns:3,observations:[],
      transcript:null,summary:{summary_he:"",success_he:"",next_step_he:"",points:0},
      usage:{input_text_tokens:0,input_audio_tokens:0,output_text_tokens:0,output_audio_tokens:0,thoughts_tokens:0,estimated_cost_usd:0,cost_basis:"test"},model:"test",
    });
  };
  it("persists and consumes the exact next teacher's plan, twice; learner controls can override",async()=>{
    const {persistNextPreparation,recapPreparation}=await import("../src/next-lesson-prep");
    await b.savePreference("alice",{topic:"business",level:"intermediate",learning_load:"light",trial_setup:"selected"});
    const first=await normal(); expect(first.lesson?.prepared_from).toBeUndefined();
    await finish("first",first.lesson!);
    const prep=(await normal("alice","plan")).lesson!.next_preparation!;
    expect(prep.theme_he).toBeTruthy();expect(prep.target_ids.length).toBeGreaterThanOrEqual(3);expect(prep.topic).toBe("business");
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","first",prep)).toBe(true);
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","first",prep)).toBe(false);
    const stored=JSON.parse(String(db.sql.prepare("SELECT plan_json FROM learning_lessons WHERE call_id='first'").get()!.plan_json));
    const recap=recapPreparation(stored)!;
    expect(recap.kind).toBe("planned");expect(recap.items.map(x=>x.id)).toEqual(prep.focus_ids);
    const second=await normal();
    expect(second.lesson?.prepared_from?.source_call_id).toBe("first");
    expect(second.lesson?.vocabulary.map(t=>t.id)).toEqual(prep.target_ids);
    expect(second.learner_instructions).toContain(prep.theme_he);
    expect(second.opening_message).toContain("Begin"); // actual scene opener consumes prepared targets
    expect(second.lesson?.topic).toBe(prep.topic);
    // Same account cannot receive the other learner's plan.
    expect((await normal("dana")).lesson?.prepared_from).toBeUndefined();
    await finish("second",second.lesson!);
    const prep2=(await normal("alice","plan")).lesson!.next_preparation!;
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","second",prep2)).toBe(true);
    const third=await normal();expect(third.lesson?.prepared_from?.source_call_id).toBe("second");
    expect(third.lesson?.vocabulary.map(t=>t.id)).toEqual(prep2.target_ids);
    await b.savePreference("alice",{topic:"travel"});
    const changed=await normal();expect(changed.lesson?.prepared_from).toBeUndefined();expect(changed.lesson?.topic).toBe("travel");
  });
  it("previews only same-scene words and appropriate polite support, preserving the full assigned plan",async()=>{
    const {prepareNextLesson,recapPreparation}=await import("../src/next-lesson-prep");
    const all=["everyday.food","everyday.goodbye","everyday.please","everyday.home"].map(id=>vocabularyCatalog.find(t=>t.id===id)!);
    expect(all.every(Boolean)).toBe(true);
    const next={...plan,level:"beginner" as const,topic:"everyday",phone_curriculum:true as const,vocabulary:all};
    const prep=prepareNextLesson(next,"f".repeat(64),null)!;
    expect(prep.theme_he).toBe("הזמנת מנה או תיאור ארוחה");
    expect(prep.focus_ids).toEqual(["everyday.food","everyday.please"]);
    expect(new Set(prep.target_ids)).toEqual(new Set(all.map(t=>t.id)));
    const recap=recapPreparation({...next,next_preparation:prep})!;
    expect(recap.items.map(t=>t.text)).toEqual(["food","please"]);
    expect(recap.exercise_he).not.toContain("goodbye");
    // Previous persisted plans retain the words already advertised.
    const legacy={...prep,focus_ids:undefined};
    expect(recapPreparation({...next,next_preparation:legacy})!.items.map(t=>t.id)).toEqual(legacy.target_ids.slice(0,3));
  });
  it("keeps selected real-estate practice coherent in the actual next phone opening",async()=>{
    const {prepareNextLesson,recapPreparation}=await import("../src/next-lesson-prep");
    const {activePhoneSceneOpening}=await import("../src/success-scenes");
    const all=["property.apartment","property.rent","property.tenant","everyday.goodbye"].map(id=>vocabularyCatalog.find(t=>t.id===id)!);
    const next={...plan,level:"intermediate" as const,topic:"property",phone_curriculum:true as const,vocabulary:all};
    const prep=prepareNextLesson(next,"a".repeat(64),null)!;
    const recap=recapPreparation({...next,next_preparation:prep})!;
    expect(recap.theme_he).toBe("בירור על דירה, שכירות ונכס");
    expect(recap.items.map(t=>t.text)).toEqual(["apartment","rent","tenant"]);
    expect(activePhoneSceneOpening(next)).toContain("ask about a home, rental or property viewing");
    expect(prep.target_ids).toContain("everyday.goodbye");
  });
  it("does not promise legacy/no-practice or older stale plans",async()=>{
    const {persistNextPreparation,recapPreparation}=await import("../src/next-lesson-prep");
    await b.savePreference("alice",{topic:"everyday",level:"beginner",trial_setup:"selected"});
    const first=await normal();
    expect(recapPreparation(first.lesson!)).toBeUndefined();
    await finish("quiet",first.lesson!,0);
    const prep=(await normal("alice","plan")).lesson!.next_preparation!;
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","quiet",prep)).toBe(false);
    expect((await normal()).lesson?.prepared_from).toBeUndefined();
    await finish("old",first.lesson!);
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","old",prep)).toBe(true);
    await finish("legacy-next",first.lesson!);
    expect((await normal()).lesson?.prepared_from).toBeUndefined();
  });
  it("uses actual enrolled course topic, not invented lexicon, and respects changing course",async()=>{
    const {persistNextPreparation,recapPreparation}=await import("../src/next-lesson-prep");
    await b.savePreference("alice",{topic:"everyday",level:"intermediate",trial_setup:"selected"});
    // Existing administrator course/enrollment records; exact selected lesson title.
    const course={id:"course",name:"Course",active:true,bot_id:bot.id,level:"intermediate",lessons:[{title:"Asking for a train ticket",goal:"Ask for a train ticket",instructions:"Practice a train ticket dialogue",passing_score:3},{title:"Asking about a hotel",goal:"Ask about a hotel",instructions:"Practice a hotel exchange",passing_score:3}]};
    db.sql.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES ('courses','course',?,?,?)").run(JSON.stringify(course),new Date().toISOString(),new Date().toISOString());
    const enrollment={id:"enroll",customer_id:"alice",course_id:"course",status:"active",lesson_index:0};
    db.sql.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES ('enrollments','enroll',?,?,?)").run(JSON.stringify(enrollment),new Date().toISOString(),new Date().toISOString());
    const first=await normal("alice","consume",true);await finish("course-source",first.lesson!);
    const prep=(await normal("alice","plan",true)).lesson!.next_preparation!;
    expect(prep.course_title).toBe("Asking for a train ticket");expect(prep.target_ids).toEqual([]);
    expect(await persistNextPreparation(db as unknown as D1Database,"alice","course-source",prep)).toBe(true);
    expect(recapPreparation({...first.lesson!,next_preparation:prep})?.items).toEqual([]);
    const next=await normal("alice","consume",true);
    expect(next.lesson?.prepared_from?.course_title).toBe(prep.course_title);
    expect(next.opening_message).toContain(prep.course_title);
    db.sql.prepare("UPDATE console_records SET body=? WHERE kind='enrollments' AND id='enroll'").run(JSON.stringify({...enrollment,lesson_index:1}));
    expect((await normal("alice","consume",true)).lesson?.prepared_from).toBeUndefined();
  });
});
