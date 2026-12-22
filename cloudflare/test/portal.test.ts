import personalAudioReview from "../../docs/phone-menu-audio-review-20261203.json";
import { PRIMARY_MAIN_PROMPT, PERSONAL_OPTIONS_PROMPT, PERSONAL_LEARNING_PROMPT, PERSONAL_NO_TEACHER, LEVEL_SAVED, TOPIC_SAVED, CHOICE_UNAVAILABLE } from "../src/personal-phone-preferences";
import { recapStatusLabels, type RecapWord } from "../../src/lessonRecap";
import { saveRecapLexicalEvidence, collectRecapLexicalEvidence } from "../src/lesson-recap-evidence";
import { menuRecording } from "./menu-recording-fixture";
import { RECAP_OFFER, RECAP_EMAIL_SEND_TIMEOUT_MS, queueRecapEmail, flushRecapEmail, recapEmailMessage, readRecapEmailStatus } from "../src/lesson-recap-email";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUOTA_EXTENSION_PATH } from "../../src/pbx-paths";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { AccessPolicySchema, BusinessStore } from "../src/business";
import { BasicTranslator } from "../src/basic";
import { buildSystemInstruction, controlsFromSettings } from "../src/controls";
import { type Env, settings } from "../src/env";
import { ownedLessonRecap, applyLearnerControls, materialsKind, saveIntake, TeacherSchema, teachersKind } from "../src/learner";
import { ProgressStore } from "../src/progress";
import { handleCallback, markQuickIntro, quickOpening, runtimeContext, startSchool, DEFAULT_TEACHER_ONLY } from "../src/pbx";
import { adCampaignReport, matchesEmailReadBack, recordSalesTool, startAdEntry, wordsEmail } from "../src/ad-entry";
import { CallSession } from "../src/call";
import { TutorSession } from "../src/session";
import { CascadeLive } from "../src/cascade";
import { transferCommand } from "../src/technoline";
import { GeminiLive, type GeminiEvent } from "../src/gemini";
import { BUDGET_GUARD_NAME, GeminiBudget } from "../src/gemini-budget";
import { cleanupPortalAuth } from "../src/portal-auth";
import worker from "../src/index";
import { LearningStore, vocabularyCatalog, type LessonPlan } from "../src/learning";
import { yiddishMaterialTargets, startYiddishLesson } from "../src/yiddish-lesson";
import { yiddishVocabulary } from "../src/vocabulary/yiddish";
import { PackageSchema } from "../src/business";
import { PaymentStore } from "../src/payments";
import { PRICING_PACKAGES, SCHOOL_FREE_POLICY } from "../../src/pricing";
import { dispatchVoicemails, processVoicemail } from "../src/voicemails";
import { syncCrm } from "../src/crm";
import { FRAME_BYTES, FRAME_MS, wav, wavToPcm } from "../src/audio";
import { callWithLessonSummary, cleanupCallbackQuota, dispatchCallbacks } from "../src/callbacks";
import { noticePcm } from "../src/phone-notice";
import * as staticGoogle from "../src/speakcall-google-ivr";

it("defaults new teachers to a male voice without overriding an explicit female choice", () => {
  const teacher = { name: "מורה", base_bot: "student" };
  expect(TeacherSchema.parse(teacher).voice).toBe("Puck");
  expect(TeacherSchema.parse({ ...teacher, voice: "Aoede" }).voice).toBe("Aoede");
});

// Execute production SQL, including JSON operations and atomic challenge consumption.
describe("email login", () => {
  let sent: { to?: unknown; subject: string; text?: string; html?: string }[];
  beforeEach(() => {
    sent = [];
    env.PORTAL_EMAIL = { send: vi.fn(async message => { sent.push(message as typeof sent[number]); return { messageId: "test" }; }) } as SendEmail;
  });
  const start = (email = "learner@example.com", token = "", purpose = "login") => request("/v1/portal/auth/email/start", token, { email, purpose });
  const verify = (challenge: string, value: string, token = "") => request("/v1/portal/auth/email/verify", token, { challenge, code: value });
  const sentCode = () => sent.at(-1)!.text!.match(/\d{6}/)![0];

  it("normalizes email, hashes the code, sends Hebrew multipart content, creates a learner and issues a single-use seven-day login", async () => {
    const response = await start("  Learner@Example.com  ");
    expect(response.status).toBe(200);
    const { challenge, expires_in } = await response.json() as any;
    expect(expires_in).toBe(600);
    expect(sent[0].to).toBe("learner@example.com");
    expect(sent[0].html).toContain('dir="rtl"');
    expect(sent[0].subject).not.toContain(sentCode());
    expect(sent[0].text).toContain(sentCode());
    const stored = JSON.parse(String(db.sql.prepare("SELECT body FROM console_settings WHERE id=?").get("portal-email:" + challenge)!.body));
    expect(stored.hash).toHaveLength(64);
    expect(stored.code).toBeUndefined();
    const result = await verify(challenge, sentCode());
    expect(result.status).toBe(200);
    const { token } = await result.json() as any;
    const account = await (await request("/v1/portal/me", token)).json() as any;
    expect((await b.record("customers", account.customer.id))!.email).toBe("learner@example.com");
    expect(account.customer.phone).toBe("");
    expect(account.customer.has_email).toBe(true);
    expect(await b.portalCustomer(token)).toBe(account.customer.id);
    const row = db.sql.prepare("SELECT expires_at FROM portal_tokens WHERE customer_id=?").get(account.customer.id)!;
    expect(Date.parse(String(row.expires_at)) - Date.now()).toBeGreaterThan(7 * 86400000 - 5000);
    expect((await verify(challenge, sentCode())).status).toBe(401);
  });

  it("links a verified email to the current learner and reuses the account for future sign-ins", async () => {
    const email = "Alias@Example.com";
    expect((await start(email, "", "link_email")).status).toBe(401);
    const { challenge } = await (await start(email, tokenA, "link_email")).json() as any;
    const code = sentCode();
    expect((await verify(challenge, code, tokenB)).status).toBe(403);
    expect((await verify(challenge, code)).status).toBe(401);
    expect((await (await request("/v1/portal/me", tokenA)).json() as any).customer.has_email).toBe(false);
    expect(await (await verify(challenge, code, tokenA)).json()).toEqual({ linked: true });
    expect((await (await request("/v1/portal/me", tokenA)).json() as any).customer.has_email).toBe(true);
    expect((await verify(challenge, code, tokenA)).status).toBe(401);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 61000);
      const next = await (await start(email.toLowerCase())).json() as any;
      const { token } = await (await verify(next.challenge, sentCode())).json() as any;
      expect(await b.portalCustomer(token)).toBe("learner-a");
      expect(await b.list("customers")).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it("refuses linking to a different account that already owns the email", async () => {
    await b.save("customers", { name: "Learner B", phone: "0500000002", email: "Learner@Example.COM" }, "learner-b");
    const { challenge } = await (await start("learner@example.com", tokenA, "link_email")).json() as any;
    expect((await verify(challenge, sentCode(), tokenA)).status).toBe(409);
    expect((await (await request("/v1/portal/me", tokenA)).json() as any).customer.has_email).toBe(false);
  });

  it("does not accept an old linked address for the recovered account after staff change the email and rotate sessions", async () => {
    const email = "recovered@example.com";
    const first = await (await start(email, tokenA, "link_email")).json() as any;
    expect((await verify(first.challenge, sentCode(), tokenA)).status).toBe(200);
    expect(await b.record("customers", "learner-a")).toMatchObject({ email });
    const path = "/v1/admin/business/customers/learner-a";
    expect((await request(path, env.ADMIN_BEARER_SECRET, { name: "Learner A", phone: "0500000001", email: "replacement@example.com" }, "PUT")).status).toBe(200);
    await b.portalInvite("learner-a");
    expect(await b.portalCustomer(tokenA)).toBeNull();
    const next = await (await start(email)).json() as any;
    const { token } = await (await verify(next.challenge, sentCode())).json() as any;
    expect(await b.portalCustomer(token)).not.toBe("learner-a");
    const replacement = await (await start("replacement@example.com")).json() as any;
    const accepted = await (await verify(replacement.challenge, sentCode())).json() as any;
    expect(await b.portalCustomer(accepted.token)).toBe("learner-a");
  });

  it("matches an existing customer email case-insensitively without changing phone or revoking other tokens", async () => {
    await b.save("customers", { name: "Learner A", phone: "0500000001", email: "Learner@Example.COM" }, "learner-a");
    const { challenge } = await (await start()).json() as any;
    const { token } = await (await verify(challenge, sentCode())).json() as any;
    expect(await b.portalCustomer(token)).toBe("learner-a");
    expect(await b.portalCustomer(tokenA)).toBe("learner-a");
    expect((await b.record("customers", "learner-a"))!.phone).toBe("0500000001");
  });

  it("lets administrators edit email-only learners without losing email or creating an empty phone identity", async () => {
    const { challenge } = await (await start()).json() as any;
    const { token } = await (await verify(challenge, sentCode())).json() as any;
    const customerId = (await b.portalCustomer(token))!;
    const customer = (await b.record("customers", customerId))!;
    const path = "/v1/admin/business/customers/" + customerId;
    expect((await request(path, env.ADMIN_BEARER_SECRET, { ...customer, notes: "Edited in console" }, "PUT")).status).toBe(200);
    expect(await b.record("customers", customerId)).toMatchObject({ name: "", phone: "", email: "learner@example.com", notes: "Edited in console" });
    expect(db.sql.prepare("SELECT primary_phone FROM customers WHERE id=?").get(customerId)!.primary_phone).toBeNull();
    expect(db.sql.prepare("SELECT * FROM customer_phones WHERE customer_id=?").all(customerId)).toHaveLength(0);
    expect((await request(path, env.ADMIN_BEARER_SECRET, { ...customer, name: "Learner", phone: "0500000088" }, "PUT")).status).toBe(200);
    expect(db.sql.prepare("SELECT phone FROM customer_phones WHERE customer_id=?").get(customerId)!.phone).toBe("0500000088");
    for (const invalid of [{ ...customer, email: "" }, { ...customer, email: "invalid" }, { ...customer, phone: "123" }, { ...customer, phone: "0500000088" }]) {
      expect((await request(path, env.ADMIN_BEARER_SECRET, invalid, "PUT")).status).toBe(422);
    }
  });

  it("rejects wrong codes and locks after five attempts even with the correct code", async () => {
    const { challenge } = await (await start()).json() as any;
    const wrong = sentCode() === "000000" ? "111111" : "000000";
    for (let n = 0; n < 5; n++) expect((await verify(challenge, wrong)).status).toBe(401);
    expect((await verify(challenge, sentCode())).status).toBe(401);
  });

  it("allows a correct code after a wrong attempt, but not an expired challenge", async () => {
    const { challenge } = await (await start()).json() as any;
    expect((await verify(challenge, sentCode() === "000000" ? "111111" : "000000")).status).toBe(401);
    expect((await verify(challenge, sentCode())).status).toBe(200);
    const next = await (await start("other@example.com")).json() as any;
    db.sql.prepare("UPDATE console_settings SET body=json_set(body,'$.expires',0) WHERE id=?").run("portal-email:" + next.challenge);
    expect((await verify(next.challenge, sentCode())).status).toBe(401);
  });

  it("rate limits email and IP without disclosing account existence", async () => {
    expect((await start()).status).toBe(200);
    expect((await start("LEARNER@example.com")).status).toBe(429);
    for (let n = 1; n < 40; n++) expect((await start(`learner${n}@example.com`)).status).toBe(200);
    expect((await start("last@example.com")).status).toBe(429);
    expect(sent).toHaveLength(40);
  });

  it("rejects empty, malformed inputs and unknown challenges", async () => {
    for (const email of ["", "invalid", "a\r\nb@example.com"]) expect((await start(email)).status).toBe(422);
    expect((await verify("a".repeat(48), "123456")).status).toBe(401);
    expect((await verify("", "")).status).toBe(422);
    expect(sent).toHaveLength(0);
  });

  it("fails closed and removes the challenge if email sending fails", async () => {
    env.PORTAL_EMAIL = { send: vi.fn(async () => { throw new Error("provider unavailable"); }) } as unknown as SendEmail;
    expect((await start()).status).toBe(503);
    expect(db.sql.prepare("SELECT id FROM console_settings WHERE id LIKE 'portal-email:%'").all()).toHaveLength(0);
    expect(db.sql.prepare("SELECT id FROM console_records WHERE id LIKE 'email-%'").all()).toHaveLength(0);
  });
});

describe("quick teacher direction", () => {
  it("saves a lead name after the cascade streams a name question across word boundaries", async () => {
    const bot = { id: "student", role: "teacher" } as const;
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null) as any;
    session.profileId = bot.id; session.customerId = "learner-a"; session.callId = "lead-name";
    session.controls = await applyLearnerControls(b, "learner-a", bot, controlsFromSettings(false), undefined, "phone", true);
    const events: GeminiEvent[] = [
      ...["איך", " קור", "אים לך?"].map(rawText => ({ type: "transcript", role: "tutor", text: rawText, rawText } as const)),
      { type: "transcript", role: "tutor", text: "", finished: true },
      { type: "transcript", role: "learner", text: "אייזיק", finished: true },
      { type: "tool_call", calls: [{ name: "save_learner_name", args: { name: "אייזיק" } }] },
    ];
    const submitToolResult = vi.fn();
    session.ai = { addContext: vi.fn(), submitToolResult, next: async () => {
      if (events.length) return events.shift();
      session.abort.abort();
      return { type: "closed" };
    } };
    await session.aiToOutput();
    expect(submitToolResult).toHaveBeenCalledWith(expect.objectContaining({ name: "save_learner_name" }), true, undefined);
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ learner_name: "אייזיק" });
  });

  it("persists an explicit school-cascade name correction without a model tool event", async () => {
    await b.savePreference("learner-a", { learner_name: "Heidi" });
    const bot = { id: "student", role: "teacher" } as const;
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null) as any;
    session.profileId = bot.id; session.customerId = "learner-a"; session.callId = "corrected-name"; session.schoolCascade = true;
    session.controls = await applyLearnerControls(b, "learner-a", bot, controlsFromSettings(false), undefined, "phone");
    const events: GeminiEvent[] = [
      { type: "transcript", role: "tutor", text: 'שלום היי די! איך אומרים "מודעת דרושים" באנגלית?', finished: true },
      { type: "transcript", role: "learner", text: "אני לא ID, אני יצחק.", finished: true },
    ];
    session.ai = { addContext: vi.fn(), next: async () => {
      if (events.length) return events.shift();
      session.abort.abort();
      return { type: "closed" };
    } };
    await session.aiToOutput();
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ learner_name: "יצחק" });
    expect(session.ai.addContext).toHaveBeenCalledOnce();
  });

  it("uses the saved level and style for voice controls without starting a second intake", async () => {
    expect((await request("/v1/portal/preferences", tokenA, { trial_setup: "selected", level: "intermediate", personality: "focused" })).status).toBe(200);
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(c.lesson?.level).toBe("intermediate");
    expect(c.learner_instructions).toContain("Personality: focused.");
    expect(c.intake_pending).toBe(false);
    expect(c.learner_instructions).not.toContain("First call: before practising");
    await b.saveContext("web-trial", await b.loadContext("preferences:learner-a"));
    expect(await runtimeContext(b, "web-trial")).not.toContain("destination: main");
  });

  it("keeps existing lesson choices when the learner skips setup", async () => {
    expect((await request("/v1/portal/preferences", tokenA, { trial_setup: "skipped" })).status).toBe(200);
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(c.lesson?.level).toBe("beginner");
    expect(c.learner_instructions).toContain("Personality: warm.");
    expect(c.intake_pending).toBe(false);
    expect(c.learner_instructions).not.toContain("First call: before practising");
  });

  it("preserves the trial style when a spoken pace change creates a teacher", async () => {
    await b.savePreference("learner-a", { trial_setup: "selected", personality: "focused" });
    expect(await saveIntake(b, "learner-a", "student", { goal: "other", level: "beginner", pace: "slow" })).toBe(true);
    expect(await b.list(teachersKind("learner-a"))).toEqual([expect.objectContaining({ pace: "slow", personality: "focused" })]);
  });

  it("keeps the saved fluent level separate from the free trial's effective lesson level", async () => {
    await b.savePreference("learner-a", { trial_setup: "selected", level: "fluent" });
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(c.lesson?.level).toBe("intermediate");
    expect(c.learner_instructions).toContain("Omit level unless the learner explicitly asks to change it.");
    expect(await saveIntake(b, "learner-a", "student", { goal: "other", pace: "slow" })).toBe(true);
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ level: "fluent", pace: "slow" });
  });

  it("switches a phone call to advanced English immediately, without unlocking Pro curriculum", async () => {
    const bot = { id: "student", role: "teacher" } as const;
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null) as any;
    session.profileId = bot.id; session.customerId = "learner-a"; session.callId = "phone-level";
    const defaults = controlsFromSettings(true);
    session.controls = await applyLearnerControls(b, "learner-a", bot, defaults, undefined, "phone");
    expect(session.controls).toMatchObject({ intake_pending: false, lesson: { level: "beginner" } });
    expect((await b.loadContext("preferences:learner-a")).plan).toBeUndefined();
    expect(session.controls.learner_instructions).toContain("The configured level is provisional");
    session.ai = { addContext: vi.fn() };
    expect(await session.recordTool({ name: "save_intake", args: { goal: "work", level: "fluent", topic: "business" } })).toBe(true);
    expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('topic="everyday", level="fluent"'));
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ plan: { level: "fluent", topic: "business" } });
    const phone = await applyLearnerControls(b, "learner-a", bot, defaults, undefined, "phone");
    const web = await applyLearnerControls(b, "learner-a", bot, defaults);
    expect(phone).toMatchObject({ intake_pending: false, model: defaults.model, voice: "Puck", lesson: { level: "fluent", topic: "everyday", phone_curriculum: true } });
    expect(web.lesson?.level).toBe("intermediate");
    expect(phone.lesson?.vocabulary).toHaveLength(6);
    expect(phone.lesson?.vocabulary.every(t=>t.domain==="everyday" && t.level!=="fluent")).toBe(true);
    expect(phone.learner_instructions).toContain("not elementary greetings or repeat-after-me drills");
  });

  it.each([false, true])("saves a pace change for a browser teacher, with active phone teacher=%s", async hasPhoneTeacher => {
    const kind = teachersKind("learner-a");
    const web = await b.save(kind, TeacherSchema.parse({ name: "יוסף", base_bot: "student", level: "intermediate" }));
    const phone = hasPhoneTeacher ? await b.save(kind, TeacherSchema.parse({ name: "דוד", base_bot: "student", level: "beginner" })) : null;
    if (phone) await b.savePreference("learner-a", { active_teacher: phone.id, level: "beginner" });
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null, { customerId: "learner-a", teacherId: web.id }) as any;
    session.profileId = "student"; session.customerId = "learner-a"; session.callId = "browser-pace";
    session.controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false), web.id);
    session.ai = { addContext: vi.fn() };
    expect(session.controls.intake_pending).toBe(false);
    expect(await session.recordTool({ name: "save_intake", args: { goal: "other", pace: "slow" } })).toBe(true);
    expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('level="intermediate"'));
    expect(await b.record(kind, web.id)).toMatchObject({ level: "intermediate", pace: "slow" });
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM console_audit WHERE action=? AND entity_id=?").get("save:" + kind, web.id)?.n).toBe(2);
    if (phone) {
      expect(await b.record(kind, phone.id)).toMatchObject({ level: "beginner", pace: "normal" });
      expect(await b.loadContext("preferences:learner-a")).toMatchObject({ level: "beginner", plan: { level: "beginner" } });
    }
  });

  it("uses the web-only bot, not the phone fallback, to infer the saved level after skipping setup", async () => {
    await b.savePreference("learner-a", { trial_setup: "skipped" });
    const bot = { id: "isaac-advanced", role: "teacher" } as const;
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null, { customerId: "learner-a", teacherId: "" }) as any;
    session.profileId = bot.id; session.customerId = "learner-a"; session.callId = "advanced-pace";
    session.controls = await applyLearnerControls(b, "learner-a", bot, controlsFromSettings(false), "");
    session.ai = { addContext: vi.fn() };
    expect(await session.recordTool({ name: "save_intake", args: { goal: "other", pace: "slow" } })).toBe(true);
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ selected_bot: "student", plan: { level: "fluent" } });
    expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('level="intermediate"'));
  });

  it.each(["before save", "before write", "before pace refresh", "before level refresh", "before direction refresh"])("keeps a browser lesson running when its teacher is deleted %s", async when => {
    const kind = teachersKind("learner-a");
    const web = await b.save(kind, TeacherSchema.parse({ name: "יוסף", base_bot: "student", level: "intermediate", topic: "everyday" }));
    await b.savePreference("learner-a", { topic: "property" });
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null, { customerId: "learner-a", teacherId: web.id }) as any;
    session.profileId = "student"; session.customerId = "learner-a"; session.callId = "deleted-teacher";
    session.controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false), web.id);
    session.ai = { addContext: vi.fn() };
    const deleteTeacher = async () => expect((await request("/v1/portal/teachers/" + web.id, tokenA, undefined, "DELETE")).ok).toBe(true);
    if (when === "before save") await deleteTeacher();
    else if (when === "before write") {
      const batch = db.batch.bind(db);
      vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
        await deleteTeacher();
        return batch(statements);
      });
    }
    else {
      const savePreference = session.b.savePreference.bind(session.b);
      vi.spyOn(session.b, "savePreference").mockImplementationOnce(async (...args) => {
        await savePreference(...args);
        await deleteTeacher();
      });
    }
    const direction = when === "before direction refresh" ? { level: "beginner", topic: "property" } : when === "before level refresh" ? { level: "beginner" } : { pace: "slow" };
    const saved = when.endsWith("refresh");
    expect(await session.recordTool({ name: "save_intake", args: { goal: "other", ...direction } })).toBe(saved);
    expect(await b.record(kind, web.id)).toBeNull();
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM console_audit WHERE action=? AND entity_id=?").get("save:" + kind, web.id)?.n).toBe(saved ? 2 : 1);
    if (when === "before direction refresh") expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('topic="property", level="beginner"'));
    else if (when === "before level refresh") expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('topic="everyday", level="beginner"'));
    else if (when === "before pace refresh") expect(session.ai.addContext).toHaveBeenCalledWith(expect.stringContaining('level="intermediate"'));
    else expect(session.ai.addContext).not.toHaveBeenCalled();
  });

  it("still requires a level on first-call intake", async () => {
    expect(await saveIntake(b, "learner-a", "student", { goal: "work" })).toBe(false);
  });
});

class SqlD1 {
  sql = new DatabaseSync(":memory:");
  constructor() {
    for (const name of readdirSync(new FileURL("../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort()) {
      this.sql.exec(readFileSync(new FileURL("../migrations/" + name, import.meta.url), "utf8"));
    }
  }
  prepare(query: string) {
    let args: any[] = [];
    const statement = {
      bind: (...values: any[]) => { args = values; return statement; },
      first: async (column?: string) => { const row = this.sql.prepare(query).get(...args); return row ? column ? row[column] : row : null; },
      all: async () => ({ results: this.sql.prepare(query).all(...args), success: true }),
      run: async () => ({ success: true, meta: { changes: Number(this.sql.prepare(query).run(...args).changes) } }),
    };
    return statement;
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN");
    try {
      const result = [];
      for (const s of statements) result.push(await s.all());
      this.sql.exec("COMMIT");
      return result;
    } catch (e) { this.sql.exec("ROLLBACK"); throw e; }
  }
}

let db: SqlD1, env: Env, b: BusinessStore, progress: ProgressStore, tokenA: string, tokenB: string;
let code: string;
const config = { name: "המורה שלי", base_bot: "student", personality: "playful", voice: "Puck", explanation: "english", pace: "slow", corrections: "balanced", topic: "business", material_id: "" };
async function request(path: string, token = tokenA, body?: unknown, method?: string) {
  return worker.fetch(new Request("https://school.example" + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.1" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
}
beforeEach(async () => {
  db = new SqlD1();
  env = {
    DB: db as unknown as D1Database, ADMIN_BEARER_SECRET: "test-admin",
    ASSETS: { fetch: vi.fn(async () => new Response("<html>SPA fallback</html>")) },
  } as unknown as Env;
  let ledger: unknown;
  const guard = new GeminiBudget({
    storage: { kv: { get: () => ledger, put: (_: string, value: unknown) => { ledger = value; } } },
    waitUntil: () => {},
  } as unknown as DurableObjectState, env);
  env.GEMINI_BUDGET = { getByName: () => ({
    fetch: (url: string, init?: RequestInit) => guard.fetch(new Request(url, init)),
  }) } as unknown as DurableObjectNamespace;
  b = new BusinessStore(env.DB);
  progress = new ProgressStore(env.DB);
  await b.save("customers", { name: "Learner A", phone: "0500000001", source: "test", preferred_bot: "", notes: "" }, "learner-a");
  await b.save("customers", { name: "Learner B", phone: "0500000002", source: "test", preferred_bot: "", notes: "" }, "learner-b");
  await progress.createBot({ id: "student", label: "מורה בסיסי", role: "teacher", description: "", audience: "general", channel_id: "test-channel", phone_enabled: true, web_enabled: true, enabled: true }, controlsFromSettings(false));
  await progress.createBot({ id: "translator", label: "תרגומון", role: "translator", description: "", audience: "general", channel_id: "translator-channel", phone_enabled: true, web_enabled: true, enabled: true }, controlsFromSettings(false));
  tokenA = (await b.portalInvite("learner-a")).token;
  tokenB = (await b.portalInvite("learner-b")).token;
  code = "";
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    code = new URLSearchParams(String(init.body)).get("cid") || "";
    return Response.json({ status: "OK", errorCode: "0" });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); db.sql.close(); });

describe("lesson callback scheduling", () => {
  it.each(["00:00", "07:59", "22:00", "23:10"])("explains why the exact time %s cannot be scheduled", async time => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    expect(await recordSalesTool(b, "learner-a", "outside-hours", "schedule_next_lesson", { day: "tomorrow", part_of_day: "evening", time })).toEqual({
      saved: false,
      reason: "outside_hours",
      allowed_hours: "08:00–22:00",
      time_zone: "Asia/Jerusalem",
      closed_period: "Friday 14:00–Saturday 20:00",
      next_step: "explain_hours_and_offer_another_time",
    });
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
    expect(await b.list("sales-followups")).toEqual([]);
    expect(await b.loadContext("preferences:learner-a")).not.toHaveProperty("next_lesson");
  });
  it.each(["08:00", "21:59"])("still accepts the exact time %s inside the calling hours", async time => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    expect(await recordSalesTool(b, "learner-a", "inside-hours", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning", time })).toBe(true);
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it.each(["2026-01-08T10:00:00Z", "2026-01-09T10:00:00Z"])("distinguishes the weekend restriction from the daily hours: %s", async now => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    expect(await recordSalesTool(b, "learner-a", "weekend", "schedule_next_lesson", { day: "tomorrow", part_of_day: "afternoon", time: "15:00" })).toMatchObject({
      saved: false, reason: "outside_calling_window", closed_period: "Friday 14:00–Saturday 20:00",
    });
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
  });
  it("does not mislabel an unsupported exact-time day as outside hours", async () => {
    expect(await recordSalesTool(b, "learner-a", "unsupported-day", "schedule_next_lesson", { day: "today", part_of_day: "morning", time: "10:00" })).toBe(false);
  });
  it("passes scheduling failures through recordTool into the Gemini function response", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    session.profileId = "student"; session.customerId = "learner-a"; session.callId = "schedule-result";
    session.controls = { ...controlsFromSettings(false), sales: true };
    session.salesWindowOpen = true;
    vi.spyOn(session.b, "loadContext").mockRejectedValueOnce(new Error("database unavailable"));
    const args = { day: "tomorrow", part_of_day: "evening", time: "23:10" };
    const calls = [
      { id: "unavailable", name: "schedule_next_lesson", args },
      { id: "outside", name: "schedule_next_lesson", args },
      { id: "inside", name: "schedule_next_lesson", args: { ...args, time: "19:35" } },
      { id: "invalid", name: "schedule_next_lesson", args: {} },
    ];
    const events: GeminiEvent[] = [{ type: "tool_call", calls }];
    const ai = new GeminiLive("wss://example.test", "test", {});
    const send = vi.fn();
    (ai as any).socket = { send };
    vi.spyOn(ai, "next").mockImplementation(async () => {
      if (!events.length) session.abort.abort();
      return events.shift()!;
    });
    session.ai = ai;
    await session.aiToOutput();
    const responses = send.mock.calls.map(([payload]) => JSON.parse(payload).toolResponse.functionResponses[0]);
    expect(responses.map(response => response.id)).toEqual(calls.map(call => call.id));
    expect(responses.every(response => response.name === "schedule_next_lesson")).toBe(true);
    expect(responses[0].response).toEqual({ saved: false });
    expect(responses[1].response).toMatchObject({ saved: false, reason: "outside_hours", allowed_hours: "08:00–22:00", next_step: "explain_hours_and_offer_another_time" });
    expect(responses[2].response).toEqual({ saved: true });
    expect(responses[3].response).toEqual({ saved: false });
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toHaveLength(1);
  });
  it.each(["021234567", "+97231234567", "048123456", "081234567", "091234567"])("queues the actual caller's landline %s ahead of the account phone", async phone => {
    expect(await recordSalesTool(b, "learner-a", "landline", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" }, undefined, phone)).toBe(true);
    expect(db.sql.prepare("SELECT phone FROM callback_requests").get()?.phone).toBe(phone.startsWith("+972") ? "0" + phone.slice(4) : phone);
  });
  it("uses an email-only learner's verified linked phone without selecting another learner's phone", async () => {
    await b.save("customers", { name: "Email learner", phone: "", email: "learner@example.com" }, "email-learner");
    await b.save("learner-phone-links", { customer_id: "learner-b", phone: "0509999999" }, "other-link");
    await b.save("learner-phone-links", { customer_id: "email-learner", phone: "021234567" }, "verified-link");
    expect(await recordSalesTool(b, "email-learner", "web-lesson", "schedule_next_lesson", { day: "tomorrow", part_of_day: "evening" })).toBe(true);
    expect(db.sql.prepare("SELECT phone FROM callback_requests").get()?.phone).toBe("021234567");
  });
  it("rejects invalid phones and unrelated links for an email-only learner", async () => {
    await b.save("customers", { name: "Email learner", phone: "", email: "learner@example.com" }, "email-learner");
    await b.save("learner-phone-links", { customer_id: "learner-b", phone: "0509999999" }, "other-link");
    await expect(recordSalesTool(b, "email-learner", "invalid-phone", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" }, undefined, "123")).rejects.toMatchObject({ status: 422 });
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
  });
  it("reschedules a correction in the same call without adding a second callback", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    await recordSalesTool(b, "learner-a", "correction", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" });
    const original = (await b.list("sales-followups"))[0];
    expect(await recordSalesTool(b, "learner-a", "correction", "schedule_next_lesson", { day: "tomorrow", part_of_day: "evening" })).toBe(true);
    expect(await b.list("sales-followups")).toEqual([expect.objectContaining({ id: original.id, part_of_day: "evening", scheduled_at: "2026-01-05T17:00:00.000Z" })]);
    expect(db.sql.prepare("SELECT id,next_attempt_at,preferred_time FROM callback_requests").all()).toEqual([{ id: original.callback_id, next_attempt_at: "2026-01-05T17:00:00.000Z", preferred_time: "2026-01-05T17:00:00.000Z" }]);
  });
  it.each(["dialing", "dialed", "failed"])("does not change a callback already %s", async status => {
    await recordSalesTool(b, "learner-a", "closed", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" });
    db.sql.prepare("UPDATE callback_requests SET status=?").run(status);
    const original = db.sql.prepare("SELECT * FROM callback_requests").get();
    const followups = await b.list("sales-followups");
    expect(await recordSalesTool(b, "learner-a", "closed", "schedule_next_lesson", { day: "tomorrow", part_of_day: "evening" })).toBe(false);
    expect(db.sql.prepare("SELECT * FROM callback_requests").get()).toEqual(original);
    expect(await b.list("sales-followups")).toEqual(followups);
  });
  it("enqueues once, preserves its link and dispatches only when due", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    const args = { day: "tomorrow", part_of_day: "morning" };
    await recordSalesTool(b, "learner-a", "followup-call", "schedule_next_lesson", args);
    const followups = await b.list("sales-followups");
    expect(followups).toHaveLength(1);
    const row = db.sql.prepare("SELECT * FROM callback_requests").get()!;
    expect(row).toMatchObject({ id: followups[0].callback_id, timing: "scheduled", source: "lesson_followup", next_attempt_at: "2026-01-05T08:00:00.000Z", attempts: 0, status: "queued" });
    vi.setSystemTime(new Date("2026-01-04T11:00:00Z"));
    await recordSalesTool(b, "learner-a", "followup-call", "schedule_next_lesson", args);
    expect(db.sql.prepare("SELECT id,next_attempt_at FROM callback_requests").all()).toEqual([{ id: row.id, next_attempt_at: row.next_attempt_at }]);
    expect(await b.list("sales-followups")).toHaveLength(1);
    env.TLIVR_SYSTEM_API_KEY = "mock";
    env.TLIVR_CALLBACK_EXTENSION_ID = "456";
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "OK", errorCode: 0 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await dispatchCallbacks(env)).toEqual({ sent: 0, queued: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-01-05T08:00:00Z"));
    expect(await dispatchCallbacks(env)).toEqual({ sent: 1, queued: 1 });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ phones: ["0500000001"], externalID: expect.stringMatching(new RegExp("^" + String(row.id).slice(0, 17) + "-[a-f0-9]{32}$")) });
    expect(db.sql.prepare("SELECT status FROM callback_requests").get()?.status).toBe("dialed");
    await recordSalesTool(b, "learner-a", "followup-call", "schedule_next_lesson", args);
    expect(await dispatchCallbacks(env)).toEqual({ sent: 0, queued: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])("skips an exact-time callback when all minutes are exhausted (has receipt: %s)", async paid => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    const args = { day: "tomorrow", part_of_day: "evening", time: "19:35" };
    expect(await recordSalesTool(b, "learner-a", "exact-call", "schedule_next_lesson", { ...args, time: "23:10" })).toMatchObject({ saved: false, reason: "outside_hours" });
    expect(await recordSalesTool(b, "learner-a", "exact-call", "schedule_next_lesson", args)).toBe(true);
    expect(db.sql.prepare("SELECT next_attempt_at FROM callback_requests").get()?.next_attempt_at).toBe("2026-01-05T17:35:00.000Z");
    for (const [id, product] of [["intro", "school-opening"], ["free-1", "school"], ["free-2", "school"]]) {
      db.sql.prepare("INSERT INTO usage_allocations VALUES (?,'learner-a',?,NULL,300,300,'2026-01-04T08:00:00Z')").run(id, product);
    }
    if (paid) {
      const receipt = await b.receipt({ customer_id: "learner-a", package_id: "school-topup", reference: "test-paid", amount_ils: 39 });
      expect(await b.hasSchoolCallbackMinutes("learner-a")).toBe(true);
      db.sql.prepare("INSERT INTO usage_allocations VALUES ('spent','learner-a','school',?,3600,3600,'2026-01-04T08:00:00Z')").run(receipt.id);
      expect(await b.hasPaidAccess("learner-a")).toBe(true);
    }
    env.TLIVR_SYSTEM_API_KEY = "mock";
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    vi.setSystemTime(new Date("2026-01-05T17:40:00Z"));
    expect(await dispatchCallbacks(env)).toEqual({ sent: 0, queued: 1 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(db.sql.prepare("SELECT status FROM callback_requests").get()?.status).toBe("failed");
  });
  it("does not enqueue malformed or anonymous requests", async () => {
    expect(await recordSalesTool(b, "learner-a", "bad", "schedule_next_lesson", {})).toBe(false);
    expect(await recordSalesTool(b, "anonymous-1", "bad", "schedule_next_lesson", { day: "today", part_of_day: "morning" })).toBe(false);
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
  });
  it("rejects a follow-up without a dialable customer phone", async () => {
    await expect(recordSalesTool(b, "missing-customer", "no-phone", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" })).rejects.toMatchObject({ status: 422 });
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
  });
  it("rechecks the time between queued dials at the closing boundary", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T19:59:59Z"));
    await recordSalesTool(b, "learner-a", "first", "schedule_next_lesson", { day: "today", part_of_day: "evening" });
    await recordSalesTool(b, "learner-b", "second", "schedule_next_lesson", { day: "today", part_of_day: "evening" });
    db.sql.prepare("UPDATE callback_requests SET next_attempt_at='2026-01-04T10:00:00.000Z'").run();
    env.TLIVR_SYSTEM_API_KEY = "mock";
    env.TLIVR_CALLBACK_EXTENSION_ID = "456";
    const fetcher = vi.fn(async () => {
      vi.setSystemTime(new Date("2026-01-04T20:00:01Z"));
      return Response.json({ status: "OK", errorCode: 0 });
    });
    vi.stubGlobal("fetch", fetcher);
    expect(await dispatchCallbacks(env)).toEqual({ sent: 1, queued: 2 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(db.sql.prepare("SELECT next_attempt_at FROM callback_requests WHERE status='queued'").get()?.next_attempt_at).toBe("2026-01-05T06:00:00.000Z");
  });
  it("retries an interrupted enqueue using the existing follow-up identity", async () => {
    const original = b.db.prepare.bind(b.db);
    const prepare = vi.spyOn(b.db, "prepare");
    prepare.mockImplementation(query => {
      if (query.startsWith("INSERT INTO callback_requests")) throw new Error("database unavailable");
      return original(query);
    });
    const args = { day: "other", part_of_day: "evening" };
    await expect(recordSalesTool(b, "learner-a", "interrupted", "schedule_next_lesson", args)).rejects.toThrow("database unavailable");
    prepare.mockRestore();
    expect(await b.list("sales-followups")).toEqual([]);
    await recordSalesTool(b, "learner-a", "interrupted", "schedule_next_lesson", args);
    const existing = (await b.list("sales-followups"))[0];
    expect(db.sql.prepare("SELECT id,next_attempt_at FROM callback_requests").all()).toEqual([{ id: existing.callback_id, next_attempt_at: existing.scheduled_at }]);
  });
  it("defers queued requests of every type overnight, including stale claims and retries", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T01:00:00Z"));
    env.TLIVR_SYSTEM_API_KEY = "mock";
    env.TLIVR_CALLBACK_EXTENSION_ID = "456";
    for (const [id, timing, source, status, attempts] of [["form", "now", "home_landing", "queued", 0], ["retry", "now", "pricing_join", "queued", 1], ["lesson", "scheduled", "lesson_followup", "dialing", 1]]) {
      db.sql.prepare("INSERT INTO callback_requests (id,phone,name,for_whom,goal,timing,source,consent_at,status,attempts,created_at,updated_at,next_attempt_at) VALUES (?,'0500000001','','self','',?,?,'2026-01-03',?,?,'2026-01-03','2026-01-03','2026-01-03')").run(id, timing, source, status, attempts);
    }
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await dispatchCallbacks(env)).toEqual({ skipped: "outside calling hours" });
    expect(fetcher).not.toHaveBeenCalled();
    const rows = db.sql.prepare("SELECT timing,source,status,next_attempt_at FROM callback_requests ORDER BY id").all();
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.status === "queued" && row.next_attempt_at === "2026-01-04T06:00:00.000Z")).toBe(true);
    expect(rows.map(row => row.source)).toEqual(["home_landing", "lesson_followup", "pricing_join"]);
  });
});

it("serves root options, mode and bots routes and a quota menu with no exhausted-lesson loop", async () => {
  const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/" } as Env;
  const call = (route: string, path: string, extra = "") => handleCallback(new Request(`https://x/v1/technoline/ivr/${route}?key=cb&PBXcallId=journeys&PBXnum=0765673575&PBXextensionPath=${encodeURIComponent(path)}&PBXphone=0500000001${extra}`), pbxEnv, settings(pbxEnv), route);
  // A stale saved quota copy does not authorize replay of the old native
  // trial-only clip or announce a route back to an exhausted lesson.
  await b.putSetting("ivr-copy", { quota: "שיעורי הניסיון הסתיימו. ללמידה הקישו 2." });
  const quota = { type: "simpleMenu", name: "isaacQuota", enabledKeys: "0,1,4",
    times: 2, timeout: 7, errorReturn: "ERROR", post: true, files: [menuRecording("ivr-quota-no-lesson", "https://x")] };
  expect(await call("quota", QUOTA_EXTENSION_PATH)).toMatchObject(quota);
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=1")).toMatchObject({ goTo: "/3" });
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=0")).toMatchObject({ goTo: "/" });
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=4")).toMatchObject({ goTo: "/4" });
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=2")).toMatchObject(quota);
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=ERROR")).toEqual({ type: "hangup" });
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&isaacQuota=7")).toMatchObject(quota);
  expect(await call("quota", QUOTA_EXTENSION_PATH, "&PBXcallStatus=HANGUP")).toEqual({ type: "hangup" });
  expect(await call("options", "/2", "&isaacOptions=1")).toMatchObject({ goTo: "/2/1" });
  expect(await call("options", "/2", "&isaacOptions=2")).toMatchObject({ goTo: "/2/2" });
  expect(await call("mode", "/2/2")).toMatchObject({ enabledKeys: "0,1,2,3", files:[menuRecording("ivr-approved-preferences", "https://x")] });
  expect(await call("mode", "/2/2", "&isaacLearningPref=3")).toMatchObject({ goTo: "/7" });
  expect(await call("bots", "/6")).toMatchObject({ goTo: "/2" });
  expect(await call("bots", "/6", "&isaacBotChoice=0")).toMatchObject({ goTo: "/2" });
});

describe("truthful education IVR choices and paused Yiddish translator menu",()=>{
  it("uses the verbatim verified personal menu recordings, not former menu wording",()=>{
    const expected:Record<string,string>={
      "root":PRIMARY_MAIN_PROMPT,"personal":PERSONAL_OPTIONS_PROMPT,"preferences":PERSONAL_LEARNING_PROMPT,
      "no-teacher":PERSONAL_NO_TEACHER,"teacher":DEFAULT_TEACHER_ONLY,
      "personal-back":"לאזור האישי הקישו אפס.","more-teachers":"למורים נוספים הקישו 9.","level-saved":LEVEL_SAVED,"topic-saved":TOPIC_SAVED,"unavailable-choice":CHOICE_UNAVAILABLE,
      "levels":"לרמה בסיסית הקישו אחת. לרמת ביניים הקישו שתיים. להעדפות הקישו אפס.",
      "all-levels":"לרמה בסיסית הקישו אחת. לרמת ביניים הקישו שתיים. לרמה מתקדמת הקישו שלוש. להעדפות הקישו אפס.",
      "topics":"לנושא מומלץ הקישו אחת. לחיי היום יום הקישו שתיים. לנדל״ן הקישו שלוש. להעדפות הקישו אפס.",
      "all-topics":"לנושא מומלץ הקישו אחת. לחיי היום יום הקישו שתיים. לנדל״ן הקישו שלוש. לטיולים בחו״ל הקישו ארבע. לעבודה ועסקים הקישו חמש. לקריירה הקישו שש. לבית ספר הקישו שבע. ללימודים הקישו שמונה. לנושאים נוספים הקישו תשע. להעדפות הקישו אפס.",
      "more-topics":"לטיסות הקישו אחת. לרפואה הקישו שתיים. לרכב הקישו שלוש. לעמוד הקודם הקישו תשע. להעדפות הקישו אפס.",
    };
    for(const [slug,script] of Object.entries(expected))expect(personalAudioReview[("ivr-approved-"+slug) as keyof typeof personalAudioReview]).toMatchObject({text:script,asr_verified_exact:true,ivr_static_map_candidate:true});
  });
  const pbx=(opts:Partial<Env>={})=>({...env,TLIVR_PROJECT_ENABLED:"true",TLIVR_CALLBACK_SECRET:"cb",TLIVR_SYSTEM_PHONE:"0765673575",TLIVR_PROJECT_PATH:"/",...opts}) as Env;
  const call=(e:Env,route:string,path:string,callId:string,extra:Record<string,string>={},phone="0500000001")=>handleCallback(new Request("https://x/v1/technoline/ivr/"+route+"?"+new URLSearchParams({key:"cb",PBXcallId:callId,PBXnum:"0765673575",PBXextensionPath:path,PBXphone:phone,...extra})),e,settings(e),route);
  it("serves actual preferences instead of unavailable course menu; stale mode keys cannot start or save",async()=>{
    const e=pbx();
    await b.savePreference("learner-a",{school_mode:"course",mode:"course"});
    const first=await call(e,"mode","/2/2","direction");
    expect(first).toMatchObject({name:"isaacLearningPref",enabledKeys:"0,1,2,3",files:[menuRecording("ivr-approved-preferences", "https://x")]});
    expect(await call(e,"mode","/2/2","direction",{isaacMode:"1"})).toMatchObject(first);
    expect((await b.loadContext("direction")).selected_bot).toBeUndefined();
    expect((await b.loadContext("preferences:learner-a")).school_mode).toBe("course");
    expect((await call(e,"school","/1","direct-fallback")).goTo).toBe("/7");
    expect((await b.loadContext("direct-fallback")).mode).toBe("free");
    const level=await call(e,"mode","/2/2","direction",{isaacLearningPref:"1","isaacLearningLevel":"3"});
    expect(level).toMatchObject({name:"isaacLearningLevel",enabledKeys:"0,1,2"});
    expect(level.files).toEqual([menuRecording("ivr-approved-levels", "https://x")]);
    expect(await call(e,"mode","/2/2","direction",{isaacLearningLevel:"3"})).toMatchObject(level);
    expect((await b.loadContext("preferences:learner-a")).level).toBeUndefined();
    expect(await call(e,"mode","/2/2","direction",{isaacLearningLevel:"2"})).toMatchObject({files:[menuRecording("ivr-approved-level-saved", "https://x"),menuRecording("ivr-approved-preferences", "https://x")]});
    const topic=await call(e,"mode","/2/2","direction",{isaacLearningPref:"2"});
    expect(topic).toMatchObject({name:"isaacLearningTopic",enabledKeys:"0,1,2,3"});
    expect(topic.files).toEqual([menuRecording("ivr-approved-topics", "https://x")]);
    expect(await call(e,"mode","/2/2","direction",{isaacLearningTopic:"3"})).toMatchObject({files:[menuRecording("ivr-approved-topic-saved", "https://x"),menuRecording("ivr-approved-preferences", "https://x")]});
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({level:"intermediate",topic:"property",mode:"free",school_mode:"free",track:"recommended"});
    expect((await call(e,"mode","/2/2","direction",{isaacLearningPref:"3"})).goTo).toBe("/7");
    expect(await b.loadContext("direction")).toMatchObject({mode:"free",selected_bot:"student",primary_teacher_entry:true});
  });
  it("keeps active course available via ordinary school entry, not a phantom personal-menu choice",async()=>{
    const e=pbx();
    await b.save("courses",{name:"Synthetic course",active:true,bot_id:"student",lessons:[{title:"Lesson 1"}]},"course-test");
    await b.save("enrollments",{customer_id:"learner-a",course_id:"course-test",status:"active",lesson_index:0},"enrollment-test");
    expect((await call(e,"school","/1","has-course")).goTo).toBe("/7");
    expect(await b.loadContext("has-course")).toMatchObject({mode:"course",selected_bot:"student"});
    expect((await call(e,"school","/1","other-course",{},"0500000002")).goTo).toBe("/7");
    expect(await b.loadContext("other-course")).toMatchObject({mode:"free"});
    expect(await call(e,"mode","/2/2","has-course")).toMatchObject({enabledKeys:"0,1,2,3",files:[menuRecording("ivr-approved-preferences", "https://x")]});
    await b.save("enrollments",{customer_id:"learner-a",course_id:"course-test",status:"completed",lesson_index:0},"enrollment-test");
    expect((await call(e,"school","/1","completed")).goTo).toBe("/7");
    expect((await b.loadContext("completed")).mode).toBe("free");
  });
  it("saves level and topic to the real active teacher and compiles next teacher input, replacing only selected material/grammar track",async()=>{
    const e=pbx();
    const material=await b.save(materialsKind("learner-a"),{name:"Synthetic",words:["book — ספר"]});
    const teacher=await b.save(teachersKind("learner-a"),{...config,level:"beginner",topic:"business",material_id:material.id});
    await b.savePreference("learner-a",{active_teacher:teacher.id,selected_bot:"student",track:"grammar",material_id:material.id});
    const cid="actual-settings";
    await call(e,"mode","/2/2",cid);
    await call(e,"mode","/2/2",cid,{isaacLearningPref:"1"});
    await call(e,"mode","/2/2",cid,{isaacLearningLevel:"2"});
    await call(e,"mode","/2/2",cid,{isaacLearningPref:"2"});
    await call(e,"mode","/2/2",cid,{isaacLearningTopic:"3"});
    expect(await b.record(teachersKind("learner-a"),teacher.id)).toMatchObject({level:"intermediate",topic:"property",material_id:""});
    expect(await b.record(materialsKind("learner-a"),material.id)).toBeTruthy();
    expect((await call(e,"mode","/2/2",cid,{isaacLearningPref:"3"})).goTo).toBe("/7");
    vi.spyOn(GeminiLive.prototype,"connect").mockResolvedValue(undefined);
    vi.spyOn(GeminiLive.prototype,"startGreeting").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"addContext").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"close").mockImplementation(()=>{});
    const tutor=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,e,settings(e),"owner") as any;
    for(const task of ["pbxToAi","aiToOutput","pacedOutput","watchdog"])vi.spyOn(tutor,task).mockResolvedValue(undefined);
    await tutor.run(JSON.stringify({type:"start",format:"pcm16;rate=8000;ch=1",token:"test-channel",callId:cid,caller:"0500000001"}),"student",false);
    expect(tutor.artifact.controls.lesson).toMatchObject({level:"intermediate",topic:"property",grammar:[]});
    expect(tutor.artifact.controls.lesson.material_status).toBeUndefined();
    expect(tutor.artifact.controls.lesson.vocabulary.every((t:any)=>t.domain==="property"&&t.level!=="fluent")).toBe(true);
  });
  it("checks actual paid entitlement and topic availability, pages without remapping stale keys, rechecks revoked access",async()=>{
    const e=pbx();
    db.sql.exec("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('paid-direction','learner-a','school-pace','school','paid-direction',119,0,200,'2999-01-01','2020-01-01')");
    await call(e,"mode","/2/2","paid-settings");
    expect(await call(e,"mode","/2/2","paid-settings",{isaacLearningPref:"1"})).toMatchObject({enabledKeys:"0,1,2,3",files:[menuRecording("ivr-approved-all-levels", "https://x")]});
    expect(await call(e,"mode","/2/2","paid-settings",{isaacLearningLevel:"3"})).toMatchObject({files:[menuRecording("ivr-approved-level-saved", "https://x"),menuRecording("ivr-approved-preferences", "https://x")]});
    const menu=await call(e,"mode","/2/2","paid-settings",{isaacLearningPref:"2"});
    expect(menu.enabledKeys).toContain("9");
    const page2=await call(e,"mode","/2/2","paid-settings",{isaacLearningTopic:"9"});
    expect(page2.files).toEqual([menuRecording("ivr-approved-more-topics", "https://x")]);
    expect(await call(e,"mode","/2/2","paid-settings",{isaacLearningTopic:"1"})).toMatchObject({files:[menuRecording("ivr-approved-topic-saved", "https://x"),menuRecording("ivr-approved-preferences", "https://x")]});
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({level:"fluent",topic:"flights"});
    const c=await applyLearnerControls(b,"learner-a",{id:"student",role:"teacher"},controlsFromSettings(false),undefined,"phone");
    expect(c.lesson).toMatchObject({level:"fluent",topic:"flights"});
    await call(e,"mode","/2/2","paid-revoked");
    await call(e,"mode","/2/2","paid-revoked",{isaacLearningPref:"1"});
    db.sql.prepare("DELETE FROM sales_receipts WHERE id='paid-direction'").run();
    const rejected=await call(e,"mode","/2/2","paid-revoked",{isaacLearningLevel:"3"});
    expect(rejected).toMatchObject({enabledKeys:"0,1,2"});
    expect(rejected.files).toEqual([menuRecording("ivr-approved-unavailable-choice", "https://x"),menuRecording("ivr-approved-levels", "https://x")]);
    // Do not overwrite the old preference just because access changed.
    expect((await b.loadContext("preferences:learner-a")).level).toBe("fluent");
    const other=await call(e,"mode","/2/2","new-call",{isaacLearningLevel:"3"});
    expect(other).toMatchObject({name:"isaacLearningPref"});
  });
  it.each(["beginner","intermediate","fluent"])("renders exact paid topic pages for actual catalog at level %s",async level=>{
    const e=pbx();
    db.sql.exec("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('paid-pages','learner-a','school-pace','school','paid-pages',119,0,200,'2999-01-01','2020-01-01')");
    await b.savePreference("learner-a",{level});
    await call(e,"mode","/2/2","pages");
    const first=await call(e,"mode","/2/2","pages",{isaacLearningPref:"2"});
    expect(first).toMatchObject({enabledKeys:"0,1,2,3,4,5,6,7,8,9",files:[menuRecording("ivr-approved-all-topics", "https://x")]});
    const second=await call(e,"mode","/2/2","pages",{isaacLearningTopic:"9"});
    expect(second).toMatchObject({enabledKeys:"0,1,2,3,9",files:[menuRecording("ivr-approved-more-topics", "https://x")]});
    db.sql.prepare("DELETE FROM sales_receipts WHERE id='paid-pages'").run();
    const stale=await call(e,"mode","/2/2","pages",{isaacLearningTopic:"1"});
    expect(stale).toMatchObject({enabledKeys:"0,1,2,3"});
    expect(stale.files).toEqual([menuRecording("ivr-approved-unavailable-choice", "https://x"),menuRecording("ivr-approved-topics", "https://x")]);
    expect((await b.loadContext("preferences:learner-a")).topic).toBeUndefined();
  });
  it.each(["course","free"] as const)("compiles the normal teacher prompt according to the actual selected routing mode: %s",async mode=>{
    await b.save("courses",{name:"Synthetic course",active:true,bot_id:"student",lessons:[{title:"COURSE_LESSON_MARKER"}]},"course-context");
    await b.save("enrollments",{customer_id:"learner-a",course_id:"course-context",status:"active",lesson_index:0},"enroll-context");
    await b.savePreference("learner-a",{mode});
    const callId="compile-"+mode;
    await startSchool(b,progress,settings(env),callId,"learner-a");
    vi.spyOn(GeminiLive.prototype,"connect").mockResolvedValue(undefined);
    vi.spyOn(GeminiLive.prototype,"startGreeting").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"addContext").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"close").mockImplementation(()=>{});
    const tutor=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,env,settings(env),"owner") as any;
    for(const task of ["pbxToAi","aiToOutput","pacedOutput","watchdog"])vi.spyOn(tutor,task).mockResolvedValue(undefined);
    await tutor.run(JSON.stringify({type:"start",format:"pcm16;rate=8000;ch=1",token:"test-channel",callId,caller:"0500000001"}),"student",false);
    const system=tutor.artifact.system_instruction;
    if(mode==="course") expect(system).toContain("COURSE_LESSON_MARKER"); else expect(system).not.toContain("COURSE_LESSON_MARKER");
    expect(system).toContain(mode==="course"?"Caller chose a structured lesson":"Routing mode: no assigned course selected");
  });
  it("only offers the actual default teacher, filters disabled teachers, and does not offer lesson choices with no available teacher",async()=>{
    const e=pbx();
    expect(await call(e,"teachers","/2/1","teacher-default")).toMatchObject({enabledKeys:"1,0",files:[
      {text:"בחירת מורה מתחילה שיעור. במהלך השיעור אפשר לבקש להחליף קול."},menuRecording("ivr-approved-teacher", "https://x")]});
    expect((await call(e,"teachers","/2/1","teacher-default",{isaacBotChoice:"1"})).goTo).toBe("/7");
    db.sql.prepare("UPDATE bots SET phone_enabled=0 WHERE role='teacher'").run();
    expect(await call(e,"teachers","/2/1","teacher-none")).toMatchObject({enabledKeys:"0",files:[menuRecording("ivr-approved-no-teacher", "https://x")]});
    expect(await call(e,"mode","/2/2","no-mode")).toMatchObject({enabledKeys:"0",files:[menuRecording("ivr-approved-no-teacher", "https://x")]});
    expect(await call(e,"mode","/2/2","no-mode",{isaacLearningPref:"3"})).toMatchObject({enabledKeys:"0"});
  });
  it("removes only paused Yiddish selection, disables stale key 3, preserves other languages and returns old menu when resumed",async()=>{
    const e=pbx({PHONE_YIDDISH_PAUSED:"on"});
    await b.savePreference("learner-a",{language:"English"});
    const menu=await call(e,"languages","/2/9","lang-paused");
    expect(menu).toMatchObject({enabledKeys:"0,1,2,4,5,6,7",files:[menuRecording("ivr-languages-paused", "https://x")]});
    const stale=await call(e,"languages","/2/9","lang-paused",{isaacLanguage:"3"});
    expect(stale).toMatchObject(menu);
    expect((await b.loadContext("preferences:learner-a")).language).toBe("English");
    expect((await b.loadContext("lang-paused")).selected_bot).toBeUndefined();
    expect((await call(e,"languages","/2/9","lang-paused",{isaacLanguage:"4"})).goTo).toBe("/7");
    expect(await b.loadContext("lang-paused")).toMatchObject({language:"Arabic",translation_yiddish_paused:true});
    expect((await b.loadContext("preferences:learner-a")).language).toBe("Arabic");
    const resumed=pbx({PHONE_YIDDISH_PAUSED:"off"});
    expect((await call(resumed,"languages","/2/9","lang-resumed")).enabledKeys).toBe("0,1,2,3,4,5,6,7");
    expect((await call(resumed,"languages","/2/9","lang-resumed",{isaacLanguage:"3"})).goTo).toBe("/7");
    expect(await b.loadContext("lang-resumed")).toMatchObject({language:"Yiddish",translation_yiddish_paused:false});
  });
  it("uses automatic Hebrew/English for a cached Yiddish target only while paused, preserves preference, rejects spoken stale selection",async()=>{
    const e=pbx({PHONE_YIDDISH_PAUSED:"on"});
    await b.savePreference("learner-a",{language:"Yiddish"});
    expect((await call(e,"translator","/9","cached-yiddish")).goTo).toBe("/7");
    expect(await b.loadContext("cached-yiddish")).toMatchObject({language:"",translation_target_was_paused:true});
    expect((await b.loadContext("preferences:learner-a")).language).toBe("Yiddish");
    expect(await quickOpening(b,"cached-yiddish")).toContain("תרגום ליידיש אינו זמין כרגע");
    expect(await runtimeContext(b,"cached-yiddish")).toContain("Yiddish target-language selection is temporarily unavailable");
    const id="cached-yiddish~synthetic";
    await b.saveContext(id,{quick_entry:"translation",language:""});
    const session=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,e,settings(e),"owner") as any;
    session.callId=id;session.customerId="learner-a";
    expect(await session.recordTool({name:"save_translation_language",args:{language:"Yiddish"}})).toBe(false);
    expect((await b.loadContext("preferences:learner-a")).language).toBe("Yiddish");
    expect(await session.recordTool({name:"save_translation_language",args:{language:"French"}})).toBe(true);
    expect((await b.loadContext("preferences:learner-a")).language).toBe("French");
  });
  it("does not announce language choices or persist requested language if no phone translator exists",async()=>{
    const e=pbx({PHONE_YIDDISH_PAUSED:"on"});
    db.sql.prepare("UPDATE bots SET phone_enabled=0 WHERE role='translator'").run();
    const first=await call(e,"languages","/2/9","translator-none");
    expect(first).toMatchObject({name:"isaacLanguage",enabledKeys:"0",files:[menuRecording("ivr-translator-unavailable", "https://x")]});
    expect(await call(e,"languages","/2/9","translator-none",{isaacLanguage:"4"})).toMatchObject(first);
    expect((await b.loadContext("preferences:learner-a")).language).toBeUndefined();
    expect(await call(e,"translator","/9","translator-none")).toMatchObject({name:"isaacTranslation",enabledKeys:"0",files:[menuRecording("ivr-translator-unavailable", "https://x")]});
  });
});

it("restricts Channel 14 live and Patriots archive to Isaac's phone only", async () => {
  const ch14Env = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/", CH14_RELAY_URL: "https://relay.example/ch14" } as Env;
  await db.sql.prepare("INSERT OR REPLACE INTO bots (id, label, role, enabled, phone_enabled, web_enabled, active_version, created_at, updated_at) VALUES ('voice-navigator', 'ערוץ 14 שידור חי', 'custom', 1, 1, 0, 1, '2026-10-26T15:14:46Z', '2026-10-26T15:14:46Z')").run();
  const call = (route: string, path: string, phone: string, extra = "") =>
    handleCallback(new Request(`https://x/v1/technoline/ivr/${route}?key=cb&PBXcallId=ch14-${phone}&PBXnum=0765673575&PBXextensionPath=${encodeURIComponent(path)}&PBXphone=${encodeURIComponent(phone)}${extra}`), ch14Env, settings(ch14Env), route);

  const otherOpts = await call("options", "/2", "0500000001");
  expect(otherOpts).toMatchObject({type:"simpleMenu",enabledKeys:"0,1,2,3,4,5",files:[menuRecording("ivr-approved-personal", "https://x")]});
  expect(await call("options","/2","0500000001","&isaacOptions=6")).toMatchObject({name:"isaacOptions"});
  expect(await call("bots","/2/6","0500000001")).toMatchObject({goTo:"/2"});
  // Old owner key 5 is not interpreted as radio or suppression before the new
  // menu is served. Once served, it is the same opt-out as any public caller.
  expect(await call("options","/2","0527180504","&isaacOptions=5")).toMatchObject({name:"isaacOptions",enabledKeys:"0,1,2,3,4,5"});
  expect(await call("options","/2","0527180504","&isaacOptions=5")).toMatchObject([{type:"simpleMessage"},{type:"hangup"}]);
  expect(await call("bots","/2/6","0527180504")).toMatchObject({goTo:"/2"});
  expect(await call("bots","/2/6","0527180504","&isaacBotChoice=1")).toMatchObject({goTo:"/2"});

  const sock = { send: vi.fn(), close: vi.fn() };
  const session = new TutorSession(sock as unknown as WebSocket, ch14Env, settings(ch14Env), crypto.randomUUID(), null);
  await session.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "ch14-deny", caller: "0500000001" }), "voice-navigator", false);
  expect(sock.send).toHaveBeenCalledWith(JSON.stringify({ type: "hangup" }));
});

it("routes private key 0 then 5 to Channel 14 without exposing it on the public menu", async () => {
  const radioEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_BODY_SECRET: "cb",
    TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/", TLIVR_ROUTER_CHANNEL: "test-router",
    CH14_RELAY_URL: "https://relay.example/ch14" } as Env;
  await db.sql.prepare("INSERT OR REPLACE INTO bots (id, label, role, enabled, phone_enabled, web_enabled, active_version, created_at, updated_at) VALUES ('voice-navigator', 'ערוץ 14 שידור חי', 'custom', 1, 1, 0, 1, '2026-10-26T15:14:46Z', '2026-10-26T15:14:46Z')").run();
  const call = (phone: string, callId: string, path = "/0/5", status = "", e = radioEnv, key = "cb") => handleCallback(
    new Request("https://x/v1/technoline/ivr/channel14-live", { method: "POST", body: new URLSearchParams({
      callback_key: key, PBXphone: phone, PBXcallId: callId, PBXnum: "0765673575",
      PBXextensionPath: path, PBXcallStatus: status,
    }) }), e, settings(e), "channel14-live");
  const store = new BusinessStore(env.DB);
  await expect(call("0500000001", "radio-other")).resolves.toMatchObject({ goTo: "/" });
  await expect(call("0527180504", "radio-public", "/2")).rejects.toMatchObject({ status: 404 });
  await expect(call("0527180504", "radio-bad-auth", "/0/5", "", radioEnv, "invalid")).rejects.toMatchObject({ status: 401 });
  await expect(call("0527180504", "radio-hangup", "/0/5", "HANGUP")).resolves.toEqual({ type: "hangup" });
  await expect(call("0527180504", "radio-offline", "/0/5", "", { ...radioEnv, CH14_RELAY_URL: undefined })).resolves.toMatchObject({ goTo: "/0" });
  for (const id of ["radio-other", "radio-public", "radio-bad-auth", "radio-hangup", "radio-offline"])
    await expect(store.loadContext(id)).resolves.toEqual({});
  await expect(call("+972527180504", "radio-owner")).resolves.toMatchObject({ type: "goTo", goTo: "/7" });
  await expect(store.loadContext("radio-owner")).resolves.toEqual({ selected_bot: "voice-navigator" });
});

it("keeps payment-blocked quota callbacks in 0/4 only, including stale keys after a status change", async () => {
  const blocked = vi.spyOn(BusinessStore.prototype, "schoolPaymentBlocked").mockResolvedValue(false);
  const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/" } as Env;
  const call = (extra = "") => handleCallback(new Request("https://x/v1/technoline/ivr/quota?key=cb&PBXcallId=declined&PBXnum=0765673575&PBXextensionPath=%2F88&PBXphone=0500000001" + extra), pbxEnv, settings(pbxEnv), "quota");
  expect(await call()).toMatchObject({ type: "simpleMenu", enabledKeys: "0,1,4" });
  blocked.mockResolvedValue(true);
  const onlySupport = { type: "simpleMenu", enabledKeys: "0,4",
    files: [menuRecording("ivr-payment-blocked", "https://x")] };
  expect(await call()).toMatchObject(onlySupport);
  for (const key of ["1", "2", "7"]) expect(await call("&isaacQuota=" + key)).toMatchObject(onlySupport);
  expect(await call("&isaacQuota=4")).toMatchObject({ type: "goTo", goTo: "/4" });
  expect(await call("&isaacQuota=0")).toMatchObject({ type: "goTo", goTo: "/" });
  expect(await call("&isaacQuota=ERROR")).toEqual({ type: "hangup" });
  expect(await call("&PBXcallStatus=HANGUP&isaacQuota=1")).toEqual({ type: "hangup" });
  blocked.mockRejectedValue(new Error("configuration unavailable"));
  expect(await call("&isaacQuota=1")).toMatchObject({ type: "simpleMenu", enabledKeys: "0,4",
    files: [{ text: "לא ניתן לאמת כרגע את מצב הגישה. לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס." }] });
  expect(await call("&isaacQuota=4")).toMatchObject({ type: "goTo", goTo: "/4" });
  expect(await call("&isaacQuota=0")).toMatchObject({ type: "goTo", goTo: "/" });
  expect(db.sql.prepare("SELECT COUNT(*) n FROM usage_allocations").get()?.n).toBe(0);
  expect(db.sql.prepare("SELECT COUNT(*) n FROM payment_orders").get()?.n).toBe(0);
});

it("blocks browser, PBX, and text calls at the shared budget without connecting to Gemini", async () => {
  env.GEMINI_DAILY_BUDGET_USD = "0.01";
  const connect = vi.spyOn(GeminiLive.prototype, "connect");
  const browser = { send: vi.fn(), close: vi.fn() };
  const phone = { send: vi.fn(), close: vi.fn() };
  const tutor = (socket: typeof browser, customerId?: string) => new TutorSession(
    socket as unknown as WebSocket, env, settings(env), crypto.randomUUID(), null, customerId ? { customerId, teacherId: "" } : undefined,
  );
  const start = { type: "start", format: "pcm16;rate=8000;ch=1" };
  await tutor(browser, "learner-a").run(JSON.stringify({ ...start, token: "portal", callId: "web-budget" }), "student", false);
  const phoneTutor = tutor(phone);
  const play = vi.spyOn(phoneTutor as any, "playFinalNotice").mockResolvedValue(undefined);
  await phoneTutor.run(JSON.stringify({ ...start, token: "test-channel", callId: "phone-budget", caller: "0500000002" }), "student", false);
  expect(browser.send).toHaveBeenCalledWith(JSON.stringify({ type: "hangup", reason: "gemini_budget_reached" }));
  expect(play).toHaveBeenCalledExactlyOnceWith("overload",false);
  expect(phone.send).toHaveBeenLastCalledWith(JSON.stringify({type:"transfer_extension",target:"/99/4"}));
  expect(db.sql.prepare("SELECT call_id FROM usage_allocations WHERE call_id IN ('web-budget','phone-budget')").all()).toEqual([]);
  expect((await request("/v1/bots/student/turn", tokenA, { text: "Hello" })).status).toBe(429);
  expect(connect).not.toHaveBeenCalled();
  expect((await request("/v1/admin/gemini-budget")).status).toBe(401);
  expect(await (await request("/v1/admin/gemini-budget", env.ADMIN_BEARER_SECRET)).json()).toMatchObject({
    daily_budget_usd: 0.01, active_jobs: 0, alert_state: "pending",
  });
});

it("admits paid browser, PBX, and text lessons over the daily Gemini cap", async () => {
  env.GEMINI_DAILY_BUDGET_USD = "0.01";
  const { id } = await b.save("packages", PackageSchema.parse({ name: "Paid minutes", product: "school", minutes: 60, price_ils: 39, active: true }));
  await b.receipt({ customer_id: "learner-a", package_id: id, reference: "paid-budget-test", amount_ils: 39 });
  const connect = vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValue(new Error("Test model unavailable"));
  const start = { type: "start", format: "pcm16;rate=8000;ch=1" };
  const browser = { send: vi.fn(), close: vi.fn() };
  await new TutorSession(browser as unknown as WebSocket, env, settings(env), crypto.randomUUID(), null, { customerId: "learner-a", teacherId: "" })
    .run(JSON.stringify({ ...start, token: "portal", callId: "paid-browser" }), "student", false);
  expect(connect).toHaveBeenCalledTimes(1);
  const phone = { send: vi.fn(), close: vi.fn() };
  const phoneTutor = new TutorSession(phone as unknown as WebSocket, env, settings(env), crypto.randomUUID());
  vi.spyOn(phoneTutor as any, "playFinalNotice").mockResolvedValue(undefined);
  await phoneTutor.run(JSON.stringify({ ...start, token: "test-channel", callId: "paid-phone", caller: "0500000001" }), "student", false);
  expect(connect).toHaveBeenCalledTimes(2);
  expect((await request("/v1/bots/student/turn", tokenA, { text: "Hello" })).status).toBe(502);
  expect(connect).toHaveBeenCalledTimes(3);
});

it("keeps complimentary minutes under the daily Gemini cap", async () => {
  env.GEMINI_DAILY_BUDGET_USD = "0.01";
  const { id } = await b.save("packages", PackageSchema.parse({ name: "Gift minutes", product: "school", minutes: 60, price_ils: 0, active: true }));
  await b.receipt({ customer_id: "learner-a", package_id: id, reference: "gift-budget-test", amount_ils: 0 });
  const connect = vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValue(new Error("Test model unavailable"));
  const phone = { send: vi.fn(), close: vi.fn() };
  const phoneTutor = new TutorSession(phone as unknown as WebSocket, env, settings(env), crypto.randomUUID());
  vi.spyOn(phoneTutor as any, "playFinalNotice").mockResolvedValue(undefined);
  await phoneTutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "gift-phone", caller: "0500000001" }), "student", false);
  expect(connect).not.toHaveBeenCalled();
});

it.each([2, 120])("plays the phone recording during Gemini startup (%s frames), without repeating or mixing with tutor audio", async setupFrames => {
  vi.useFakeTimers();
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  const recording = new Uint8Array(readFileSync(new FileURL("../../public/tutor-connecting.wav", import.meta.url)));
  const pcm = wavToPcm(recording);
  const recordingFrames = pcm.byteLength / FRAME_BYTES;
  expect(recordingFrames).toBeGreaterThan(3);
  expect(recordingFrames).toBeLessThan(120);
  const asset = vi.mocked(env.ASSETS.fetch).mockImplementation(async () => new Response(recording));
  vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ seconds: 240, mode: "free" });
  const connecting = deferred<void>();
  const setup = deferred<void>();
  vi.spyOn(GeminiLive.prototype, "connect").mockImplementation(() => {
    connecting.resolve();
    return setup.promise;
  });
  vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
  vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
  const sendAudio = vi.spyOn(GeminiLive.prototype, "sendAudio");
  const awaitingAudio = deferred<void>();
  const firstAudio = deferred<GeminiEvent>();
  vi.spyOn(GeminiLive.prototype, "next").mockImplementationOnce(() => {
    awaitingAudio.resolve();
    return firstAudio.promise;
  });
  const socket = { send: vi.fn(), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, settings(env), "owner");
  const running = tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "connecting-greeting", caller: "0500000001" }), "student", false);
  try {
    await connecting.promise;
    await vi.advanceTimersByTimeAsync(setupFrames * FRAME_MS);
    expect(asset).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: "https://assets.invalid/tutor-connecting.wav" }));
    const sent = socket.send.mock.calls.map(([frame]) => frame as Uint8Array);
    expect(Buffer.concat(sent)).toEqual(Buffer.from(pcm.subarray(0, setupFrames * FRAME_BYTES)));

    setup.resolve();
    await awaitingAudio.promise;
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(tutor.meter.outputAudioBytes).toBe(0);
    expect(sendAudio).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenLastCalledWith(setupFrames < recordingFrames ? pcm.slice(setupFrames * FRAME_BYTES, (setupFrames + 1) * FRAME_BYTES) : new Uint8Array(FRAME_BYTES));

    const modelPcm = new Uint8Array(FRAME_BYTES * 3).fill(23);
    firstAudio.resolve({ type: "audio", pcm24k: modelPcm });
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(socket.send).toHaveBeenLastCalledWith(new Uint8Array(FRAME_BYTES).fill(23));
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(socket.send).toHaveBeenLastCalledWith(new Uint8Array(FRAME_BYTES));
    expect(tutor.meter.outputAudioBytes).toBe(modelPcm.byteLength);
  } finally {
    setup.resolve();
    firstAudio.resolve({ type: "closed" });
    tutor.stop("caller_disconnected", true);
    await running;
  }
});

it("defaults blocked calls to the quota extension while preserving custom policy destinations", () => {
  expect(AccessPolicySchema.parse({}).blocked_extension).toBe("/88");
  expect(SCHOOL_FREE_POLICY.blocked_extension).toBe(QUOTA_EXTENSION_PATH);
  expect(AccessPolicySchema.parse({ blocked_extension: "/sales" }).blocked_extension).toBe("/sales");
  expect(() => AccessPolicySchema.parse({ blocked_extension: "" })).toThrow();
});

it.each(["/", "/99"])("routes payment-blocked school entry to the quota extension under %s", async projectPath => {
  vi.spyOn(b, "schoolPaymentBlocked").mockResolvedValue(true);
  expect(await startSchool(b, progress, { ...settings(env), projectPath }, "blocked-entry", "learner-a"))
    .toMatchObject({ type: "goTo", goTo: projectPath === "/" ? "/88" : "/99/88" });
});

it.each(["setup", "connected"])("plays the correct notice and exits at the %s hard time limit", async stage => {
  const controls = { ...controlsFromSettings(false), store_transcripts: false };
  await progress.createBot({ id: "isaac-basic", label: "Teacher", role: "teacher", description: "", audience: "general", channel_id: "isaac-channel", phone_enabled: true, web_enabled: true, enabled: true }, controls);
  vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ seconds: 1, mode: "free" });
  const timers = new Map<number, () => void>();
  const setTimer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay: number) => {
    timers.set(delay, callback);
    return setTimer(callback, delay);
  }) as typeof setTimeout);
  vi.spyOn(GeminiLive.prototype, "connect").mockImplementation(async () => {
    if (stage === "setup") timers.get(21000)!();
  });
  vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
  vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
  const socket = { send: vi.fn(), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, { ...settings(env), projectPath: "/" }, crypto.randomUUID());
  const play = vi.spyOn(tutor as any, "playFinalNotice").mockResolvedValue(undefined);
  vi.spyOn(tutor as any, "pbxToAi").mockResolvedValue(undefined);
  vi.spyOn(tutor as any, "aiToOutput").mockImplementation(async () => { timers.get(1000)!(); });
  vi.spyOn(tutor as any, "pacedOutput").mockResolvedValue(undefined);
  vi.spyOn(tutor as any, "watchdog").mockResolvedValue(undefined);
  await tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "isaac-channel", callId: "hard-limit", caller: "0500000002" }), "isaac-basic", false);
  expect(play).toHaveBeenCalledExactlyOnceWith(stage === "setup" ? "fault" : "renew",false);
  expect(socket.send).toHaveBeenLastCalledWith(transferCommand("/88"));
});

it.each([240, 10.788])("keeps the hard cut at a %s-second allowance if Gemini never ends", async seconds => {
  vi.spyOn(staticGoogle,"fixedTerminalWav").mockResolvedValue(wav(noticePcm("renew"),8000));
  vi.useFakeTimers();
  const controls = { ...controlsFromSettings(false), store_transcripts: false };
  await progress.createBot({ id: "isaac-basic", label: "Teacher", role: "teacher", description: "", audience: "general", channel_id: "isaac-channel", phone_enabled: true, web_enabled: true, enabled: true }, controls);
  vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ seconds, mode: "free" });
  vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
  vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
  vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
  const socket = { send: vi.fn(), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, { ...settings(env), projectPath: "/" }, crypto.randomUUID()) as any;
  const untilStopped = () => new Promise<void>(resolve => tutor.abort.signal.addEventListener("abort", () => resolve(), { once: true }));
  let ready!: () => void;
  const connected = new Promise<void>(resolve => { ready = resolve; });
  vi.spyOn(tutor, "pbxToAi").mockImplementation(untilStopped);
  vi.spyOn(tutor, "aiToOutput").mockImplementation(untilStopped);
  vi.spyOn(tutor, "pacedOutput").mockImplementation(untilStopped);
  vi.spyOn(tutor, "watchdog").mockImplementation(() => { ready(); return untilStopped(); });
  const running = tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "isaac-channel", callId: "quota-hard-limit", caller: "0500000002" }), "isaac-basic", false);
  await connected;
  await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
  expect(tutor.reason).toBe("");
  expect(socket.send).not.toHaveBeenCalledWith(transferCommand("/88"));
  await vi.advanceTimersByTimeAsync(1);
  expect(tutor.reason).toBe("hard_time_limit");
  expect(socket.send).not.toHaveBeenCalledWith(transferCommand("/88"));
  await vi.advanceTimersByTimeAsync(6000);
  await running;
  expect(tutor.reason).toBe("hard_time_limit");
  expect(socket.send).toHaveBeenNthCalledWith(1, noticePcm("renew").slice(0, FRAME_BYTES));
  expect(socket.send).toHaveBeenCalledWith(transferCommand("/88"));
});

it.each([
  ["/", undefined, "/88"], ["/99", undefined, "/99/88"],
  ["/", "main", "/"], ["/99", "main", "/99"],
  ["/", "school", "/1"], ["/99", "school", "/99/1"],
  ["/", "options", "/2"], ["/99", "options", "/99/2"],
])("routes quota closing under %s with destination %s to %s", async (projectPath, destination, expected) => {
  vi.useFakeTimers();
  const controls = { ...controlsFromSettings(false), store_transcripts: false };
  await progress.createBot({ id: "isaac-basic", label: "Teacher", role: "teacher", description: "", audience: "general", channel_id: "isaac-channel", phone_enabled: true, web_enabled: true, enabled: true }, controls);
  vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ seconds: 240, mode: "free" });
  vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
  vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
  vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
  const socket = { send: vi.fn(), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, { ...settings(env), projectPath }, crypto.randomUUID()) as any;
  vi.spyOn(tutor, "playFinalNotice").mockResolvedValue(undefined);
  vi.spyOn(tutor, "pbxToAi").mockResolvedValue(undefined);
  vi.spyOn(tutor, "aiToOutput").mockImplementation(async () => {
    tutor.controls.intake_pending = true;
    if (destination) expect(await tutor.recordTool({ name: "end_session", args: { reason: "caller_requested", destination } })).toBe(true);
    else tutor.stopForAllowance();
  });
  vi.spyOn(tutor, "pacedOutput").mockResolvedValue(undefined);
  vi.spyOn(tutor, "watchdog").mockResolvedValue(undefined);
  vi.spyOn(tutor, "drainFinalAudio").mockResolvedValue(undefined);
  await tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "isaac-channel", callId: "quota-goodbye~segment", caller: "0500000002" }), "isaac-basic", false);
  expect(tutor.reason).toBe(destination ? "model:caller_requested" : "hard_time_limit");
  expect(socket.send).toHaveBeenCalledWith(transferCommand(expected!));
});

it("routes a caller out of minutes to the quota menu even when Gemini is unavailable", async () => {
  env.GEMINI_BUDGET = { getByName: vi.fn() } as unknown as DurableObjectNamespace;
  await b.save("policies", { enabled: true, blocked_extension: "/99/3" }, "student");
  const socket = { send: vi.fn(), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, settings(env), crypto.randomUUID());
  await tutor.run(JSON.stringify({
    type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "phone-no-minutes", caller: "0500000002",
  }), "student", false);
  expect(socket.send).toHaveBeenCalledWith(transferCommand("/99/3"));
  expect(env.GEMINI_BUDGET.getByName).not.toHaveBeenCalled();
});

it("releases the shared Gemini slot before transferring to a PBX menu", async () => {
  const original = env.GEMINI_BUDGET.getByName(BUDGET_GUARD_NAME);
  const order: string[] = [];
  env.GEMINI_BUDGET = { getByName: () => ({
    fetch: async (url: string, init?: RequestInit) => {
      if (url.endsWith("/release")) order.push("release");
      return original.fetch(url, init);
    },
  }) } as unknown as DurableObjectNamespace;
  await progress.saveControls("student", { ...controlsFromSettings(false), session_end_action: "return_to_menu" });
  vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue(undefined);
  vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
  vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
  const socket = { send: vi.fn(() => order.push("transfer")), close: vi.fn() };
  const tutor = new TutorSession(socket as unknown as WebSocket, env, { ...settings(env), returnExtension: "/99" }, crypto.randomUUID());
  vi.spyOn(tutor as any, "aiToOutput").mockResolvedValue(undefined);
  await tutor.run(JSON.stringify({
    type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "phone-transfer", caller: "0500000002",
  }), "student", false);
  expect(socket.send).toHaveBeenCalledWith(transferCommand("/99"));
  expect(order).toEqual(["release", "transfer"]);
});

describe("IVR voicemail CRM", () => {
  const media = new Map<string, Uint8Array>();
  const mp3 = (frames = 100) => {
    const file = new Uint8Array(417 * frames);
    for (let i = 0; i < frames; i++) file.set([0xff, 0xfb, 0x90, 0xc0], 417 * i);
    return file;
  };
  const file = mp3();
  const run = vi.fn(async () => ({ text: "שלום, אשמח שתחזרו אליי." }));
  const download = vi.fn(async () => new Response(file, { headers: { "Content-Type": "audio/mp3" } }));
  const callback = (fileId?: string, phone = "0500000001", options: Record<string, string> = {}) => {
    const params = new URLSearchParams({
      PBXcallId: "call-" + (fileId ?? "prompt"), PBXnum: "0765673575",
      PBXextensionPath: "/4", PBXphone: phone, PBXcallStatus: "HANGUP",
      ...(fileId ? { FILEID_isaacMessage: fileId, DURATION_isaacMessage: "3" } : {}), ...options,
    });
    return worker.fetch(new Request("https://school.example/v1/technoline/ivr/service?key=cb", {
      method: "POST", body: params,
    }), env);
  };
  const admin = (path = "", token = "test-admin") => request("/v1/admin/crm/voicemails" + path, token);
  const items = async () => (await (await admin()).json() as { items: Array<{ id: string; status: string }> }).items;

  beforeEach(() => {
    media.clear();
    run.mockClear();
    download.mockClear();
    Object.assign(env, {
      TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_API_KEY: "test-pbx", TLIVR_PROJECT_ENABLED: "true",
      TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/",
      AI: { run },
      VOICEMAIL_AUDIO: {
        put: async (key: string, value: Uint8Array) => media.set(key, value),
        get: async (key: string) => media.has(key) ? { body: media.get(key) } : null,
      },
    });
    vi.stubGlobal("fetch", download);
  });

  it("prompts briefly for a message, then ingests a hangup exactly once and serves private audio", async () => {
    const prompt = await callback(undefined, "0500000001", { PBXcallStatus: "CALL" });
    const body = await prompt.json() as { files: unknown[] };
    expect(body).toMatchObject({ type: "record", hangupSave: "yes" });
    expect(body.files).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("תוקלט");
    expect(await (await callback("pbx-file-1")).json()).toEqual({ type: "hangup" });
    expect(await (await callback("pbx-file-1")).json()).toEqual({ type: "hangup" });
    const [job] = await items();
    expect(job).toMatchObject({ status: "pending", customer_id: "learner-a" });
    await Promise.all([dispatchVoicemails(env), processVoicemail(env, job.id)]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(expect.stringContaining("action=fileDownload&audio=pbx-file-1"), expect.any(Object));
    expect(download).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: { "User-Agent": "speakcall-voicemails/1.0", Accept: "audio/mpeg, audio/mp3" },
      redirect: "manual",
    }));
    expect(run).toHaveBeenCalledExactlyOnceWith("@cf/openai/whisper-large-v3-turbo",
      expect.objectContaining({ language: "he", task: "transcribe", vad_filter: true }));
    expect(await items()).toMatchObject([{ status: "ready", audio_ready: 1, transcript: "שלום, אשמח שתחזרו אליי." }]);
    expect((await admin("", tokenA)).status).toBe(401);
    expect((await admin(`/${job.id}/audio`, tokenA)).status).toBe(401);
    const audio = await admin(`/${job.id}/audio`);
    expect(audio.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(file);
  });

  it("follows Technoline's redirect to its R2 audio but no other host", async () => {
    const r2 = "https://pbx-files.example.r2.cloudflarestorage.com/webmp3/pbx-redirect.mp3?X-Amz-Signature=x";
    download.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { Location: r2 } }));
    await callback("pbx-redirect");
    await dispatchVoicemails(env);
    expect(download).toHaveBeenNthCalledWith(2, r2, expect.objectContaining({ redirect: "manual" }));
    expect(await items()).toMatchObject([{ status: "ready", audio_ready: 1 }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      download.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/a.mp3" } }));
      await callback("pbx-offsite");
      await dispatchVoicemails(env);
      await dispatchVoicemails(env);
      expect((download.mock.calls as unknown as Array<[string]>).map(([url]) => url).filter(url => url.includes("evil"))).toEqual([]);
      expect((await items())[0]).toMatchObject({ status: "download_failed" });
    } finally {
      warn.mockRestore();
      download.mockImplementation(async () => new Response(file, { headers: { "Content-Type": "audio/mp3" } }));
    }
  });

  it("does not transcribe invalid routes, IDs, durations, or oversized audio", async () => {
    await callback("outside-service", "0500000001", { PBXextensionPath: "/2" });
    await callback("untrusted/path");
    await callback("too-long", "0500000001", { DURATION_isaacMessage: "61" });
    expect(await items()).toEqual([]);
    await callback("over-duration");
    await callback("over-bytes");
    download.mockImplementation(async (url?: string) => new Response(
      url?.includes("over-duration") ? mp3(2310) : new Uint8Array(1_000_001), { headers: { "Content-Type": "audio/mpeg" } }));
    await dispatchVoicemails(env);
    download.mockImplementation(async () => new Response(file, { headers: { "Content-Type": "audio/mp3" } }));
    expect((await items()).map(job => job.status)).toEqual(["invalid_audio", "invalid_audio"]);
    expect(media.size).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["download_failed", "Voicemail download failed", { http_status: 403 }],
    ["storage_failed", "Voicemail R2 write failed", undefined],
  ])("retries once and exposes %s without transcribing", async (status, message, details) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await callback("failed-recording");
      if (status === "download_failed") {
        const reject = () => new Response("upstream response that must not be logged", { status: 403 });
        download.mockImplementationOnce(async () => reject()).mockImplementationOnce(async () => reject());
      } else {
        vi.spyOn(env.VOICEMAIL_AUDIO!, "put").mockRejectedValue(new Error("R2 details that must not be logged"));
      }
      await dispatchVoicemails(env);
      expect(await items()).toMatchObject([{ status: "pending", audio_ready: 0 }]);
      await dispatchVoicemails(env);
      expect(await items()).toMatchObject([{ status, audio_ready: 0 }]);
      await dispatchVoicemails(env);
      expect(download).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls).toEqual(Array.from({ length: 2 }, () => details ? [message, details] : [message]));
      expect(run).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("charges failed attempts to the daily quota, normalizes caller IDs, and keeps all valid audio", async () => {
    run.mockRejectedValueOnce(new Error("provider unavailable"));
    for (const [i, phone] of ["0500000001", "+972500000001", "050-000-0001", "0500000001"].entries()) {
      await callback("caller-" + i, phone);
      await dispatchVoicemails(env);
    }
    expect(run).toHaveBeenCalledTimes(3);
    expect(media.size).toBe(4);
    expect((await items()).map(job => job.status).sort()).toEqual(["quota_exceeded", "ready", "ready", "transcription_failed"]);
  });

  it("reserves the final global minute once even with concurrent callers", async () => {
    const today = new Date().toISOString().slice(0, 10);
    db.sql.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<99)
      INSERT INTO ivr_voicemails (id,system_phone,file_id,customer_id,caller_key,created_at,intake_day,status,transcription_day,reserved_seconds)
      SELECT 'seed-'||i,'test','seed-'||i,'unlinked','caller-'||i,'1970-01-01',?,'ready',?,60 FROM n`).run(today, today);
    download.mockResolvedValueOnce(new Response(mp3(2296), { headers: { "Content-Type": "audio/mpeg" } }));
    download.mockResolvedValueOnce(new Response(mp3(2296), { headers: { "Content-Type": "audio/mpeg" } }));
    await callback("global-one", "0500000001");
    await callback("global-two", "0500000002");
    await dispatchVoicemails(env);
    expect(run).toHaveBeenCalledTimes(1);
    expect(media.size).toBe(2);
    expect((await items()).slice(0, 2).map(job => job.status).sort()).toEqual(["quota_exceeded", "ready"]);
    expect((await (await admin()).json() as { next: string }).next).toBeTruthy();
    expect(db.sql.prepare("SELECT SUM(reserved_seconds) AS total FROM ivr_voicemails").get()?.total).toBe(6_000);
  });
});

describe("approved pricing catalog", () => {
  it("migrates the old opening allowance without changing other products, overrides, or monthly calls", async () => {
    await b.save("policies", { ...SCHOOL_FREE_POLICY, opening_seconds: 600 }, "legacy");
    await b.save("policies", { ...SCHOOL_FREE_POLICY, opening_seconds: 180 }, "custom");
    await b.save("policies", { ...SCHOOL_FREE_POLICY, product: "translator", opening_seconds: 600 }, "translator");
    db.sql.exec(readFileSync(new FileURL("../migrations/0019_seven_minute_opening.sql", import.meta.url), "utf8"));
    expect(await b.record("policies", "legacy")).toMatchObject({ opening_seconds: 420, free_calls_month: 2, free_call_seconds: 300 });
    expect(await b.record("policies", "custom")).toMatchObject({ opening_seconds: 180 });
    expect(await b.record("policies", "translator")).toMatchObject({ opening_seconds: 600 });
  });
  it("activates the approved school catalog and mirrors accurate billing types", async () => {
    const { enableStartIntro } = await import("./start-intro-fixture");
    enableStartIntro(db.sql);
    for (const pkg of PRICING_PACKAGES.filter(p => p.product === "school")) {
      expect(PackageSchema.parse(await b.record("packages", pkg.id))).toEqual(PackageSchema.parse(pkg));
      const plan = db.sql.prepare("SELECT * FROM plans WHERE id=?").get(pkg.id)!;
      expect([plan.billing, plan.price_agorot, plan.included_minutes]).toEqual([pkg.billing, pkg.price_ils * 100, pkg.minutes]);
    }
    await b.save("packages", PackageSchema.parse(PRICING_PACKAGES[0]), "school-step");
    expect(db.sql.prepare("SELECT billing FROM plans WHERE id='school-step'").get()?.billing).toBe("monthly");
  });

  it("retires legacy school offers without deleting history or changing translator packages", async () => {
    await b.save("packages", { name: "ישן", product: "school", price_ils: 220, minutes: 100, validity_days: 30, active: true }, "pkg_starter");
    await b.save("packages", PRICING_PACKAGES.find(p => p.product === "translator")!, "pkg_translator_free");
    const translator = await b.record("packages", "pkg_translator_free");
    db.sql.exec(readFileSync(new FileURL("../migrations/0010_pricing_v2.sql", import.meta.url), "utf8"));
    expect((await b.list("packages")).some(p => p.id === "pkg_starter")).toBe(false);
    expect(await b.record("packages", "pkg_starter")).toMatchObject({ minutes: 100, active: false, retired: true });
    expect(await b.record("packages", "pkg_translator_free")).toEqual(translator);
  });

  it("blocks direct and hidden purchase and manual wallet grants for representative-only offers", async () => {
    for (const pkg of PRICING_PACKAGES.filter(p => !p.automated_purchase)) {
      await expect(new PaymentStore(b).create("buy-" + pkg.id, "learner-a", pkg.id, true)).rejects.toThrow("נציג");
      await expect(b.receipt({ customer_id: "learner-a", package_id: pkg.id, reference: "manual:" + pkg.id, amount_ils: pkg.price_ils })).rejects.toThrow("נציג");
    }
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM payment_orders").get()?.n).toBe(0);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM sales_receipts").get()?.n).toBe(0);
  });

  it("keeps top-up and translator one-time orders available without a subscription", async () => {
    const translator = PRICING_PACKAGES.find(p => p.product === "translator")!;
    await b.save("packages", translator, translator.id);
    for (const [id, amount, minutes, days] of [["school-topup", 3900, 60, 30], [translator.id, 42000, 600, 90]] as const) {
      const order = await new PaymentStore(b).create("buy-" + id, "learner-a", id);
      expect(order.amount_agorot).toBe(amount);
      expect(JSON.parse(order.snapshot)).toMatchObject({ minutes, validity_days: days });
      expect(await new PaymentStore(b).issue("buy-" + id)).toBe(true);
      const data = { MosadNumber: "7019554", Groupe: "dibura-" + order.id, TransactionId: String(amount), Confirmation: "approved", Currency: "1", Amount: amount / 100 };
      expect(await new PaymentStore(b).settle(data, "7019554")).toMatchObject({ paid: true, package_id: id });
      expect(await new PaymentStore(b).settle(data, "7019554")).toMatchObject({ duplicate: true });
    }
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM sales_receipts").get()?.n).toBe(2);
    expect(await b.reserveCall("learner-a", "student", "topup-call", 1800)).toEqual({ seconds: 900, mode: "paid" });
  });

  it("grants one opening lesson across teachers then two five-minute calls each month", async () => {
    await b.save("policies", SCHOOL_FREE_POLICY, "student");
    await b.save("policies", SCHOOL_FREE_POLICY, "another-teacher");
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(7);
    expect(await b.reserveCall("learner-a", "student", "opening", 1800)).toMatchObject({ seconds: 420, mode: "free" });
    await b.settleCall("opening", 420);
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(0);
    for (const id of ["free-a", "free-b"]) {
      expect(await b.reserveCall("learner-a", "another-teacher", id, 1800)).toMatchObject({ seconds: 300, mode: "free" });
      await b.settleCall(id, 300);
    }
    expect(await b.reserveCall("learner-a", "student", "exhausted", 1800)).toMatchObject({ seconds: 0, mode: "blocked" });
    db.sql.prepare("UPDATE usage_allocations SET created_at='2000-01-01' WHERE product='school'").run();
    expect(await b.reserveCall("learner-a", "student", "next-month", 1800)).toMatchObject({ seconds: 300, mode: "free" });
  });

  it("does not grant anonymous trials, retries zero-billed failures, and validates ranges", async () => {
    await b.save("policies", SCHOOL_FREE_POLICY, "student");
    expect(await b.reserveCall("anonymous-hidden", "student", "hidden", 1800)).toMatchObject({ seconds: 0 });
    await b.reserveCall("learner-a", "student", "failed-opening", 1800);
    await b.settleCall("failed-opening", 0);
    expect(await b.reserveCall("learner-a", "student", "retry", 1800)).toMatchObject({ seconds: 420 });
    expect(PackageSchema.safeParse({ ...PRICING_PACKAGES[0], max_call_minutes: 0 }).success).toBe(false);
    expect(PackageSchema.safeParse({ ...PRICING_PACKAGES[0], billing: "invalid" }).success).toBe(false);
    expect(PackageSchema.safeParse({}).success).toBe(false);
  });

  it.each([0, 1, 59])("restores the opening lesson after only %s billed seconds", async seconds => {
    await b.reserveCall("learner-a", "student", "short-opening", 1800);
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(0);
    await b.settleCall("short-opening", seconds);
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(7);
    expect(await b.reserveCall("learner-a", "student", "retry-opening", 1800)).toMatchObject({ seconds: 420 });
  });

  it("redeems the opening lesson at sixty billed seconds", async () => {
    await b.reserveCall("learner-a", "student", "opening-boundary", 1800);
    await b.settleCall("opening-boundary", 60);
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(0);
    expect(await b.reserveCall("learner-a", "student", "after-opening", 1800)).toMatchObject({ seconds: 300 });
  });

  it("does not advertise free limits when all school policies are disabled", async () => {
    await b.save("policies", { ...SCHOOL_FREE_POLICY, enabled: false }, "student");
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ limited: false, opening_minutes: 0, free_calls_left: 0 });
    expect(await b.reserveCall("learner-a", "student", "disabled-policy", 1800)).toEqual({ seconds: 1800, mode: "unrestricted" });
  });

  it("uses the free fallback only when no school policy exists", async () => {
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ limited: true, opening_minutes: 7, free_calls_left: 2 });
    await b.save("policies", { product: "translator", enabled: false }, "translator");
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ limited: true, opening_minutes: 7 });
    await b.save("policies", { ...SCHOOL_FREE_POLICY, enabled: false }, "student");
    await b.save("policies", SCHOOL_FREE_POLICY, "another-teacher");
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ limited: true, opening_minutes: 7 });
  });

  it("keeps the opening lesson available after text allowances are used", async () => {
    for (const id of ["text-a", "text-b"]) {
      expect(await b.reserveCall("learner-a", "student", id, 120, "text")).toMatchObject({ seconds: 120 });
      await b.settleCall(id, 120);
    }
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(7);
    expect(await b.reserveCall("learner-a", "student", "text-c", 120, "text")).toMatchObject({ seconds: 0 });
    expect(await b.reserveCall("learner-a", "student", "voice-opening", 1800)).toMatchObject({ seconds: 420 });
  });
});

describe("public callback quota", () => {
  it.each(["now", "scheduled"])("rejects the internal lesson source on public %s requests", async timing => {
    const response = await request("/v1/public/callback", "", {
      name: "Callback test", phone: "0500000001", timing, source: " lesson_followup ", for_whom: "self", consent: true,
    });
    expect(response.status).toBe(422);
    expect(db.sql.prepare("SELECT * FROM callback_requests").all()).toEqual([]);
    expect(db.sql.prepare("SELECT * FROM api_quota WHERE api GLOB 'public-callback:*'").all()).toEqual([]);
  });
  it("does not let a scheduled lesson swallow an immediate website callback", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
    await recordSalesTool(b, "learner-a", "booked", "schedule_next_lesson", { day: "tomorrow", part_of_day: "morning" });
    env.TLIVR_SYSTEM_API_KEY = "mock";
    env.TLIVR_CALLBACK_EXTENSION_ID = "456";
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "OK", errorCode: 0 }));
    vi.stubGlobal("fetch", fetcher);
    const body = { name: "Callback test", phone: "0500000001", timing: "now", source: "home_landing", for_whom: "self", consent: true };
    const first = await request("/v1/public/callback", tokenA, body);
    expect(first.status).toBe(201);
    const result = await first.json() as any;
    expect(result).toMatchObject({ status: "dialed" });
    expect(result.duplicate).toBeUndefined();
    expect(db.sql.prepare("SELECT id FROM callback_requests").all()).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const duplicate = await (await request("/v1/public/callback", tokenA, body)).json();
    expect(duplicate).toMatchObject({ duplicate: true, id: result.id });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not spend the quota on repeat submissions for an existing callback", async () => {
    const submit = (number: number) => request("/v1/public/callback", tokenA, {
      name: "Callback test", phone: "050000000" + number, timing: "now", for_whom: "self", consent: true,
    });
    const initial = await submit(1);
    expect(initial.status).toBe(201);
    const { id } = await initial.json() as { id: string };
    for (let retry = 0; retry < 4; retry++) {
      const repeat = await submit(1);
      expect(repeat.status).toBe(200);
      expect(await repeat.json()).toEqual({ ok: true, id, duplicate: true });
    }
    expect((await submit(2)).status).toBe(201);
    expect((await submit(3)).status).toBe(201);
    expect((await submit(4)).status).toBe(429);
    expect((await submit(1)).status).toBe(200);
  });

  it("atomically limits valid submissions per connecting IP across hostnames", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-12T10:15:30Z"));
    const submit = (i: number, ip: string, isValid = true) => worker.fetch(new Request(
      "https://" + (i % 2 ? "www.speakcall.app/english" : "speakcall.app") + "/v1/public/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, "X-Forwarded-For": "198.51.100." + i },
        body: JSON.stringify({ name: "Callback test", phone: "050000000" + i, timing: "scheduled", for_whom: "self", consent: isValid }),
      }), env);
    expect((await submit(0, "192.0.2.1", false)).status).toBe(422);
    const responses = await Promise.all([1, 2, 3, 4, 5].map(i => submit(i, "192.0.2.1")));
    expect(responses.map(r => r.status).sort()).toEqual([201, 201, 201, 429, 429]);
    expect(responses.find(r => r.status === 429)?.headers.get("Retry-After")).toBe("2670");
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM callback_requests").get()?.n).toBe(3);
    expect((await submit(6, "192.0.2.2")).status).toBe(201);
    await cleanupCallbackQuota(env);
    expect((await submit(7, "192.0.2.1")).status).toBe(429);
    vi.mocked(Date.now).mockReturnValue(Date.parse("2026-12-12T11:00:00Z"));
    await cleanupCallbackQuota(env);
    expect(db.sql.prepare("SELECT api FROM api_quota").all()).toEqual([]);
    expect((await submit(8, "192.0.2.1")).status).toBe(201);
  });
});

describe("call minute reservations", () => {
  async function buyMinute() {
    const { id: packageId } = await b.save("packages", PackageSchema.parse({ name: "One minute", product: "school", minutes: 1, price_ils: 1, active: true }));
    return b.receipt({ customer_id: "learner-a", package_id: packageId, reference: "test-minute", amount_ils: 1 });
  }

  const reserve = (callId: string, seconds = 60, customer = "learner-a") => b.reserveCall(customer, "student", callId, seconds);

  it.each([[-1, false], [0, true], [420, true], [3600, true], [3601, false], [1.5, false]])(
    "validates a trial pool of %s seconds", (trial_total_seconds, valid) => {
      expect(AccessPolicySchema.safeParse({ trial_total_seconds }).success).toBe(valid);
    },
  );

  it.each([[120, 300], [240, 180]])("carries an opening billed at %s seconds into a %s-second free call", async (opening, remaining) => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 2, free_call_seconds: 420, trial_total_seconds: 420 }, "student");
    expect(await reserve("pool-opening", 600)).toMatchObject({ mode: "free", seconds: 240 });
    await b.settleCall("pool-opening", opening);
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ opening_minutes: 0, free_call_minutes: remaining / 60, free_calls_left: 1 });
    expect(await reserve("pool-free", 600)).toMatchObject({ mode: "free", seconds: remaining });
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ free_call_minutes: 0, free_calls_left: 0 });
    await b.settleCall("pool-free", remaining);
    expect(await reserve("pool-exhausted", 600)).toMatchObject({ mode: "blocked", seconds: 0 });
  });

  it("caps the voice opening by trial time already used in text", async () => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 2, free_call_seconds: 420, trial_total_seconds: 420 }, "student");
    expect(await b.reserveCall("learner-a", "student", "pool-text", 600, "text")).toMatchObject({ mode: "free", seconds: 420 });
    await b.settleCall("pool-text", 300);
    expect(await reserve("pool-voice-opening", 600)).toMatchObject({ mode: "free", seconds: 120 });
  });

  it.each([undefined, 0])("preserves separate opening and free allowances with trial_total_seconds=%s", async trial_total_seconds => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 2, free_call_seconds: 420, trial_total_seconds }, "student");
    expect(await reserve("legacy-opening", 600)).toMatchObject({ seconds: 240 });
    await b.settleCall("legacy-opening", 120);
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ free_call_minutes: 7, free_calls_left: 2 });
    expect(await reserve("legacy-free", 600)).toMatchObject({ seconds: 420 });
  });

  it.each([0, 0.788, 1, 9, 10])("requires at least one of the %s remaining trial seconds", async remaining => {
    await b.save("policies", { enabled: true, free_calls_month: 10, free_call_seconds: 420, trial_total_seconds: 420 }, "student");
    expect(await reserve("used-pool", 600)).toMatchObject({ seconds: 420 });
    await b.settleCall("used-pool", 420 - remaining);
    const summary = await b.accessSummary("learner-a", []);
    expect(summary.free_calls_left).toBe(remaining >= 1 ? 1 : 0);
    expect(summary.free_call_minutes).toBeCloseTo(remaining / 60);
    const allocation = await reserve("last-pool", 600);
    expect(allocation.mode).toBe(remaining >= 1 ? "free" : "blocked");
    expect(allocation.seconds).toBeCloseTo(remaining >= 1 ? remaining : 0);
  });

  it.each([0, 1])("carries fractional trial seconds to a third call with free_calls_month=%s", async free_calls_month => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month, free_call_seconds: 10, trial_total_seconds: 420 }, "student");
    expect(await reserve("trial-opening", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
    await b.settleCall("trial-opening", 240);
    expect(await reserve("trial-followup", 600)).toEqual({ mode: "free", seconds: 180, free_followup: false });
    await b.settleCall("trial-followup", 169.212);
    const summary = await b.accessSummary("learner-a", []);
    expect(summary).toMatchObject({ opening_minutes: 0, free_calls_left: 1 });
    expect(summary.free_call_minutes).toBeCloseTo(10.788 / 60);
    const third = await reserve("trial-third", 60);
    expect(third.mode).toBe("free");
    expect(third.seconds).toBeCloseTo(10.788);
    expect(await reserve("trial-overlap")).toEqual({ mode: "busy", seconds: 0 });
    await b.settleCall("trial-third", 60);
    expect(await reserve("trial-used")).toMatchObject({ mode: "blocked", seconds: 0 });
  });

  it.each(["voice", "text"] as const)("caps the %s trial follow-up by maxSeconds and retains the unused remainder", async channel => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 0, free_call_seconds: 10, trial_total_seconds: 420 }, "student");
    expect(await reserve("capped-opening", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
    await b.settleCall("capped-opening", 240);
    expect(await b.reserveCall("learner-a", "student", "capped-followup", 60, channel)).toEqual({ mode: "free", seconds: 60, free_followup: true });
    await b.settleCall("capped-followup", 20);
    const summary = await b.accessSummary("learner-a", []);
    expect(summary.free_calls_left).toBe(1);
    expect(summary.free_call_minutes).toBeCloseTo(160 / 60);
    expect(await b.reserveCall("learner-a", "student", "capped-again", 30, channel)).toEqual({ mode: "free", seconds: 30, free_followup: true });
  });

  it.each([0, 240])("blocks a half-second tail with opening_seconds=%s", async opening_seconds => {
    await b.save("policies", { enabled: true, opening_seconds, free_calls_month: 1, trial_total_seconds: 420 }, "student");
    await db.prepare("INSERT INTO usage_allocations VALUES (?,?,?,NULL,420,419.5,?)")
      .bind("half-second-used", "learner-a", "school", new Date().toISOString()).run();
    expect((await b.accessSummary("learner-a", [])).free_calls_left).toBe(0);
    expect(await reserve("half-second-tail", 600)).toMatchObject({ mode: "blocked", seconds: 0 });
    expect(db.sql.prepare("SELECT 1 FROM usage_allocations WHERE call_id='half-second-tail'").get()).toBeUndefined();
  });

  it("carries a fifty-second opening through short calls until the lifetime trial is exhausted", async () => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 1, free_call_seconds: 60, trial_total_seconds: 420 }, "student");
    expect(await reserve("trial-hidden", 600, "anonymous-hidden")).toMatchObject({ mode: "blocked", seconds: 0 });
    expect(await reserve("trial-short-opening", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
    await b.settleCall("trial-short-opening", 50);
    let remaining = 370;
    for (const [i, billed] of [20, 15, 0, 110, 50, 100, 74, 1].entries()) {
      const id = "trial-short-" + i;
      const allocation = await reserve(id, 120);
      expect(allocation.mode).toBe("free");
      expect(allocation.seconds).toBeCloseTo(Math.min(120, remaining));
      await b.settleCall(id, billed);
      remaining -= billed;
      const summary = await b.accessSummary("learner-a", []);
      expect(summary.opening_minutes).toBe(0);
      expect(summary.free_call_minutes).toBeCloseTo(remaining / 60);
      expect(summary.free_calls_left).toBe(remaining >= 1 ? 1 : 0);
    }
    expect(remaining).toBe(0);
    expect(await reserve("trial-exhausted")).toMatchObject({ mode: "blocked", seconds: 0 });
    db.sql.prepare("UPDATE usage_allocations SET created_at='2000-01-01'").run();
    expect(await reserve("trial-next-month")).toMatchObject({ mode: "blocked", seconds: 0 });
  });

  it("preserves finite-trial opening eligibility after cancelled and zero-billed attempts", async () => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 0, trial_total_seconds: 420 }, "student");
    expect(await reserve("trial-cancelled", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
    await b.cancelCallReservation("trial-cancelled");
    expect(await reserve("trial-zero", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
    await b.settleCall("trial-zero", 0);
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ opening_minutes: 4, free_calls_left: 1, free_call_minutes: 7 });
    expect(await reserve("trial-retry", 600)).toEqual({ mode: "free", seconds: 240, free_followup: true });
  });

  it.each([undefined, 0])("retains non-trial opening retries and monthly call limits with trial_total_seconds=%s", async trial_total_seconds => {
    await b.save("policies", { enabled: true, opening_seconds: 240, free_calls_month: 1, free_call_seconds: 420, trial_total_seconds }, "student");
    expect(await reserve("monthly-opening", 600)).toMatchObject({ seconds: 240 });
    await b.settleCall("monthly-opening", 50);
    expect(await reserve("monthly-retry", 600)).toMatchObject({ seconds: 240 });
    await b.settleCall("monthly-retry", 60);
    expect(await reserve("monthly-followup", 60)).toMatchObject({ seconds: 60 });
    await b.settleCall("monthly-followup", 1);
    expect(await reserve("monthly-blocked")).toMatchObject({ mode: "blocked", seconds: 0 });
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ opening_minutes: 0, free_calls_left: 0 });
    db.sql.prepare("UPDATE usage_allocations SET created_at='2000-01-01' WHERE product='school'").run();
    expect(await reserve("monthly-renewed", 60)).toMatchObject({ mode: "free", seconds: 60 });
  });

  it("counts outstanding pool reservations atomically and allocates only the lifetime remainder", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T10:00:00Z"));
    await b.save("policies", { enabled: true, free_calls_month: 10, free_call_seconds: 420, trial_total_seconds: 420 }, "student");
    await db.prepare("INSERT INTO usage_allocations VALUES (?,?,?,NULL,300,NULL,?)")
      .bind("stale-pool", "learner-a", "school", "2026-12-12T10:00:00Z").run();
    vi.setSystemTime(new Date("2026-12-13T10:00:00Z"));
    const calls = await Promise.all([reserve("pool-one", 100), reserve("pool-two", 100)]);
    expect(calls.map(call => call.seconds).sort((a, b) => a - b)).toEqual([0, 100]);
    await b.settleCall(calls[0].seconds ? "pool-one" : "pool-two", 100);
    expect(await reserve("pool-last", 100)).toMatchObject({ seconds: 20 });
  });

  it("excludes other customers, products and paid allocations from the trial pool", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T10:00:00Z"));
    await b.save("policies", { enabled: true, free_calls_month: 2, free_call_seconds: 420, trial_total_seconds: 420 }, "student");
    for (const [id, customer, product, receipt, created] of [
      ["other", "learner-b", "school", null, "2026-12-12T09:00:00Z"],
      ["basic", "learner-a", "school-basic", null, "2026-12-12T09:00:00Z"],
      ["paid", "learner-a", "school", "paid-receipt", "2026-12-12T09:00:00Z"],
    ]) {
      await db.prepare("INSERT INTO usage_allocations VALUES (?,?,?,?,420,420,?)").bind(id, customer, product, receipt, created).run();
    }
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ free_call_minutes: 7, free_calls_left: 1 });
    expect(await reserve("fresh-pool", 600)).toMatchObject({ seconds: 420 });
  });

  it("allows only one concurrent paid call and preserves the unused balance", async () => {
    await b.save("policies", { enabled: true }, "student");
    await buyMinute();
    const callIds = ["phone", "browser", "another"];
    const results = await Promise.all(callIds.map(id => reserve(id, 40)));
    expect(results.map(row => row.seconds).sort((a, b) => a - b)).toEqual([0, 0, 40]);
    const winner = callIds[results.findIndex(row => row.seconds === 40)];
    await b.settleCall(winner, 90);
    await b.settleCall(winner, 0);
    expect((await reserve(winner)).mode).toBe("blocked");
    expect((await b.customerDetail("learner-a")).receipts[0].spent_seconds).toBe(40);
    expect((await reserve("next")).seconds).toBe(20);
  });

  it("grants the last free-call slot only once", async () => {
    await b.save("policies", { enabled: true, free_calls_month: 1 }, "student");
    const callIds = ["one", "two"];
    const calls = await Promise.all(callIds.map(id => reserve(id)));
    expect(calls.map(row => row.mode).sort()).toEqual(["busy", "free"]);
    await b.settleCall(callIds[calls.findIndex(row => row.mode === "free")], 60);
    expect((await reserve("three")).mode).toBe("blocked");
  });

  it("blocks both monthly contenders during an opening lesson and admits only one after it ends", async () => {
    await b.save("policies", SCHOOL_FREE_POLICY, "student");
    expect(await b.reserveCall("learner-a", "student", "first-monthly", 120, "text")).toMatchObject({ mode: "free", seconds: 120 });
    await b.settleCall("first-monthly", 120);
    expect(await reserve("opening", 600)).toMatchObject({ mode: "free", seconds: 420 });
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ opening_minutes: 0, free_calls_left: 1 });

    const whileOpening = await Promise.all([reserve("held-one", 600), reserve("held-two", 600)]);
    expect(whileOpening.map(call => call.mode)).toEqual(["busy", "busy"]);
    await b.settleCall("opening", 420);
    const calls = await Promise.all([reserve("voice-one", 600), reserve("voice-two", 600)]);
    expect(calls.map(call => call.seconds).sort((a, b) => a - b)).toEqual([0, 300]);
    expect(await b.accessSummary("learner-a", [])).toMatchObject({ opening_minutes: 0, free_calls_left: 0 });
  });

  it("enforces basic daily slots and the shared monthly budget atomically", async () => {
    await b.save("policies", { enabled: true, basic_enabled: true, basic_calls_day: 1, basic_month_seconds: 40, basic_call_seconds: 30 }, "student");
    const sameCustomer = await Promise.all([reserve("one"), reserve("two")]);
    expect(sameCustomer.map(row => row.seconds).sort((a, b) => a - b)).toEqual([0, 30]);
    const differentCustomer = await Promise.all([reserve("three", 60, "learner-b"), reserve("four", 60, "learner-c")]);
    expect(differentCustomer.map(row => row.seconds).sort((a, b) => a - b)).toEqual([0, 10]);
  });

  it("blocks a second phone or web session for the same caller and admits another after release", async () => {
    await b.save("policies", { enabled: false, blocked_extension: QUOTA_EXTENSION_PATH }, "student");
    const frame = (callId: string, token = "test-channel") => JSON.stringify({
      type: "start", token, format: "pcm16;rate=8000;ch=1", callId, caller: "0500000001",
    });
    const socket = () => ({ send: vi.fn(), close: vi.fn() });
    let finish!: () => void;
    let onConnect!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const connected = new Promise<void>(resolve => { onConnect = resolve; });
    const connect = vi.spyOn(GeminiLive.prototype, "connect").mockImplementationOnce(async () => {
      onConnect();
      await finished;
      throw new Error("Test call ended");
    }).mockRejectedValue(new Error("Test model unavailable"));
    const first = new TutorSession(socket() as unknown as WebSocket, env, settings(env), "first-owner");
    vi.spyOn(first as any, "playFinalNotice").mockResolvedValue(undefined);
    const active = first.run(frame("first-phone"), "student", false);
    try {
      await Promise.race([connected, active.then(() => { throw new Error("First call never connected"); })]);
      const secondPhone = socket();
      const notice = new Uint8Array(FRAME_BYTES).fill(3);
      vi.mocked(env.ASSETS.fetch).mockClear().mockResolvedValueOnce(new Response(wav(notice, 8000)));
      await new TutorSession(secondPhone as unknown as WebSocket, env, settings(env), "second-owner")
        .run(frame("second-phone"), "student", false);
      expect(vi.mocked(env.ASSETS.fetch).mock.calls[0][0]).toMatchObject({ url: "https://assets.invalid/customer-busy.wav" });
      expect(secondPhone.send).toHaveBeenNthCalledWith(1, notice);
      expect(secondPhone.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "hangup" }));
      const browser = socket();
      await new TutorSession(browser as unknown as WebSocket, env, settings(env), "web-owner", null, { customerId: "learner-a", teacherId: "" })
        .run(frame("browser", "portal"), "student", false);
      expect(browser.send).toHaveBeenCalledWith(JSON.stringify({ type: "hangup", reason: "customer_busy" }));
      const text = await request("/v1/bots/student/turn", tokenA, { text: "Hello" });
      expect(text.status).toBe(409);
      expect(await text.json()).toMatchObject({ detail: expect.stringContaining("שיחה פעילה") });
      expect(connect).toHaveBeenCalledTimes(1);
      expect((await progress.report("learner-a")).sessions).toEqual([]);
    } finally {
      finish();
      await active;
    }
    expect(await reserve("after-release")).toMatchObject({ mode: "unrestricted", seconds: 60 });
  });

  it("releases the paid hold when web-turn setup fails before Gemini starts", async () => {
    await b.save("policies", { enabled: true }, "student");
    await buyMinute();
    vi.spyOn(BusinessStore.prototype, "registerWebCall").mockRejectedValueOnce(new Error("Test setup failure"));
    expect((await request("/v1/bots/student/turn", tokenA, { text: "Hello" })).status).toBe(500);
    expect(await reserve("retry")).toMatchObject({ mode: "paid", seconds: 60 });
  });

  it("exports an unrestricted call's recorded duration instead of classifying the concurrency hold as free usage", async () => {
    await b.save("policies", { enabled: false }, "student");
    await b.registerWebCall("unrestricted-call", "learner-a", "student");
    await reserve("unrestricted-call");
    await b.settleCall("unrestricted-call", 42);
    const now = new Date().toISOString().replace("Z", "+00:00");
    db.sql.prepare(`INSERT INTO sessions
      (call_id,student_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,observations_json)
      VALUES ('unrestricted-call','learner-a',?,?,42,1,1,'[]')`).run(now, now);
    const ingest = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
    vi.stubGlobal("fetch", ingest);

    await syncCrm({ ...env, CRM_EVENTS_URL: "https://crm.example/events", CRM_INGEST_SECRET: "test" });
    const payload = JSON.parse(String(ingest.mock.calls[0][1].body));
    expect(payload.events.find((event: { type: string }) => event.type === "call")).toMatchObject({
      call_id: "unrestricted-call", product: "", mode: "", seconds: 42,
    });
  });

  it("releases the paid hold when phone finalization fails before settlement", async () => {
    await b.save("policies", { enabled: true }, "student");
    await buyMinute();
    vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValueOnce(new Error("Test model unavailable"));
    const logLatency = ProgressStore.prototype.logLatency;
    vi.spyOn(ProgressStore.prototype, "logLatency").mockImplementation(function (this: ProgressStore, ...args) {
      if (args[2] === "ai_connection_closed") return Promise.reject(new Error("Test diagnostics failure"));
      return logLatency.apply(this, args);
    });
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner");
    vi.spyOn(session as any, "playFinalNotice").mockResolvedValue(undefined);
    await expect(session.run(JSON.stringify({
      type: "start", token: "test-channel", format: "pcm16;rate=8000;ch=1", callId: "phone-call", caller: "0500000001",
    }), "student", false)).rejects.toThrow("Test diagnostics failure");
    expect(await reserve("retry")).toMatchObject({ mode: "paid", seconds: 60 });
  });

  it("reaps stale holds via the existing cron without releasing active holds or billed usage", async () => {
    await b.save("policies", { enabled: true }, "student");
    await buyMinute();
    expect((await reserve("billed", 10)).seconds).toBe(10);
    await b.settleCall("billed", 10);
    expect((await reserve("stale", 40)).seconds).toBe(40);
    await b.save("policies", { enabled: true, free_calls_month: 1 }, "student");
    expect((await reserve("active", 10, "learner-b")).seconds).toBe(10);
    db.sql.prepare("UPDATE usage_allocations SET created_at=? WHERE call_id IN ('stale','billed')")
      .run(new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().replace("Z", "+00:00"));
    db.sql.prepare("UPDATE usage_allocations SET created_at=? WHERE call_id='active'")
      .run(new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString().replace("Z", "+00:00"));
    const work: Promise<unknown>[] = [];
    const ctx = { waitUntil(task: Promise<unknown>) { work.push(task); } };
    await worker.scheduled({ cron: "*/10 * * * *" } as ScheduledController, env, ctx as ExecutionContext);
    await Promise.all(work);
    await b.settleCall("stale", 40);
    expect((await reserve("active-retry", 10, "learner-b")).mode).toBe("busy");
    expect(await reserve("retry")).toMatchObject({ mode: "paid", seconds: 50 });
  });
});

describe("learner lesson recap and next vocabulary preparation", () => {
  const path = "/v1/portal/learning/recap";
  const targets = vocabularyCatalog.filter(t => t.domain === "everyday" && t.level === "beginner").slice(0, 8);
  const plan = (words = targets.slice(0,5)): LessonPlan => ({ level: "beginner", topic: "everyday", phone_curriculum: true,
    conversation_mode:"guided", correction_policy:"after_answer", learning_load:"normal", closing_activity:"quiz", vocabulary:words, grammar:[] });
  async function finish(customerId: string, callId: string, selected: LessonPlan, count = 2, offset = 30_000) {
    const store = new LearningStore(env.DB);
    await store.begin(customerId,callId,selected);
    await progress.saveSession({ student_id:customerId,call_id:callId,started_at:new Date(Date.now()-offset),learner_turns:count,tutor_turns:3,observations:[],
      transcript:[{role:"learner",text:"PRIVATE_TRANSCRIPT_NOT_IN_RECAP"}],summary:{summary_he:"MODEL_ASSERTION_NOT_VERIFIED",success_he:"מושלם",next_step_he:"Next",points:100},
      usage:{input_text_tokens:0,input_audio_tokens:0,output_text_tokens:0,output_audio_tokens:0,thoughts_tokens:0,estimated_cost_usd:0,cost_basis:"test"},model:"test" });
    return store;
  }
  const counts = () => ["learning_lessons","learning_targets","learning_results","learning_exposures","console_settings"].map(t => db.sql.prepare(`SELECT COUNT(*) n FROM ${t}`).get()?.n);
  it("distinguishes latest assessed attempts, teacher mentions and unassessed words; returns distinct new real catalog prep without writing or claiming mastery", async () => {
    await b.savePreference("learner-a",{topic:"everyday",level:"beginner"});
    const p=plan();const store=await finish("learner-a","recap-a",p);
    const [a,b1,c,d,e]=p.vocabulary, extra=targets[6];
    expect(await store.record("learner-a","recap-a",{activity_id:"practice-1",vocabulary:[{word_id:a.id,score:100},{word_id:b1.id,score:50},{word_id:c.id,score:0}]})).toBe(true);
    await store.exposures("learner-a","recap-a",p.vocabulary,d.text);
    expect(await store.recordConversationEvidence("learner-a","recap-a",[extra],[extra])).toBe(1);
    const before=counts();const response=await request(path);
    expect(response.status).toBe(200);expect(response.headers.get("Cache-Control")).toBe("no-store");
    const data:any=await response.json();const {recap}=data;
    expect(recap).toMatchObject({version:1,lesson:{learner_turns:2,tutor_turns:3,topic:"everyday"},evidence:{independent:2,assisted:1,review:1,mentioned:1,not_assessed:1}});
    expect(recap.words.map((w:any)=>[w.id,w.status,w.assigned])).toEqual([[a.id,"independent",true],[b1.id,"assisted",true],[c.id,"review",true],[d.id,"mentioned",true],[e.id,"not_assessed",true],[extra.id,"independent",false]]);
    expect(recap.prep).toMatchObject({kind:"new_candidates",topic:"everyday",level:"beginner"});
    expect(recap.prep.items).toHaveLength(3);
    const seen=new Set(recap.words.map((w:any)=>w.id));
    for(const word of recap.prep.items){
      expect(seen.has(word.id)).toBe(false);
      expect(vocabularyCatalog.find(t=>t.id===word.id)).toMatchObject({text:word.text,meaning_he:word.meaning_he,domain:"everyday",level:"beginner"});
    }
    expect(counts()).toEqual(before);
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE_TRANSCRIPT|MODEL_ASSERTION|learner-a|recap-a|mastered|points/);
    expect(await (await request(path+"?call_id=recap-a")).json()).toEqual(data);
    expect((await request(path+"?call_id=recap-a",tokenB)).status).toBe(404);
    expect(await (await request(path,tokenB)).json()).toEqual({recap:null});
    expect((await request(path,"invalid")).status).toBe(401);
    expect((await request(path+"?call_id="+"a".repeat(201))).status).toBe(422);
  });
  it("builds a substantial own-call recap from actual words and expressions, without transcript persistence, artificial fillers or grades",async()=>{
    const byText=(t:string)=>vocabularyCatalog.find(x=>x.domain==="everyday"&&x.text===t)!;
    const p=plan([byText("hello"),byText("water"),byText("thank you")]);
    const callId="recap-rich-observed";
    const prior=await finish("learner-a","recap-unrelated-prior",plan([byText("neighbour")]),2,120000);
    await prior.exposures("learner-a","recap-unrelated-prior",[byText("neighbour")],"neighbour");
    await finish("learner-a",callId,p,4);
    db.sql.prepare("UPDATE sessions SET transcript_json=NULL WHERE student_id=? AND call_id=?").run("learner-a",callId);
    const turns=[
      {role:"tutor",text:"Hello. Can I have some water? The food is good."},
      {role:"learner",text:"Hello, I need water. My family visited us last week. I go home today."},
      {role:"tutor",text:"Thank you for your help. Let us meet tomorrow. I have an appointment at ten."},
      {role:"learner",text:"I have an appointment tomorrow. I need help with my schedule."},
      {role:"tutor",text:"Sorry, I did not hear you."},
      {role:"learner",text:"My name is PrivateName."},
      {role:"tutor",text:"מה כתובת המייל?"},
      {role:"learner",text:"private.name@example.com"},
    ];
    await saveRecapLexicalEvidence(env.DB,"learner-a",callId,p,turns);
    const stored=db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson-recap-evidence'").get();
    expect(String(stored?.body)).not.toMatch(/PrivateName|example.com|family visited us last week|PRIVATE_TRANSCRIPT/);
    const store=new LearningStore(env.DB);
    await store.record("learner-a",callId,{activity_id:"practice-1",vocabulary:[{word_id:byText("hello").id,score:100}]});
    const data=await (await request(path+"?call_id="+callId)).json() as any;
    const words=data.recap.words.filter((w:any)=>w.status!=="not_assessed");
    expect(words.length).toBeGreaterThanOrEqual(8);expect(words.length).toBeLessThanOrEqual(12);
    expect(new Set(words.map((w:any)=>w.text.toLowerCase())).size).toBe(words.length);
    expect(words.some((w:any)=>w.status==="learner_used"&&!w.observed.assessed)).toBe(true);
    expect(words.some((w:any)=>w.status==="mentioned"&&w.observed.teacher&&!w.observed.learner)).toBe(true);
    expect(words.find((w:any)=>w.text==="hello")).toMatchObject({status:"independent",observed:{learner:true,assessed:true}});
    expect(words.filter((w:any)=>w.usage_en).length).toBeGreaterThanOrEqual(4);
    expect(words.every((w:any)=>w.meaning_he&&w.exercise_he)).toBe(true);
    expect(words.map((w:any)=>w.text)).not.toContain("neighbour");
    const mail=recapEmailMessage(data.recap);
    const visible=mail.html.replace(/<[^>]+>/g," ").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">")
      .replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g," ");
    for(const word of words as RecapWord[]){
      const line=word.text+(word.meaning_he?" — "+word.meaning_he:"")+" · "+recapStatusLabels[word.status];
      expect(mail.text).toContain(line);expect(visible).toContain(line);
      if(word.usage_en){expect(mail.text).toContain("דוגמה לשימוש: "+word.usage_en);expect(visible).toContain("דוגמה לשימוש: "+word.usage_en);}
      if(word.exercise_he){expect(mail.text).toContain("תרגול קצר: "+word.exercise_he);expect(visible).toContain("תרגול קצר: "+word.exercise_he);}
    }
    expect(mail.text+" "+mail.html).not.toMatch(/PrivateName|example.com|family visited us last week|PRIVATE_TRANSCRIPT|neighbour/);
    expect(mail.text).toContain(recapStatusLabels.learner_used);
    expect(words.map((w:any)=>w.text)).not.toContain("us");
    expect(JSON.stringify(data)).not.toMatch(/PrivateName|example.com|family visited us last week|PRIVATE_TRANSCRIPT/);
    expect((await request(path+"?call_id="+callId,tokenB)).status).toBe(404);
  });
  it("uses only canonical catalog examples and does not echo arbitrary examples from historical/custom snapshots",async()=>{
    const base=targets.find(t=>!!t.usage_example)!;
    const p=plan([{...base,usage_example:"PRIVATE_EXAMPLE_DO_NOT_ECHO"},
      {id:"material.synthetic.private",text:"red box",meaning_he:"קופסה אדומה",domain:"material:synthetic",level:"custom",usage_example:"PRIVATE_CUSTOM_EXAMPLE"}]);
    const store=await finish("learner-a","recap-canonical-examples",p,2);
    await store.exposures("learner-a","recap-canonical-examples",p.vocabulary,base.text+" red box");
    const recap=(await (await request(path+"?call_id=recap-canonical-examples")).json() as any).recap;
    expect(recap.words.find((w:any)=>w.id===base.id).usage_en).toBe(base.usage_example);
    expect(recap.words.find((w:any)=>w.id==="material.synthetic.private").usage_en).toBeUndefined();
    expect(JSON.stringify(recap)).not.toMatch(/PRIVATE_EXAMPLE|PRIVATE_CUSTOM/);
  });
  it("does not pad a short/silent lesson with unseen catalog words or treat a literal mention as mastery",async()=>{
    const p=plan(targets.slice(0,1));const callId="recap-short-observed";
    await finish("learner-a",callId,p,1);
    const turns=[{role:"learner",text:"Water."},{role:"tutor",text:"מה כתובת המייל?"},{role:"learner",text:"a zero one two at example dot com"}];
    db.sql.prepare("UPDATE sessions SET transcript_json=? WHERE student_id=? AND call_id=?").run(JSON.stringify(turns),"learner-a",callId);
    const recap=(await (await request(path+"?call_id="+callId)).json() as any).recap;
    const meaningful=recap.words.filter((w:any)=>w.status!=="not_assessed");
    expect(meaningful.map((w:any)=>[w.text,w.status])).toEqual([["water","learner_used"]]);
    expect(meaningful[0].observed.assessed).toBe(false);
    expect(recap.evidence.independent).toBe(0);
  });
  it("uses the last recorded activity, not a past 100, and never claims a skill for a silent call", async () => {
    const p=plan(targets.slice(0,2));const t=p.vocabulary[0];const store=await finish("learner-a","recap-older",p,2,90_000);
    expect(await store.record("learner-a","recap-older",{activity_id:"practice-1",vocabulary:[{word_id:t.id,score:100}]})).toBe(true);
    expect(await store.record("learner-a","recap-older",{activity_id:"closing-quiz",vocabulary:[{word_id:t.id,score:50}]})).toBe(true);
    expect((await (await request(path+"?call_id=recap-older")).json() as any).recap.words[0].status).toBe("assisted");
    const recent=await finish("learner-a","recap-silent",p,0);
    expect(await recent.record("learner-a","recap-silent",{activity_id:"practice-1",vocabulary:[{word_id:t.id,score:100}]})).toBe(true);
    await recent.exposures("learner-a","recap-silent",p.vocabulary,t.text);
    const recap=(await (await request(path)).json() as any).recap;
    expect(recap.lesson.learner_turns).toBe(0);expect(recap.evidence).toEqual({independent:0,assisted:0,review:0,learner_used:0,mentioned:1,not_assessed:1});
    expect(recap.words.map((w:any)=>w.status)).toEqual(["mentioned","not_assessed"]);
  });
  it("respects current access and selection, and makes review-only fallback explicit for custom material", async () => {
    await b.savePreference("learner-a",{topic:"business",level:"fluent"});
    const p=plan(targets.slice(0,2));await finish("learner-a","recap-free",p,2,90_000);
    const free=(await (await request(path)).json() as any).recap;
    expect(free.prep).toMatchObject({kind:"new_candidates",topic:"everyday",level:"intermediate"});
    for(const w of free.prep.items){const t=vocabularyCatalog.find(t=>t.id===w.id)!;expect(t.domain).toBe("everyday");expect(t.level).not.toBe("fluent");}
    const custom={...p,material_status:{id:"my-list",rows:2,target_count:2}};await finish("learner-a","recap-custom",custom);
    const latest=(await (await request(path)).json() as any).recap;
    expect(latest.prep.kind).toBe("review_fallback");expect(latest.prep.items.map((t:any)=>t.id)).toEqual(p.vocabulary.map(t=>t.id));
    expect(latest.prep.items).toHaveLength(2);
  });
  it("offers review rather than a duplicate new word when the eligible level/domain has been assigned before", async () => {
    await b.savePreference("learner-a",{topic:"everyday",level:"beginner"});
    const all=vocabularyCatalog.filter(t=>t.domain==="everyday"&&t.level==="beginner");const store=new LearningStore(env.DB);
    for(let i=0;i<all.length;i+=12) await store.begin("learner-a","assigned-"+i,plan(all.slice(i,i+12)));
    const p=plan(targets.slice(0,2));await finish("learner-a","recap-exhausted",p);
    const result=(await (await request(path)).json() as any).recap;
    expect(result.prep.kind).toBe("review_fallback");expect(result.prep.items.map((t:any)=>t.id)).toEqual(p.vocabulary.map(t=>t.id));
  });
  it.each([
    {label:"accepted",approve:"כן",readback:"a012@example.com",answer:"כן",expected:true},
    {label:"declined",approve:"לא",readback:"a012@example.com",answer:"כן",expected:false},
    {label:"unheard offer",approve:"כן",readback:"a012@example.com",answer:"כן",silentOffer:true,expected:false},
    {label:"wrong readback",approve:"כן",readback:"a12@example.com",answer:"כן",expected:false},
    {label:"ambiguous readback answer",approve:"כן",readback:"a012@example.com",answer:"כן אבל לא זה",expected:false},
    {label:"mismatched send",approve:"כן",readback:"a012@example.com",answer:"כן",sendTo:"a12@example.com",expected:false},
    {label:"direct request",approve:"שלח לי סיכום השיעור במייל",readback:"a012@example.com",answer:"כן",silentOffer:true,expected:true},
  ])("normal lesson recap email requires valid consent and readback: $label",async ({approve,readback,answer,expected,silentOffer,sendTo})=>{
    const mail={send:vi.fn(async()=>({messageId:"test-acceptance"}))} as unknown as SendEmail;
    env.PORTAL_EMAIL=mail;
    const session=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,env,settings(env),"owner",null) as any;
    session.profileId="student";session.customerId="learner-a";session.callId="recap-mail-lesson";
    session.controls={...controlsFromSettings(false),lesson:plan(),recap_email:true};
    await new LearningStore(env.DB).begin("learner-a",session.callId,session.controls.lesson);
    const tool=(name:string,email="a012@example.com"):GeminiEvent=>({type:"tool_call",calls:[{name,args:{email}}]});
    const tutor=(text:string):GeminiEvent=>({type:"transcript",role:"tutor",text});
    const learner=(text:string):GeminiEvent=>({type:"transcript",role:"learner",text,finished:true});
    const audio:GeminiEvent={type:"audio",pcm24k:new Uint8Array(960)};
    const end:GeminiEvent={type:"turn_complete"};
    const events:GeminiEvent[]=[
      tool("prepare_recap_email"), // no consent
      tutor(RECAP_OFFER),...(!silentOffer?[audio]:[]),end,
      learner(approve),tutor("מה כתובת המייל?"),audio,end,
      learner("a zero one two at example dot com"),tool("prepare_recap_email"),end,
      tutor("הכתובת היא "+readback+". הכתובת נכונה?"),audio,end,
      learner(answer),tool("confirm_recap_email",sendTo),tool("confirm_recap_email")
    ];
    const submit=vi.fn();
    session.ai={submitToolResult:submit,next:async()=>{if(!events.length)session.abort.abort();return events.shift();}};
    await session.aiToOutput();
    expect(submit.mock.calls[0][1]).toBe(false);
    expect(submit.mock.calls[2][2]).toMatchObject({queued:expected,sent:false});
    expect(submit.mock.calls[3][1]).toBe(false);
    expect(mail.send).not.toHaveBeenCalled();
    expect(await flushRecapEmail(env.DB,mail,"learner-b",session.callId,()=>ownedLessonRecap(env.DB,"learner-b",session.callId))).toBe("none");
    if(!expected)return;
    expect(await flushRecapEmail(env.DB,mail,"learner-a",session.callId,()=>ownedLessonRecap(env.DB,"learner-a",session.callId))).toBe("unavailable");
    const p=plan();const store=await finish("learner-a",session.callId,p);
    await store.record("learner-a",session.callId,{activity_id:"practice-1",vocabulary:[{word_id:p.vocabulary[0].id,score:100}]});
    const {recap} = await (await request(path+"?call_id="+session.callId)).json() as any;
    expect(recap.words[0].status).toBe("independent");
    expect(await flushRecapEmail(env.DB,mail,"learner-a",session.callId,()=>ownedLessonRecap(env.DB,"learner-a",session.callId))).toBe("sent");
    expect(mail.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({to:"a012@example.com",...recapEmailMessage(recap)}));
    expect(await flushRecapEmail(env.DB,mail,"learner-a",session.callId,()=>ownedLessonRecap(env.DB,"learner-a",session.callId))).toBe("none");
    expect((await b.loadContext("preferences:learner-a")).email).toBeUndefined();
  });
  it.each([{engine:"cascade",mode:"free"},{engine:"cascade",mode:"paid"},{engine:"gemini",mode:"free"},{engine:"gemini",mode:"paid"}])(
    "actual normal voice session queues and delivers shared portal recap after ending: $engine/$mode",async({engine,mode})=>{
    const callId="normal-recap-"+engine+"-"+mode;
    env.TLIVR_ROUTER_CHANNEL="router-channel";
    await b.identifyCall("0500000001",callId,"ivr");
    await b.saveContext(callId,{selected_bot:"student",quick_entry:"school",primary_teacher_entry:engine==="cascade"});
    if(engine==="cascade")env.SCHOOL_VOICE_SETTINGS={fetch:async()=>Response.json({sonioxKey:"mock",openrouterKey:"mock",inworldKey:"mock",model:"google/gemini-2.5-flash",voice:"Amos"})} as unknown as Fetcher;
    vi.spyOn(BusinessStore.prototype,"reserveCall").mockResolvedValue({seconds:240,mode});
    const proto=engine==="cascade"?CascadeLive.prototype:GeminiLive.prototype;
    vi.spyOn(proto,"connect").mockResolvedValue(undefined);
    vi.spyOn(proto,"startGreeting").mockImplementation(()=>{});
    const note=vi.spyOn(proto,"addContext").mockImplementation(()=>{});
    vi.spyOn(proto,"close").mockImplementation(()=>{});
    vi.spyOn(proto,"submitToolResult").mockImplementation(()=>{});
    const audio:GeminiEvent={type:"audio",pcm24k:new Uint8Array(960)};
    const end:GeminiEvent={type:"turn_complete"};
    const tutor=(text:string):GeminiEvent=>({type:"transcript",role:"tutor",text});
    const learner=(text:string):GeminiEvent=>({type:"transcript",role:"learner",text,finished:true});
    const tool=(name:string,args:any):GeminiEvent=>({type:"tool_call",calls:[{name,args}]});
    const events:GeminiEvent[]=[
      tutor("How are you?"),audio,end,learner("I am fine"),tutor("What do you drink?"),audio,end,
      learner("I drink water"),tutor("Good. You said water."),audio,end,
      learner("I like tea"),tutor(RECAP_OFFER),audio,end,learner("כן"),tutor("מה כתובת המייל?"),audio,end,
      learner("a zero one two at example dot com"),tool("prepare_recap_email",{email:"a012@example.com"}),end,
      tutor("הכתובת היא a zero one two at example dot com. הכתובת נכונה?"),audio,end,
      learner("כן"),tool("confirm_recap_email",{email:"a012@example.com"}),tutor("הכתובת אושרה."),audio,end,
      learner("אני רוצה לסיים"),tool("end_session",{reason:"caller_requested"})
    ];
    const next=vi.spyOn(proto,"next").mockImplementation(async()=>events.shift()!);
    const send=vi.fn(async()=>{
      expect(db.sql.prepare("SELECT call_id FROM sessions WHERE student_id=? AND call_id=?").get("learner-a",session.callId)).toBeTruthy();
      return {messageId:"test"};
    });
    env.PORTAL_EMAIL={send} as unknown as SendEmail;
    const session=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,env,settings(env),"owner") as any;
    vi.spyOn(session,"drainFinalAudio").mockResolvedValue(undefined);
    await session.run(JSON.stringify({type:"start",format:"pcm16;rate=8000;ch=1",token:"router-channel",callId,caller:"0500000001"}),null,true);
    expect(session.artifact.setup_message.setup.tools[0].functionDeclarations.map((t:any)=>t.name)).toContain("confirm_recap_email");
    const lexical=db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson-recap-evidence'").get();
    expect(JSON.parse(String(lexical?.body)).items.some((x:any)=>x.learner)).toBe(true);
    expect(note.mock.calls.filter(([v])=>String(v).includes("at the next natural pause after meaningful English practice"))).toHaveLength(1);
    expect(next).toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    const recap=(await (await request(path+"?call_id="+encodeURIComponent(session.callId))).json() as any).recap;
    expect(recap).toBeTruthy();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({to:"a012@example.com",...recapEmailMessage(recap)}));
    const delivery=await readRecapEmailStatus(env.DB,"learner-a",session.callId);
    expect(delivery).toMatchObject({status:"sent"});
    expect(delivery?.attempt_started_at).toBeTruthy();
    expect(delivery?.resolved_at).toBeTruthy();
  });
  it("atomically deduplicates a provider error and does not retry uncertain delivery or retain recipient",async()=>{
    const p=plan();await finish("learner-a","recap-failed",p);
    expect(await queueRecapEmail(env.DB,"learner-a","recap-failed","a012@example.com")).toBe(true);
    expect(await queueRecapEmail(env.DB,"learner-a","recap-failed","a012@example.com")).toBe(false);
    const mail={send:vi.fn(async()=>{throw Error("provider failure");})} as unknown as SendEmail;
    const flush=()=>flushRecapEmail(env.DB,mail,"learner-a","recap-failed",()=>ownedLessonRecap(env.DB,"learner-a","recap-failed"));
    expect((await Promise.all([flush(),flush()])).sort()).toEqual(["none","unknown"]);
    expect(await flush()).toBe("none");expect(mail.send).toHaveBeenCalledOnce();
    const row=db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson_recap_email'").get();
    expect(JSON.parse(String(row?.body))).toMatchObject({status:"unknown"});
    expect(String(row?.body)).not.toContain("example.com");
  });
  it("bounds a hanging real binding promise while keeping portal available; no retry or late status rewrite",async()=>{
    await finish("learner-a","recap-hung",plan());
    const cid="learner-a", callId="recap-hung";
    await queueRecapEmail(env.DB,cid,callId,"a012@example.com");
    const load=()=>ownedLessonRecap(env.DB,cid,callId);
    let start!:()=>void, accept!:(value:{messageId:string})=>void;
    const started=new Promise<void>(resolve=>{start=resolve;});
    const hanging=new Promise<{messageId:string}>(resolve=>{accept=resolve;});
    const send=vi.fn(()=>{start();return hanging;});
    const mail={send} as unknown as SendEmail;
    const pending=await readRecapEmailStatus(env.DB,cid,callId);
    expect(pending).toMatchObject({status:"pending"});
    const api=()=>request(path+"?call_id="+callId);
    vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
    const flushing=flushRecapEmail(env.DB,mail,cid,callId,load);
    await started;
    const within=await api();
    expect(within.status).toBe(200);
    const data=await within.json() as any;
    expect(data.recap).toBeTruthy();
    const delivery=data.email_delivery;
    expect(delivery.status).toBe("sending");
    expect(Date.parse(delivery.attempt_deadline_at)-Date.parse(delivery.attempt_started_at)).toBe(RECAP_EMAIL_SEND_TIMEOUT_MS);
    expect(JSON.stringify(data)).not.toContain("a012@example.com");
    expect((await request(path+"?call_id="+callId,tokenB)).status).toBe(404);
    expect(await flushRecapEmail(env.DB,mail,cid,callId,load)).toBe("none");
    await vi.advanceTimersByTimeAsync(RECAP_EMAIL_SEND_TIMEOUT_MS);
    expect(await flushing).toBe("unknown");
    const after=await (await api()).json() as any;
    expect(after.recap).toEqual(data.recap);
    expect(after.email_delivery).toMatchObject({status:"unknown",attempt_started_at:delivery.attempt_started_at,attempt_deadline_at:delivery.attempt_deadline_at,resolved_at:delivery.attempt_deadline_at});
    const saved=JSON.parse(String(db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson_recap_email'").get()?.body));
    expect(saved).toMatchObject({status:"unknown",reason:"timeout"});
    expect(saved.email).toBeUndefined();
    accept({messageId:"late-acceptance"});await Promise.resolve();
    expect(await flushRecapEmail(env.DB,mail,cid,callId,load)).toBe("none");
    expect((await readRecapEmailStatus(env.DB,cid,callId))?.status).toBe("unknown");
    expect(send).toHaveBeenCalledOnce();
  });
  it("projects an interrupted stale sending claim as uncertain without rewriting or resending",async()=>{
    await finish("learner-a","recap-stale",plan());
    const cid="learner-a",callId="recap-stale";
    await queueRecapEmail(env.DB,cid,callId,"a012@example.com");
    const row=db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson_recap_email'").get();
    const original=JSON.parse(String(row?.body));
    const stale={customer_id:cid,call_id:callId,confirmed_at:original.confirmed_at,status:"sending",
      attempt_started_at:new Date(Date.now()-9000).toISOString(),attempt_deadline_at:new Date(Date.now()-1000).toISOString()};
    db.sql.prepare("UPDATE console_records SET body=? WHERE kind='lesson_recap_email'").run(JSON.stringify(stale));
    const result=await (await request(path+"?call_id="+callId)).json() as any;
    expect(result.email_delivery).toMatchObject({status:"unknown",attempt_deadline_at:stale.attempt_deadline_at});
    const send=vi.fn();
    expect(await flushRecapEmail(env.DB,{send} as unknown as SendEmail,cid,callId,()=>ownedLessonRecap(env.DB,cid,callId))).toBe("none");
    expect(send).not.toHaveBeenCalled();
    expect(JSON.parse(String(db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson_recap_email'").get()?.body))).toEqual(stale);
  });
  it("cancels a queued educational recap before delivery if consent withdrawn",async()=>{
    await finish("learner-a","recap-cancel",plan());
    await queueRecapEmail(env.DB,"learner-a","recap-cancel","a012@example.com");
    const mail={send:vi.fn(async()=>({messageId:"test"}))} as unknown as SendEmail;
    expect(await flushRecapEmail(env.DB,mail,"learner-a","recap-cancel",()=>ownedLessonRecap(env.DB,"learner-a","recap-cancel"),true)).toBe("canceled");
    expect(mail.send).not.toHaveBeenCalled();
  });
  it("does not use retired navigation sessions or another learner for the latest recap", async () => {
    const p=plan(targets.slice(0,2));await finish("learner-a","real-lesson",p,2,90_000);await finish("learner-a","retired-nav",p);await b.registerWebCall("retired-nav","learner-a","voice-navigator-live");
    await finish("learner-b","other-lesson",p);
    await finish("learner-a","future-lesson",p);
    db.sql.prepare("UPDATE sessions SET started_at='2999-01-01T01:00:00Z',ended_at='2999-01-01T01:01:00Z' WHERE call_id='future-lesson'").run();
    expect((await request(path+"?call_id=future-lesson")).status).toBe(404);
    expect((await request(path+"?call_id=retired-nav")).status).toBe(404);
    expect(await (await request(path)).json()).toEqual(await (await request(path+"?call_id=real-lesson")).json());
  });
});

describe("real learner portal", () => {
  it("preserves vowel distinctions but deduplicates canonically equivalent Yiddish spellings", async () => {
    const words = ["פֿאָר", "פֿאַר", "פֿאָר".normalize("NFD")];
    const targets = await yiddishMaterialTargets({ id: "list", words });
    expect(targets.map(t => t.text)).toEqual(["פֿאָר", "פֿאַר"]);
    expect(new Set(targets.map(t => t.id)).size).toBe(2);
  });

  it("takes a linked caller's Yiddish list into two lessons and reports mastery only in that learner's Yiddish library", async () => {
    const lists = "/v1/portal/learning/yiddish/materials";
    const reportPath = "/v1/portal/learning?language=yi";
    expect((await request(lists, "invalid")).status).toBe(401);
    expect((await request(lists, tokenA, { name: "invalid", words: ["hello"] })).status).toBe(422);
    expect(await startYiddishLesson(env.DB, "invalid", "untracked")).toBeUndefined();
    const linked = await b.customerForPhone("0500000001");
    if (!linked) db.sql.prepare("INSERT INTO customer_phones VALUES (?,?)").run("0500000001", "learner-a");
    expect(await b.customerForPhone("0500000001")).toBe("learner-a");
    const saved = await (await request(lists, tokenA, { name: "ברכות שלי", words: ["אַ דאַנק — תודה", "א גוטן — שלום"] })).json() as any;
    expect(saved.target_count).toBe(2);
    expect(await (await request(lists, tokenA)).json()).toMatchObject({ active_id: saved.id });
    expect(await (await request(lists, tokenB)).json()).toEqual({ materials: [], active_id: "" });
    expect((await request(lists, tokenB, { id: saved.id }, "PUT")).status).toBe(404);
    const [target] = await yiddishMaterialTargets(saved);
    const turn = (evidence: string) => JSON.stringify({ speech: "זייער גוט!", assessment: { word_id: target.id, score: 100, evidence } });
    const first = await startYiddishLesson(env.DB, "0500000001", "yiddish-1");
    expect(first?.instruction).toContain(target.id);
    expect(await first!.respond(turn("א דאנק"), "א דאנק", "זאָג: אַ דאַנק")).toBe("זייער גוט!");
    await first!.respond(turn("המצאה"), "א דאנק", "איך אומרים תודה?");
    const history = "/v1/portal/learning/history?language=yi&kind=vocabulary&id=" + target.id;
    expect(await (await request(history)).json()).toEqual({ history: [] });
    await first!.respond(turn("א דאנק"), "א דאנק", "איך אומרים תודה?");
    first!.heard("אַ דאַנק");
    await first!.finish();
    const second = await startYiddishLesson(env.DB, "0500000001", "yiddish-2");
    expect(second?.instruction).toContain(`"meaning_he":"תודה","review":true`);
    await second!.respond(turn("א דאנק"), "א דאנק", "מה אומרים כשמקבלים מתנה?");
    const report = await (await request(reportPath)).json() as any;
    expect(report.items.find((item: any) => item.id === target.id)).toMatchObject({ score: 100, attempts: 2, mastered: true, exposures: 1 });
    expect(report.domains.reduce((sum: number, domain: any) => sum + domain.total, 0)).toBe(yiddishVocabulary.length + 2);
    expect(report.last_lesson.call_id).toBe("yiddish-2");
    expect((await (await request(history)).json() as any).history).toHaveLength(2);
    expect(await (await request(history, tokenB)).json()).toEqual({ history: [] });
    expect(await (await request(history.replace("language=yi&", ""))).json()).toEqual({ history: [] });
    const english = await (await request("/v1/portal/learning")).json() as any;
    expect(english.last_lesson).toBeNull();
    expect(english.items.some((item: any) => item.id.startsWith("yi."))).toBe(false);
    await request(lists + "/" + saved.id, tokenA, undefined, "DELETE");
    expect(await (await request(lists, tokenA)).json()).toEqual({ materials: [], active_id: "" });
    const removed = await (await request(reportPath)).json() as any;
    expect(removed.domains.find((domain: any) => domain.domain === target.domain)).toMatchObject({ archived: true, mastered: 1 });
  });

  it("keeps deleted-list assessments discoverable without selecting deleted material for new lessons", async () => {
    const material = await (await request("/v1/portal/materials", tokenA, { name: "A practiced list", words: ["invoice — חשבונית", "receipt — קבלה"] })).json() as any;
    await request("/v1/portal/preferences", tokenA, { material_id: material.id });
    const initial = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    const store = new LearningStore(env.DB);
    await store.begin("learner-a", "list-call", initial.lesson!);
    const target = initial.lesson!.vocabulary[0].id;
    await store.record("learner-a", "list-call", { activity_id: "practice-1", vocabulary: [{ word_id: target, score: 100 }] });
    const removed = await worker.fetch(new Request("https://school.example/v1/portal/materials/" + material.id, { method: "DELETE", headers: { Authorization: "Bearer " + tokenA } }), env);
    expect(removed.status).toBe(200);
    const report = await (await request("/v1/portal/learning")).json() as any;
    expect(report.items.find((t: any) => t.id === target)).toMatchObject({ score: 100, attempts: 1 });
    expect(report.domains.find((d: any) => d.domain === "material:" + material.id)).toMatchObject({ archived: true, assessed: 1, total: 2 });
    expect((await (await request("/v1/portal/learning/history?kind=vocabulary&id=" + target)).json() as any).history).toHaveLength(1);
    const next = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(next.lesson!.vocabulary.some(t => t.domain === "material:" + material.id)).toBe(false);
    const other = await (await request("/v1/portal/learning", tokenB)).json() as any;
    expect(other.domains.some((d: any) => d.domain === "material:" + material.id)).toBe(false);
  });
  it("exposes zero target counts for Hebrew-only material and reports its ungraded lesson without inventing scores", async () => {
    const material = await (await request("/v1/portal/materials", tokenA, { name: "עבודה", words: ["אני עושה עסקים", "מה נשמע"] })).json() as any;
    expect(material.target_count).toBe(0);
    await request("/v1/portal/preferences", tokenA, { material_id: material.id });
    const me = await (await request("/v1/portal/me")).json() as any;
    expect(me.materials.find((m: any) => m.id === material.id)).toMatchObject({ target_count: 0, words: ["אני עושה עסקים", "מה נשמע"] });
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    await new LearningStore(env.DB).begin("learner-a", "ungraded", controls.lesson!);
    const report = await (await request("/v1/portal/learning")).json() as any;
    expect(report.last_lesson).toMatchObject({ status: "no_targets", target_count: 0, result_count: 0 });
    expect(report.items.every((t: any) => t.score === null)).toBe(true);
    expect((await (await request("/v1/portal/learning", tokenB)).json() as any).last_lesson).toBe(null);
  });
  it("shares effective learning settings with the personal teacher and scopes learning history to the authenticated learner", async () => {
    const teacher = await (await request("/v1/portal/teachers", tokenA, { ...config, level: "intermediate", conversation_mode: "conversation", learning_load: "normal", correction_policy: "after_activity", closing_activity: "quiz" })).json() as any;
    await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id });
    await request("/v1/portal/preferences", tokenA, { level: "beginner", conversation_mode: "roleplay", correction_policy: "on_request", learning_load: "light", closing_activity: "roleplay" });
    const saved = await b.record(teachersKind("learner-a"), teacher.id);
    expect(saved).toMatchObject({ level: "beginner", conversation_mode: "roleplay", correction_policy: "on_request", learning_load: "light" });
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    const store = new LearningStore(env.DB);
    await store.begin("learner-a", "assessed-call", c.lesson!);
    const word = c.lesson!.vocabulary[0];
    expect(await store.record("learner-a", "assessed-call", { activity_id: "practice-1", vocabulary: [{ word_id: word.id, score: 100 }] })).toBe(true);
    const report = await (await request("/english/v1/portal/learning")).json() as any;
    expect(report.items.find((t: any) => t.id === word.id)).toMatchObject({ score: 100, attempts: 1 });
    expect((await request("/v1/portal/learning", "invalid")).status).toBe(401);
    const url = "/v1/portal/learning/history?kind=vocabulary&id=" + encodeURIComponent(word.id);
    expect((await (await request(url)).json() as any).history).toHaveLength(1);
    expect((await (await request(url, tokenB)).json() as any).history).toEqual([]);
    const other = await (await request("/v1/portal/learning", tokenB)).json() as any;
    expect(other.items.find((t: any) => t.id === word.id).score).toBe(null);
    expect((await request("/v1/portal/learning/history?kind=unknown&id=a")).status).toBe(422);
  });
  it("applies a changed intake level even when the learner and active teacher already have an explicit level", async () => {
    db.sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('pro','learner-a','school-pace','school','pro',119,0,200,'2999-01-01','2020-01-01')").run();
    const teacher = await (await request("/v1/portal/teachers", tokenA, { ...config, level: "beginner", topic: "business" })).json() as any;
    await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id });
    const plan = { goal: "work", level: "fluent", difficulty: "speaking", minutes: 10, topic: "business" };
    expect((await request("/v1/portal/preferences", tokenA, { plan })).status).toBe(200);
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(controls.lesson!.level).toBe("fluent");
    expect(controls.lesson!.vocabulary.every(t => t.level === "fluent")).toBe(true);
    expect((await (await request("/v1/portal/me")).json() as any).preferences.level).toBe("fluent");
  });
  it("routes live assessment calls directly to persistence and rejects legacy observations in targeted lessons", async () => {
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    await new LearningStore(env.DB).begin("learner-a", "live-call", controls.lesson!);
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    session.controls = controls; session.customerId = "learner-a"; session.callId = "live-call";
    const target = controls.lesson!.vocabulary[0].id;
    expect(await session.recordTool({ name: "report_learning_batch", args: { activity_id: "practice-1", vocabulary: [{ word_id: target, score: 50 }] } })).toBe(true);
    expect(await session.recordTool({ name: "record_learning_observation", args: { skill: "vocabulary", result: "test", correction: "", score: 5 } })).toBe(false);
    expect((await new LearningStore(env.DB).history("learner-a", "vocabulary", target))[0]).toMatchObject({ score: 50 });
  });
  it("omits a perfect score based solely on supplied repetition, while saving a different observed result", async () => {
    const controls=await applyLearnerControls(b,"learner-a",{id:"student",role:"teacher"},controlsFromSettings(false),undefined,"phone");
    await new LearningStore(env.DB).begin("learner-a","guarded-call",controls.lesson!);
    env.LESSON_COACH_MODE="active";
    const session=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,env,settings(env),"owner") as any;
    session.controls=controls;session.customerId="learner-a";session.callId="guarded-call";
    const {CascadeLive}=await import("../src/cascade");const {TranscriptCoach}=await import("../src/lesson-coach");
    const [word,other]=controls.lesson!.vocabulary;
    const coach=new TranscriptCoach(controls.lesson!,"active");
    coach.tutorCompleted(`אפשר לחזור אחריי: "${word.text}"?`);coach.observeLearner(word.text);
    expect(coach.knownAssistedOnlyTargets()).toContain(word.id);
    session.ai=new CascadeLive({sonioxKey:"mock",openrouterKey:"mock",inworldKey:"mock",voice:"Amos",model:"test"},{},undefined,coach);
    const result=await session.recordTool({name:"report_learning_batch",args:{activity_id:"practice-1",vocabulary:[{word_id:word.id,score:100},{word_id:other.id,score:50}]}});
    expect(result).toMatchObject({saved:true,omitted_vocabulary_ids:[word.id],reason:"assisted_only"});
    expect(await new LearningStore(env.DB).history("learner-a","vocabulary",word.id)).toEqual([]);
    expect((await new LearningStore(env.DB).history("learner-a","vocabulary",other.id))[0]).toMatchObject({score:50});
  });
  it("defaults the /1 scene coach to active and distinguishes a modeled echo from supported recall", async () => {
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false), undefined, "phone");
    const store = new LearningStore(env.DB);
    await store.begin("learner-a", "scene-echo", controls.lesson!);
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    session.controls = { ...controls, sales: true }; session.customerId = "learner-a"; session.callId = "scene-echo";
    session.schoolCascade = true;
    session.cascadeConfig = { sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", voice: "Amos", model: "test" };
    session.ai = session.makeVoiceEngine({});
    expect(session.ai.coach.mode).toBe("active");
    const word = controls.lesson!.vocabulary.find(w => w.text.toLowerCase() !== "goodbye")!;
    session.ai.coach.tutorCompleted(`במצב הזה אומרים "${word.text}". מה תאמרו עכשיו?`);
    expect(session.ai.coach.observeLearner(word.text).immediate_imitation).toBe(true);
    expect(await session.recordTool({ name: "report_learning_batch", args: { activity_id: "practice-1", vocabulary: [{ word_id: word.id, score: 50 }] } })).toMatchObject({ saved: false, omitted_vocabulary_ids: [word.id] });
    expect(await store.history("learner-a", "vocabulary", word.id)).toEqual([]);
    session.ai.coach.tutorCompleted(`איך אומרים ${word.meaning_he} באנגלית?`);
    expect(session.ai.coach.observeLearner(word.text)).toMatchObject({ outcome: "assisted_word", action: "independent_use" });
    expect(await session.recordTool({ name: "report_learning_batch", args: { activity_id: "practice-1", vocabulary: [{ word_id: word.id, score: 100 }] } })).toMatchObject({ saved: false, omitted_vocabulary_ids: [word.id] });
    expect(await session.recordTool({ name: "report_learning_batch", args: { activity_id: "practice-1", vocabulary: [{ word_id: word.id, score: 50 }] } })).toBe(true);
    expect((await store.history("learner-a", "vocabulary", word.id))[0]).toMatchObject({ score: 50 });
    env.LESSON_COACH_MODE = "shadow";
    expect(session.makeVoiceEngine({})["coach"]?.mode).toBe("shadow");
    delete env.LESSON_COACH_MODE;
    session.schoolCascade = false;
    expect(session.makeVoiceEngine({})["coach"]).toBeUndefined();
    session.schoolCascade = true;
    session.offerCall = true;
    expect(session.makeVoiceEngine({})["coach"]).toBeUndefined();
  });
  it("checks the line without repeating a name question on an ad school call", () => {
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    session.controls = { lesson: {}, phone_lesson: true, sales: true };
    session.schoolCascade = true;
    session.firstSent = true;
    session.lastHuman = session.lastTutorAudio = 0;
    session.ai = { prompt: vi.fn() };
    session.maybeNudgeSilence(8000);
    expect(session.ai.prompt).toHaveBeenCalledWith(expect.stringContaining("If the last question was about their name, just wait."));
  });
  it("continues the same ad lesson after reconnect with its intake, roleplay and assessment evidence", async () => {
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false), undefined, "phone");
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    session.controls = { ...controls, sales: true, intake_pending: false };
    session.schoolCascade = true;
    session.customerId = "learner-a";
    session.callId = "ad-reconnect";
    session.artifact = { setup_message: { setup: {} } };
    session.cascadeConfig = { sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", voice: "Amos", model: "test" };
    const old = session.ai = session.makeVoiceEngine(session.artifact.setup_message);
    const word = controls.lesson!.vocabulary.find(w => w.text.toLowerCase() !== "goodbye")!;
    old.coach.tutorCompleted(`במצב הזה אומרים "${word.text}". מה תאמרו עכשיו?`);
    expect(old.coach.observeLearner(word.text).immediate_imitation).toBe(true);
    old.history.push({ role: "assistant", content: "Water or tea?" }, { role: "user", content: "Water, please." });
    old.addContext('Lesson direction saved: learner is Dana and the current level is fluent.');
    old.addContext('Summary callback saved.');
    vi.spyOn(CascadeLive.prototype, "connect").mockResolvedValue();
    const prompt = vi.spyOn(CascadeLive.prototype, "prompt").mockImplementation(() => {});
    const greeting = vi.spyOn(CascadeLive.prototype, "startGreeting");
    await session.reconnectGemini();
    expect(session.ai).not.toBe(old);
    expect(session.ai.history).toEqual(old.history);
    expect(session.ai.context).toEqual(old.context);
    expect(session.ai.knownImitationOnlyTargets()).toContain(word.id);
    expect(greeting).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining("Intake is complete: do not ask for name, level or goal again."));
    expect(session.controls.lesson).toBe(controls.lesson);
  });
  it("denies external telephone callers to 888 before identity, lease, quota or provider usage",async()=>{
    await progress.createBot({id:"isaac-basic",label:"Teacher",role:"teacher",description:"",audience:"general",channel_id:"pilot-channel",
      enabled:true,phone_enabled:true,web_enabled:false},controlsFromSettings(false));
    Object.assign(env,{PBX_CASCADE_PILOT:"1",TEST_TEACHER_CHANNEL_ID:"pilot-channel",PBX_PILOT_CAPTURE:"0"});
    const mix={model:"google/gemini-3.1-flash-lite",voice:"Amos",sonioxKey:"mock",openrouterKey:"mock",inworldKey:"mock"};
    const identify=vi.spyOn(BusinessStore.prototype,"identifyCall"),claim=vi.spyOn(ProgressStore.prototype,"claimCall"),
      reserve=vi.spyOn(BusinessStore.prototype,"reserveCall"),connect=vi.spyOn(CascadeLive.prototype,"connect");
    const send=vi.fn(),close=vi.fn();
    const tutor=new TutorSession({send,close} as unknown as WebSocket,env,settings(env),"owner",null,undefined,mix);
    await tutor.run(JSON.stringify({type:"start",format:"pcm16;rate=8000;ch=1",token:"pilot-channel",callId:"external-pilot",caller:"0500000002"}),"isaac-basic",false);
    expect(identify).not.toHaveBeenCalled();expect(claim).not.toHaveBeenCalled();expect(reserve).not.toHaveBeenCalled();expect(connect).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith(JSON.stringify({type:"hangup"}));
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM call_customers WHERE call_id='external-pilot'").get()).toMatchObject({n:0});
    expect(db.sql.prepare("SELECT details_json FROM diagnostic_events WHERE event_type='pilot_transport' ORDER BY id DESC LIMIT 1").get())
      .toMatchObject({details_json:'{"stage":"caller_not_authorized"}'});
  });
  it("compiles the actual approved production profile for an isolated 888 call without production writes",async()=>{
    const local=controlsFromSettings(true);
    const approved="You are an approved English teacher for all ages. Prefer natural short conversation.";
    await progress.createBot({id:"isaac-basic",label:"Teacher",role:"teacher",description:"",audience:"general",channel_id:"pilot-channel",
      enabled:true,phone_enabled:true,web_enabled:false},local);
    const first=vi.fn(async()=>({settings_json:JSON.stringify({...local,base_prompt:approved,custom_instructions:"PRODUCTION STYLE MARKER: brief natural feedback.",store_transcripts:false,
      voice:"Puck",temperature:1.7})}));
    const bind=vi.fn(()=>({first})),prepare=vi.fn(()=>({bind}));
    Object.assign(env,{PBX_CASCADE_PILOT:"1",PBX_PILOT_ALLOWED_CALLERS:"0500000001",TEST_TEACHER_CHANNEL_ID:"pilot-channel",PBX_PILOT_CAPTURE:"0",LESSON_COACH_MODE:"off",ADMIN_DB:{prepare}});
    const mix={model:"google/gemini-3.1-flash-lite",voice:"chirp-mix-orus",speech:"google" as const,googleKey:"mock",sonioxKey:"mock",openrouterKey:"mock",inworldKey:"",speed:1};
    vi.spyOn(CascadeLive.prototype,"connect").mockResolvedValue();
    vi.spyOn(CascadeLive.prototype,"startGreeting").mockImplementation(()=>{});
    const tutor=new TutorSession({send:vi.fn(),close:vi.fn()} as unknown as WebSocket,env,settings(env),"owner",null,undefined,mix) as any;
    for(const task of ["pbxToAi","aiToOutput","pacedOutput","watchdog"])vi.spyOn(tutor,task).mockResolvedValue(undefined);
    await tutor.run(JSON.stringify({type:"start",format:"pcm16;rate=8000;ch=1",token:"pilot-channel",callId:"pilot-parity",caller:"0500000001"}),"isaac-basic",false);
    expect(tutor.artifact.system_instruction).toContain(approved);
    expect(tutor.artifact.system_instruction).toContain("PRODUCTION STYLE MARKER");
    expect(tutor.artifact.system_instruction).not.toContain("eighth-grade");
    expect(tutor.cascadeConfig).toMatchObject(mix);
    expect(tutor.controls.store_transcripts).toBe(true);
    expect(prepare).toHaveBeenCalledExactlyOnceWith("SELECT settings_json FROM tutor_profile_settings WHERE profile_id = ?");
    expect(bind).toHaveBeenCalledExactlyOnceWith("isaac-basic");
    const snapshot=db.sql.prepare("SELECT system_instruction FROM prompt_snapshots WHERE call_id='pilot-parity'").get();
    expect(snapshot?.system_instruction).toContain(approved);
    expect(db.sql.prepare("SELECT details_json FROM latency_events WHERE call_id='pilot-parity' AND event_name='pilot_teacher_prompt_source'").get()).toMatchObject({details_json:'{"source":"production_profile"}'});
  });
  it.each(["direct", "legacy", "shared", "test", "web"] as const)("enforces phone activation for the %s stream", async (stream) => {
    env.TLIVR_ROUTER_CHANNEL = "router-channel";
    env.TEST_TEACHER_CHANNEL_ID = "test-teacher-channel";
    env.TEST_TEACHER_BEARER_SECRET = "test-bearer";
    await env.DB.prepare("UPDATE bots SET phone_enabled=0 WHERE id='student'").run();
    const send = vi.fn();
    const claim = vi.spyOn(ProgressStore.prototype, "claimCall").mockResolvedValue(false);
    const shared = stream === "shared";
    const web = stream === "web";
    const token = shared ? env.TLIVR_ROUTER_CHANNEL : web ? "portal" : stream === "test" ? env.TEST_TEACHER_CHANNEL_ID : "test-channel";
    if (shared) await b.saveContext("activation-test", { selected_bot: "student" });
    const session = new TutorSession({ send, close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner",
      stream === "test" ? "Bearer test-bearer" : null, web ? { customerId: "learner-a", teacherId: "" } : undefined);
    await session.run(JSON.stringify({ type: "start", token, callId: "activation-test", format: "pcm16;rate=8000;ch=1" }),
      stream === "direct" || web ? "student" : null, shared);
    if (web) expect(claim).toHaveBeenCalledOnce();
    else {
      expect(claim).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledWith(JSON.stringify({ type: "hangup" }));
    }
  });
  it("signals a closing activity once from the server clock, without ending the call", async () => {
    vi.useFakeTimers();
    try {
      const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
      const addContext = vi.fn();
      const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
      session.controls = controls; session.ai = { addContext, close: vi.fn() };
      session.lessonDurationMs = 120000; session.meteredAt = Date.now() - 90000;
      const running = session.watchdog().catch(() => {});
      await vi.advanceTimersByTimeAsync(1500);
      expect(addContext).toHaveBeenCalledOnce();
      expect(addContext.mock.calls[0][0]).toContain("closing roleplay");
      expect(session.reason).toBe("");
      session.stop(); await running;
    } finally { vi.useRealTimers(); }
  });
  it("cleans expired login quota windows without resetting active or unrelated quotas", async () => {
    const now = Date.parse("2027-01-01T10:15:30Z");
    vi.spyOn(Date, "now").mockReturnValue(now);
    const expired = ["portal-ring:phone:abc:2027-01-01T10:14", "portal-ring:phone:abc:2027-01-01T09", "portal-ring:ip:abc:2026-12-31T23", "portal-ring:day:2026-12-31"];
    const active = ["portal-ring:phone:abc:2027-01-01T10:15", "portal-ring:phone:abc:2027-01-01T10", "portal-ring:ip:abc:2027-01-01T10", "portal-ring:day:2027-01-01", "portal-ring:ip:abc:2027-01-01T11", "portal-voice-preview", "gemini"];
    for (const key of [...expired, ...active]) db.sql.prepare("INSERT INTO api_quota VALUES (?,?,?)").run("2026-12", key, 3);
    const initialSettings = db.sql.prepare("SELECT id FROM console_settings").all().map(row => row.id);
    await b.putSetting("portal-auth:expired", { expires: now - 1 });
    await b.putSetting("voice-ticket:expired", { expires: now - 1 });
    await b.putSetting("portal-auth:current", { expires: now + 60000 });
    await cleanupPortalAuth(env);
    expect(db.sql.prepare("SELECT api FROM api_quota").all().map(r => r.api).sort()).toEqual(active.sort());
    expect(db.sql.prepare("SELECT SUM(used) AS used FROM api_quota").get()?.used).toBe(active.length * 3);
    expect(db.sql.prepare("SELECT id FROM console_settings").all().map(r => r.id).sort()).toEqual([...initialSettings, "portal-auth:current"].sort());
  });
  it("serves authenticated JSON before the static SPA fallback", async () => {
    const r = await request("/v1/portal/me");
    expect(r.status).toBe(200);
    const a = await r.json() as any;
    expect(a.customer.name).toBe("Learner A");
    expect(a.teachers).toEqual([]);
    expect(a.materials).toEqual([]);
    expect(a.progress.session_count).toBe(0);
    expect(a.progress).not.toHaveProperty("estimated_cost_usd");
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });
  it("requires the personal token and returns API 404 rather than HTML", async () => {
    expect((await request("/v1/portal/me", "invalid")).status).toBe(401);
    expect((await request("/v1/portal/not-real")).status).toBe(404);
  });
  it("saves vocabulary and one active teacher and actually applies them to the telephone tutor", async () => {
    db.sql.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('pro','learner-a','school-pace','school','pro',119,0,200,'2999-01-01','2020-01-01')").run();
    const material = await (await request("/v1/portal/materials", tokenA, { name: "עבודה", words: ["appointment", "opportunity", "appointment"] })).json() as any;
    const teacher = await (await request("/v1/portal/teachers", tokenA, { ...config, material_id: material.id })).json() as any;
    const activated = await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id });
    expect(activated.status).toBe(200);
    const preference = await b.loadContext("preferences:learner-a");
    expect(preference).toMatchObject({ teacher_bot: "student", active_teacher: teacher.id, school_mode: "free" });
    await startSchool(b, progress, settings(env), "test-ivr", "learner-a");
    expect((await b.loadContext("test-ivr")).selected_bot).toBe("student");
    const controls = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(controls.voice).toBe("Puck");
    expect(controls.custom_vocabulary).toEqual(["appointment", "opportunity"]);
    expect(controls.learner_instructions).toContain("playful");
    expect(controls.learner_instructions).toContain("slow");
    expect(controls.learner_instructions).toContain("business");
  });
  it("keeps the active personal teacher ahead of legacy fallbacks on ordinary entry, while honoring explicit selection", async () => {
    await progress.createBot({ id: "personal-base", label: "Personal base", role: "teacher", description: "", audience: "general", channel_id: "personal-channel", phone_enabled: true, web_enabled: true, enabled: true }, controlsFromSettings(false));
    const teacher = await b.save(teachersKind("learner-a"), TeacherSchema.parse({ name: "Personal", base_bot: "personal-base", conversation_mode: "guided" }));
    await b.savePreference("learner-a", { active_teacher: teacher.id, teacher_bot: "student", selected_bot: "student", mode: "free" });
    await startSchool(b, progress, settings(env), "active-personal", "learner-a");
    expect(await b.loadContext("active-personal")).toMatchObject({ selected_bot: "personal-base", teacher_fallback: false });
    expect(await runtimeContext(b, "active-personal")).toContain("does not select a free-conversation teaching style");
    await startSchool(b, progress, settings(env), "explicit-base", "learner-a", "student");
    expect(await b.loadContext("explicit-base")).toMatchObject({ selected_bot: "student" });
    db.sql.prepare("UPDATE bots SET phone_enabled=0 WHERE id='personal-base'").run();
    await startSchool(b, progress, settings(env), "fallback-base", "learner-a");
    expect(await b.loadContext("fallback-base")).toMatchObject({ selected_bot: "student", teacher_fallback: true });
    expect(await quickOpening(b, "fallback-base")).toContain("המורה האישי לא זמין");
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ active_teacher: teacher.id });
  });
  it("separates mandatory template guidance from personal choices while retaining both and school scope", async () => {
    const c = await applyLearnerControls(b, "learner-a", { id:"student", role:"teacher" }, {
      ...controlsFromSettings(false), custom_instructions:"Original CRM guidance.", required_template_instructions:"Do not teach the topic of cats."
    });
    expect(c.custom_instructions).toBe("Original CRM guidance.");
    expect(c.learner_instructions).toContain("SpeakCall learner preferences");
    const instruction = buildSystemInstruction(c, "Previous learning notes");
    expect(instruction).toContain("REQUIRED TEMPLATE RULES");
    expect(instruction).toContain("Do not teach the topic of cats.");
    expect(instruction).toContain("ACTIVE LEARNER PREFERENCES");
    expect(instruction).toContain("English-school scope");
    expect(instruction).toContain("subject to school and required template rules");
    expect(instruction).toContain("TARGET VOCABULARY");
  });
  it("routes a root-menu system and the existing /99 system with their own extension bases", async () => {
    const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575,0765674434", TLIVR_PROJECT_PATH: "/99,/" } as Env;
    const call = (phone: string, path: string, id: string, extra = "", route = "main") => handleCallback(new Request(`https://x/v1/technoline/ivr/main?key=cb&PBXcallId=${id}&PBXnum=${phone}&PBXextensionPath=${encodeURIComponent(path)}&PBXphone=0500000001${extra}`), pbxEnv, settings(pbxEnv), route);
    expect((await call("0765674434", "/", "root-call", "&isaacMain=1")).goTo).toBe("/7");
    expect((await b.loadContext("root-call")).pbx_base).toBe("/");
    expect((await call("0765674434", "/", "root-menu", "&isaacMain=2")).goTo).toBe("/2");
    expect((await call("0765674434", "/2", "root-area", "&isaacOptions=1", "options")).goTo).toBe("/2/1");
    expect((await call("0765673575", "/99", "old-call", "&isaacMain=1")).goTo).toBe("/99/7");
    await expect(call("0765673575", "/5", "taxi-call")).rejects.toMatchObject({ status: 403 });
    await expect(call("0700000000", "/", "foreign-call")).rejects.toMatchObject({ status: 400 });
  });
  it("routes Pirsumfon directly to the verified main greeting and keeps the first-lesson sales flow across calls", async () => {
    const pbxEnv = {
      ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_BODY_SECRET: "body-test",
      TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/", TLIVR_SYSTEM_API_KEY: "system-test",
    } as Env;
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil(promise: Promise<unknown>) { pending.push(promise); } } as unknown as ExecutionContext;
    const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ status: "OK", errorCode: 0 }));
    vi.stubGlobal("fetch", send);
    const dial = (id: string, route = "ad", path = "50", phone = "0501112233", extra: Record<string, string> = {}) =>
      worker.fetch(new Request("https://voice.example/v1/technoline/ivr/" + route, {
        method: "POST",
        body: new URLSearchParams({
          callback_key: "body-test", PBXnum: "0765673575", PBXphone: phone, PBXcallId: id,
          PBXextensionPath: path, PBXcallStatus: "CALL", ...extra,
        }),
      }), pbxEnv, ctx).then(r => r.json());
    try {
      const welcome = await dial("pirsumfon-1");
      expect(welcome).toEqual({ type: "goTo", goTo: "/" });
      expect(await dial("pirsumfon-1")).toEqual(welcome);
      expect(await dial("pirsumfon-1", "ad", "50", "0501112233", { PBXcallStatus: "HANGUP" })).toEqual({ type: "hangup" });
      expect(await dial("outside", "ad", "51")).toMatchObject({ type: "goTo", goTo: "/7" });
      expect(await dial("pirsumfon-hidden", "ad", "50", "anonymous")).toMatchObject({ name: "hiddenCallerEnd" });
      await dial("pirsumfon-2", "ad", "50", "0501112244");
      await dial("pirsumfon-3", "ad", "50", "0501112255");
      await Promise.all(pending);
      expect(send.mock.calls.map(([, init]) => JSON.parse(init.body as string))).toEqual([
        expect.objectContaining({ phones: ["0501112233"], messagesType: "RH", callId: "0765674487", dialRetries: 0 }),
        expect.objectContaining({ phones: ["0501112244"], messagesType: "RH", callId: "0765674429", dialRetries: 0 }),
        expect.objectContaining({ phones: ["0501112255"], messagesType: "RH", callId: "0765674487", dialRetries: 0 }),
      ]);
      expect(send.mock.calls[0][0]).toBe("https://api.tlivr.com/campaignApi.php");
      const externalIds = send.mock.calls.map(([, init]) => JSON.parse(init.body as string).externalID);
      expect(new Set(externalIds).size).toBe(3);
      for (const id of externalIds) expect(id).toMatch(/^pirsumfon-[a-f0-9]{7}-[a-f0-9]{32}$/);
      expect(await b.loadContext("pirsumfon-1")).not.toHaveProperty("entry");
      expect(await dial("pirsumfon-1", "school", "1")).toMatchObject({ type: "goTo", goTo: "/7" });
      for (const did of ["0765674487", "0765674429"]) {
        const id = "redial-" + did;
        expect(await dial(id, "school", "1", "0501112233", { PBXdid: did })).toMatchObject({ type: "goTo", goTo: "/7" });
        expect(await b.loadContext(id)).toMatchObject({ entry: "ad", campaign: "pirsumfon", ad_new_caller: true, primary_teacher_entry: true });
        expect(await quickOpening(b, id)).toContain("Do not ask for name, level or other intake details");
        expect(await runtimeContext(b, id)).toContain("Ad caller flow");
      }
      await markQuickIntro(b, "pirsumfon-1", (await b.customerForCall("pirsumfon-1"))!);
      await dial("after-first-lesson", "school", "1");
      expect(await b.loadContext("after-first-lesson")).toMatchObject({ entry: "ad", ad_new_caller: true });
      expect(await saveIntake(b, (await b.customerForCall("pirsumfon-1"))!, null, { goal: "other", level: "beginner" })).toBe(true);
      await dial("after-saved-intake", "school", "1");
      expect(await b.loadContext("after-saved-intake")).not.toHaveProperty("entry");
      expect((await b.list("ad-entries")).filter(entry => entry.campaign === "pirsumfon")).toHaveLength(3);

      vi.spyOn(console, "warn").mockImplementationOnce(() => undefined);
      send.mockResolvedValueOnce(Response.json({ status: "ERROR", errorCode: 6 }));
      expect(await dial("provider-unavailable")).toEqual(welcome);
      await Promise.all(pending);
      expect(console.warn).toHaveBeenCalledWith("Pirsumfon ping failed");
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
  it.each([undefined, {}])("keeps ad intake across calls until a valid plan is saved: %j", async plan => {
    await b.savePreference("learner-a", { intro_school_seen: true, ad_campaign: "radio-news", plan });
    await startAdEntry(b, progress, settings(env), "unfinished-ad", "learner-a", "radio-news");
    expect(await b.loadContext("unfinished-ad")).toMatchObject({ entry: "ad", ad_new_caller: true });
    await startSchool(b, progress, settings(env), "unfinished-redial", "learner-a");
    expect(await b.loadContext("unfinished-redial")).toMatchObject({ entry: "ad", campaign: "radio-news", ad_new_caller: true });
    expect(await runtimeContext(b, "unfinished-redial")).toContain("begin practice immediately without asking name, level or goal");
    expect(await saveIntake(b, "learner-a", null, { goal: "other", level: "invalid" })).toBe(false);
    await startSchool(b, progress, settings(env), "failed-intake-redial", "learner-a");
    expect(await b.loadContext("failed-intake-redial")).toMatchObject({ entry: "ad", ad_new_caller: true });
    expect(await saveIntake(b, "learner-a", null, { goal: "other", level: "beginner" })).toBe(true);
    await startSchool(b, progress, settings(env), "saved-intake-redial", "learner-a");
    expect(await b.loadContext("saved-intake-redial")).not.toHaveProperty("entry");
    await startAdEntry(b, progress, settings(env), "returning-ad", "learner-a", "radio-news");
    expect(await b.loadContext("returning-ad")).toMatchObject({ entry: "ad", ad_new_caller: false });
  });

  it.each([false, true])("starts phone practice without an intake gate for an ad override=%s", async ad => {
    vi.useFakeTimers();
    await progress.saveControls("student", { ...controlsFromSettings(false), custom_instructions: "Preserve this CRM administrator guidance." });
    if (ad) await b.savePreference("learner-a", { intro_school_seen: true, ad_campaign: "radio-news" });
    await startSchool(b, progress, settings(env), "intake-prompt", "learner-a");
    vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
    vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
    const tutor = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    for (const task of ["pbxToAi", "aiToOutput", "pacedOutput", "watchdog"]) vi.spyOn(tutor, task).mockResolvedValue(undefined);
    await tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "test-channel", callId: "intake-prompt", caller: "0500000001" }), "student", false);
    const system = tutor.artifact.system_instruction;
    expect(system).toContain("Preserve this CRM administrator guidance.");
    expect(system).not.toContain("First call: before practising, run a short Hebrew intake");
    expect(system).toContain("PHONE DIRECT PRACTICE");
    expect(system).toContain("do not request a name even if unknown");
    expect(system).toContain("begin with a warm brief greeting and an achievable exchange");
    expect(tutor.artifact.opening_message).not.toContain("ask for their first name");
    expect(system).not.toContain("minutes per lesson");
    expect(system.match(/Ad caller flow \(authoritative/g) ?? []).toHaveLength(ad ? 1 : 0);
    expect(tutor.controls.intake_pending).toBe(false);
    expect((await b.loadContext("preferences:learner-a")).plan).toBeUndefined();
  });

  it.each([
    { lead: "campaign", context: { entry: "ad" }, primary: true, config: "saved" },
    { lead: "offer", context: { offer_call: "offer-id" }, primary: true, config: "saved" },
    { lead: "campaign", context: { entry: "ad" }, primary: false, config: "saved" },
    { lead: "offer", context: { offer_call: "offer-id" }, primary: false, config: "saved" },
    { lead: "campaign", context: { entry: "ad" }, primary: true, config: "empty" },
    { lead: "regular", context: {}, primary: true, config: "unavailable" },
    { lead: "regular", context: {}, primary: true, config: "missing" },
    { lead: "regular", context: {}, primary: true, config: "empty", basic: true },
    { lead: "/2 teacher selection", context: {}, primary: true, config: "saved", option: "teachers" },
    { lead: "/2 lesson type", context: {}, primary: true, config: "saved", option: "mode" },
    { lead: "/2 teacher selection", context: {}, primary: true, config: "empty", option: "teachers" },
    { lead: "paid tier", context: {}, primary: true, config:"tiered", paying:true, reservation:"paid", selectedTier:"paid" },
    { lead: "expired/gift tier", context: {}, primary: true, config:"tiered", paying:false, reservation:"paid", selectedTier:"interest" },
    { lead: "prospect tier", context: {}, primary: true, config:"tiered", reservation:"free", selectedTier:"interest" },
    { lead: "offer exception", context: {offer_call:"offer-id"}, primary:true, config:"tiered", paying:true,reservation:"paid",selectedTier:"default" },
    { lead: "paid campaign exception", context:{entry:"ad"},primary:true,config:"tiered",paying:true,reservation:"paid",selectedTier:"interest" },
  ])("selects voice for a $lead call (primary=$primary, config=$config, basic=$basic)", async ({ context, primary, config, basic, option, paying, reservation, selectedTier }) => {
    const fault = primary && config !== "saved" && config!=="tiered" && !basic;
    vi.spyOn(staticGoogle,"fixedTerminalWav").mockResolvedValue(wav(noticePcm("fault"),8000));
    vi.useFakeTimers();
    const callId = "school-voice";
    env.TLIVR_ROUTER_CHANNEL = "router-channel";
    const publishedMix = {
      sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", model: "google/gemini-2.5-flash", voice: "Amos",
      speed: 1.15, endpointMs: 700, temperature: 0.4,
    };
    const voiceSettings = vi.fn(async () => {
      if (config === "unavailable") throw new Error("settings service unavailable");
      if(config==="tiered")return Response.json({default:publishedMix,tiers:{interest:{...publishedMix,model:"google/gemini-3.1-flash-lite",voice:"Adrian",speech:"soniox",speed:1},
        paid:{...publishedMix,voice:"chirp-mix-orus",speech:"google",googleKey:"mock-google",speed:1}}});
      return Response.json(config === "saved" ? publishedMix : null);
    });
    if (config !== "missing") env.SCHOOL_VOICE_SETTINGS = { fetch: voiceSettings } as unknown as Fetcher;
    if (option) {
      Object.assign(env, { TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/" });
      const call = (route: string, path: string, selection: Record<string, string> = {}) => handleCallback(
        new Request("https://x/v1/technoline/ivr/" + route + "?" + new URLSearchParams({
          key: "cb", PBXcallId: callId, PBXnum: "0765673575", PBXextensionPath: path, PBXphone: "0500000001", ...selection,
        })), env, settings(env), route);
      const path = option === "teachers" ? "/2/1" : "/2/2";
      expect((await call("main", "/", { isaacMain: "2" })).goTo).toBe("/2");
      expect((await call("options", "/2", { isaacOptions: option === "teachers" ? "1" : "2" })).goTo).toBe(path);
      expect((await call(option, path)).type).toBe("simpleMenu");
      expect((await call(option, path, option === "teachers" ? { isaacBotChoice: "1" } : { isaacLearningPref: "3" })).goTo).toBe("/7");
    } else {
      await b.identifyCall("0500000001", callId, "ivr");
      await b.saveContext(callId, { selected_bot: "student", quick_entry: "school", primary_teacher_entry: primary, ...context });
    }
    vi.spyOn(BusinessStore.prototype, "reserveCall").mockResolvedValue({ seconds: 240, mode: basic ? "basic" : reservation??"free" });
    const reservationProof=vi.spyOn(BusinessStore.prototype,"hasPaidSchoolReservation").mockResolvedValue(paying??false);
    const cascade = vi.spyOn(CascadeLive.prototype, "connect").mockResolvedValue();
    const gemini = vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue();
    vi.spyOn(CascadeLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
    const speak = vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(FRAME_BYTES));
    const send = vi.fn();
    const tutor = new TutorSession({ send, close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner") as any;
    const basicListen = vi.spyOn(tutor, "basicListen").mockResolvedValue(undefined);
    for (const task of ["pbxToAi", "aiToOutput", "pacedOutput", "watchdog"]) vi.spyOn(tutor, task).mockResolvedValue(undefined);
    const finalNotice = vi.spyOn(tutor, "playFinalNotice");
    const running = tutor.run(JSON.stringify({ type: "start", format: "pcm16;rate=8000;ch=1", token: "router-channel", callId, caller: "0500000001" }), null, true);
    if (fault) {
      await vi.waitFor(() => expect(finalNotice).toHaveBeenCalled(), { timeout: 3000 });
      await vi.advanceTimersByTimeAsync(6000);
    }
    await running;
    expect(voiceSettings).toHaveBeenCalledTimes(primary && config !== "missing" ? 1 : 0);
    expect(cascade).toHaveBeenCalledTimes(primary && (config === "saved" || config==="tiered") ? 1 : 0);
    if (primary && config === "saved") expect(cascade.mock.contexts[0]).toMatchObject({ config: { ...publishedMix, speed: 1.3 } });
    if(selectedTier)expect(cascade.mock.contexts[0]).toMatchObject({config:{voice:selectedTier==="paid"?"chirp-mix-orus":selectedTier==="interest"?"Adrian":"Amos",speed:selectedTier==="default"?1.3:1}});
    if(config==="tiered")expect(reservationProof).toHaveBeenCalledTimes(reservation==="paid"&&!context.offer_call&&!context.entry?1:0);
    expect(gemini).toHaveBeenCalledTimes(primary ? 0 : 1);
    expect(basicListen).toHaveBeenCalledTimes(basic ? 1 : 0);
    expect(speak).not.toHaveBeenCalled();
    if (fault) {
      expect(send).toHaveBeenNthCalledWith(1, noticePcm("fault").slice(0, FRAME_BYTES));
      expect(send).toHaveBeenLastCalledWith(JSON.stringify({type:"transfer_extension",target:option ? "/4" : "/99/4"}));
    }
  });

  it("opens the lesson and translator without dictating a menu phrase", async () => {
    await b.saveContext("quick-school", { quick_entry: "school" });
    await b.saveContext("quick-translation", { quick_entry: "translation" });
    expect(await quickOpening(b, "quick-school")).toContain("ספיקול, פשוט לדבר. אם צריך את התפריט, מספיק לבקש.");
    expect(await quickOpening(b, "quick-translation")).toContain("ספיקול, תרגום. אם צריך את התפריט, מספיק לבקש. מה לתרגם?");
    expect(await runtimeContext(b, "quick-translation")).toContain("navigation request in the caller's own words");
  });

  it("uses the actual practical scene rather than a generic question in the school greeting", async () => {
    await b.saveContext("scene-school", { quick_entry: "school" });
    await b.savePreference("learner-a", { topic: "everyday", level: "beginner" });
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false), undefined, "phone");
    const opening = await quickOpening(b, "scene-school", c.lesson);
    expect(opening).toContain('"order a drink politely"');
    expect(opening).toContain("briefly state the concrete goal and one useful clue in Hebrew");
    expect(opening).not.toContain("פתחו בשאלה אחת שמתאימה לה");
    await b.saveContext("scene-ad", { quick_entry: "school", entry: "ad" });
    expect(await quickOpening(b, "scene-ad", c.lesson)).toContain("one useful clue in Hebrew");
    expect(await runtimeContext(b, "scene-ad", true)).not.toContain("Beginners practise a useful short English sentence");
  });

  it("routes an ad press-1 to the same school teacher with an ad opening, sales tools and a campaign report", async () => {
    const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/99" } as Env;
    const call = (id: string, campaign: string, choice = "") => handleCallback(new Request(`https://x/v1/technoline/ivr/ad?key=cb&PBXcallId=${id}&PBXnum=0765673575&PBXextensionPath=%2F99&PBXphone=0501112233&campaign=${encodeURIComponent(campaign)}${choice}`), pbxEnv, settings(pbxEnv), "ad");
    expect((await call("ad-1", "Radio News")).goTo).toBe("/99/7");
    const first = await b.loadContext("ad-1");
    expect(first).toMatchObject({ entry: "ad", campaign: "radio-news", ad_new_caller: true, quick_entry: "school", primary_teacher_entry: true });
    expect(first.selected_bot).toBeTruthy();
    expect(await quickOpening(b, "ad-1")).toContain("Do not mention a duration");
    expect(await quickOpening(b, "ad-1")).not.toContain("עשר הדקות");
    const runtime = await runtimeContext(b, "ad-1");
    expect(runtime).toContain("No verified public prices available");
    expect(runtime).not.toContain("59 ש\"ח לחודש");
    expect(runtime).toContain("Never offer a discounted first month");
    expect(runtime).toContain("preserving all digits and leading zeros");
    expect(runtime).toContain("Do not offer to email the lesson summary or collect an email address unprompted.");
    expect(runtime).toContain("not a repeat-after-me drill");
    expect(runtime).toContain("begin practice immediately without asking name, level or goal");
    expect(runtime).not.toContain("הפעם האחרונה שהבנת שאתה חייב לדעת אנגלית");
    expect(runtime).toContain("after the application signals 90 seconds of practice");
    expect(runtime).toContain("כאן אפשר פשוט לדבר ולהתאמן בלי לחץ");
    expect(runtime).toContain("Do not interrupt practice, repeat a pitch, or imply unlimited access");
    expect(runtime).not.toContain("בספיקול לומדים לדבר דרך שיחה");
    const customerId = (await b.customerForCall("ad-1"))!;
    expect(await recordSalesTool(b, customerId, "ad-1", "request_payment_link", { plan_id: "school-pace", channel: "email" })).toBe(false);
    expect(await recordSalesTool(b, customerId, "ad-1", "save_email", { email: "not an email" })).toBe(false);
    const mail = { send: vi.fn(async () => ({ messageId: "m" })) } as unknown as SendEmail;
    await b.savePreference(customerId, { learner_name: "<יצחק>" });
    expect(await quickOpening(b, "ad-1")).toContain("without asking for it");
    expect(await runtimeContext(b, "ad-1")).toContain("name is already known; never ask for it");
    expect(await recordSalesTool(b, customerId, "ad-1", "save_email", { email: "Learner001@Example42.com", words: ["meeting", "<b>"], summary: "אמרת 9 משפטים" }, mail)).toBe(true);
    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({ from: "noreply@speakcall.app", to: "learner001@example42.com", text: expect.stringContaining("meeting"), html: expect.stringContaining("&lt;b&gt;") }));
    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({
      text: expect.stringContaining("שלום <יצחק>, זה יַנקי מצוות ההוראה של ספיקול."),
      html: expect.stringContaining("שלום &lt;יצחק&gt;, זה יַנקי מצוות ההוראה של ספיקול."),
    }));
    expect(await recordSalesTool(b, customerId, "ad-1", "schedule_next_lesson", { day: "tomorrow", part_of_day: "evening" })).toBe(true);
    expect(await recordSalesTool(b, customerId, "ad-1", "request_payment_link", { plan_id: "trial-29", channel: "sms" })).toBe(false);
    await b.save("packages", {...PRICING_PACKAGES.find(p=>p.id==="school-pace")!,active:false}, "school-pace");
    expect(await recordSalesTool(b, customerId, "ad-1", "request_payment_link", { plan_id: "school-pace", channel: "email" }, mail)).toBe(false);
    await b.save("packages", {...PRICING_PACKAGES.find(p=>p.id==="school-pace")!,price_ils:127}, "school-pace");
    await b.save("packages", PRICING_PACKAGES.find(p=>p.id==="school-step")!, "school-step");
    expect(await recordSalesTool(b, customerId, "ad-1", "request_payment_link", { plan_id: "school-pace", channel: "email" }, mail)).toBe(true);
    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({text:expect.stringContaining('₪127 כולל מע״מ לחודש. 200 דקות בכל חודש.')}));

    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({ to: "learner001@example42.com", text: expect.stringContaining("https://speakool.net/learn?plan=school-pace&src=ad-radio-news") }));
    expect(await recordSalesTool(b, customerId, "ad-1", "request_payment_link", { plan_id: "school-step", channel: "sms" }, mail)).toBe(true);
    expect(mail.send).toHaveBeenCalledTimes(2);
    expect(await b.loadContext("preferences:" + customerId)).toMatchObject({ email: "learner001@example42.com", next_lesson: { day: "tomorrow", part_of_day: "evening" }, ad_campaign: "radio-news" });
    await b.savePreference(customerId, { intro_school_seen: true });
    expect(await saveIntake(b, customerId, null, { goal: "other", level: "beginner" })).toBe(true);
    await call("ad-2", "radio-news");
    expect((await call("ad-2", "radio-news", "&isaacTeacher=1")).goTo).toBe("/99/7");
    expect(await b.loadContext("ad-2")).toMatchObject({ ad_new_caller: false, quick_entry: "school", primary_teacher_entry: true });
    expect(await quickOpening(b, "ad-2")).toContain("returning learner");
    const report = await adCampaignReport(pbxEnv);
    expect(report.campaigns).toEqual([{ campaign: "radio-news", calls: 2, new_callers: 1, returning_callers: 1, lessons_booked: 1, emails: 1, payment_links: 2 }]);
    expect(report.followups).toHaveLength(2);
    expect(report.followups.every((f) => f.phone === "0501112233")).toBe(true);
    expect(report.followups.find((f) => f.type === "payment_link")).toMatchObject({ channel: "sms", link: "https://speakool.net/learn?plan=school-step&src=ad-radio-news", status: "pending" });
    // Requested payment-link email only; mock mailbox, never send a real message.
    const {enableStartIntro}=await import("./start-intro-fixture");
    enableStartIntro(db.sql);
    expect(await recordSalesTool(b,customerId,"ad-1","request_payment_link",{plan_id:"school-step",channel:"email"},mail)).toBe(true);
    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({text:expect.stringContaining("₪25 כולל מע״מ")}));
    const introText=String((vi.mocked(mail.send).mock.calls.at(-1)![0] as any).text);
    expect(introText).toContain("₪59 כולל מע״מ לחודש");
    expect(introText).toContain("180 דקות בכל חודש");
    expect(introText).toContain("המחיר הסופי יוצג לפני התשלום");
    expect(introText).not.toContain("נותרו");
    db.sql.exec("UPDATE start_intro_policy SET enabled=0");
    expect(await recordSalesTool(b,customerId,"ad-1","request_payment_link",{plan_id:"school-step",channel:"email"},mail)).toBe(true);
    expect(String((vi.mocked(mail.send).mock.calls.at(-1)![0] as any).text)).not.toContain("₪25");
  });
  it("uses the active teacher's name without inventing a learner name", () => {
    expect(wordsEmail([], "", "יוסף").text[0]).toBe("שלום, זה יוסף מצוות ההוראה של ספיקול.");
    expect(wordsEmail([], "", "אסתי", "יצחק", true).text[0]).toBe("שלום יצחק, זו אסתי מצוות ההוראה של ספיקול.");
  });
  it("starts the sales timer after intake and the first practice response, not at connection", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = new TutorSession({} as WebSocket, env, settings(env), "owner");
    session["controls"] = { sales: true, intake_pending: true } as NonNullable<typeof session["controls"]>;
    session["learnerSeen"] = true;
    const start = Date.now();
    expect(await session["recordTool"]({ name: "start_ad_practice" })).toBe(false);
    vi.setSystemTime(start + 120000);
    session["maybeOpenSalesWindow"](Date.now());
    expect(session["salesWindowOpen"]).toBe(false);
    session["controls"].intake_pending = false;
    expect(await session["recordTool"]({ name: "start_ad_practice" })).toBe(true);
    vi.setSystemTime(start + 209999);
    session["maybeOpenSalesWindow"](Date.now());
    expect(session["salesWindowOpen"]).toBe(false);
    session["maybeOpenSalesWindow"](Date.now() + 1);
    expect(session["salesWindowOpen"]).toBe(true);
  });
  it("never retries a summary campaign after an ambiguous response or sends from another line", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(new Date("2026-01-04T10:00:00Z"));
    Object.assign(env, { TLIVR_SYSTEM_API_KEY: "mock", GOOGLE_TTS_SERVICE_ACCOUNT_JSON: "mock", TLIVR_SYSTEM_PHONE: "0765673575" });
    const makeAudio = vi.fn(async () => new Uint8Array(100000));
    const fetcher = vi.fn().mockRejectedValue(new Error("ambiguous provider response"));
    vi.stubGlobal("fetch", fetcher);
    expect(await callWithLessonSummary({ ...env, TLIVR_SYSTEM_PHONE: "0765674434" }, "0500000001", "wrong-line", makeAudio)).toBe(false);
    expect(await callWithLessonSummary(env, "0500000001", "same-call", makeAudio)).toBe(false);
    expect(await callWithLessonSummary(env, "0500000001", "same-call", makeAudio)).toBe(false);
    expect(makeAudio).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(db.sql.prepare("SELECT source,status,attempts FROM callback_requests").all()).toEqual([{ source: "lesson_summary", status: "failed", attempts: 1 }]);
  });

  it.each([
    ["אני רוצה שיחת סיכום.", true, false],
    ["כן", true, false],
    ["בטח, תודה!", true, false],
    ["Yes, please.", true, false],
    ["לא, תודה.", false, false],
    ["No, thanks.", false, false],
    ["", false, false],
    ["אני לא רוצה שיחת סיכום", false, false],
    ["אני רוצה שיחת סיכום.", false, true],
    ["Sure, that would help.", false, "Don't send me a summary."],
  ] as const)("only dials after closing, with unrevoked consent: %s / expected=%s", async (speech, accepted, revoked) => {
    const at = new Date("2026-01-04T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(at);
    Object.assign(env, {
      TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "pbx-key", TLIVR_SYSTEM_PHONE: "0765673575, 0765674434",
      TLIVR_ROUTER_CHANNEL: "router-channel", TLIVR_SYSTEM_API_KEY: "mock-key", GOOGLE_TTS_SERVICE_ACCOUNT_JSON: "mock-tts",
    });
    const s = settings(env);
    expect((await handleCallback(new Request("https://x/v1/technoline/ivr/main?key=pbx-key&PBXcallId=qa-recap&PBXnum=0765673575&PBXextensionPath=%2F99&PBXphone=0500000001&isaacMain=1"), env, s, "main")).goTo).toBe("/99/7");
    env.SCHOOL_VOICE_SETTINGS = { fetch: async () => Response.json({
      sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", model: "google/gemini-2.5-flash", voice: "Amos",
    }) } as unknown as Fetcher;
    vi.spyOn(CascadeLive.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(CascadeLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "addContext").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "close").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "submitToolResult").mockImplementation(() => {});
    const next = vi.spyOn(CascadeLive.prototype, "next").mockResolvedValue({ type: "closed" })
      .mockResolvedValueOnce({ type: "transcript", role: "tutor", text: "שיחת סיכום תעזור? לשלוח?" })
      .mockResolvedValueOnce({ type: "turn_complete" })
      .mockResolvedValueOnce({ type: "transcript", role: "learner", text: speech })
      .mockResolvedValueOnce({ type: "tool_call", calls: [{ name: "request_summary_callback" }] })
      .mockResolvedValueOnce({ type: "turn_complete" });
    if (revoked) next.mockResolvedValueOnce({ type: "transcript", role: "learner", text: typeof revoked === "string" ? revoked : "לא רוצה שיחת סיכום" });
    next.mockResolvedValueOnce({ type: "tool_call", calls: [
      { name: "record_lesson_summary", args: { summary_he: "סיכום", success_he: "הצלחה", next_step_he: "המשך", points: 42 } },
      { name: "end_session", args: { reason: "caller_requested" } },
    ] });
    const tts = vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(100000));
    const close = vi.fn();
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(close).toHaveBeenCalledOnce();
      const form = init.body as FormData;
      expect(form.get("callId")).toBe("0765673575");
      expect(form.get("phones")).toBe("0500000001");
      expect(form.get("dialRetries")).toBe("0");
      expect(form.get("betweenRetries")).toBe("20");
      expect(form.get("externalID")).toMatch(/^[a-f0-9]{17}-[a-f0-9]{32}$/);
      expect((form.get("audioFile") as File).type).toBe("audio/wav");
      return Response.json({ status: "OK", errorCode: 0 });
    });
    vi.stubGlobal("fetch", fetcher);
    const session = new TutorSession({ send: vi.fn(), close } as unknown as WebSocket, env, s, "owner");
    await session.run(JSON.stringify({ type: "start", token: "router-channel", callId: "qa-recap", caller: "0500000001", format: "pcm16;rate=8000;ch=1" }), null, true);
    expect(fetcher).toHaveBeenCalledTimes(accepted ? 1 : 0);
    if (accepted) {
      expect(tts).toHaveBeenCalledWith(expect.stringContaining("42 נקודות"), "he-IL", "Standard-B", false);
      expect(db.sql.prepare("SELECT status FROM callback_requests").get()?.status).toBe("dialed");
    } else expect(tts).not.toHaveBeenCalled();
  });

  it("keeps summary callback consent across tutor interruption, duplicate tool call, and llm drop", async () => {
    const at = new Date("2026-01-04T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(at);
    Object.assign(env, {
      TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "pbx-key", TLIVR_SYSTEM_PHONE: "0765673575, 0765674434",
      TLIVR_ROUTER_CHANNEL: "router-channel", TLIVR_SYSTEM_API_KEY: "mock-key", GOOGLE_TTS_SERVICE_ACCOUNT_JSON: "mock-tts",
    });
    const s = settings(env);
    expect((await handleCallback(new Request("https://x/v1/technoline/ivr/main?key=pbx-key&PBXcallId=qa-recap-int&PBXnum=0765673575&PBXextensionPath=%2F99&PBXphone=0500000001&isaacMain=1"), env, s, "main")).goTo).toBe("/99/7");
    env.SCHOOL_VOICE_SETTINGS = { fetch: async () => Response.json({
      sonioxKey: "mock", openrouterKey: "mock", inworldKey: "mock", model: "google/gemini-2.5-flash", voice: "Amos",
    }) } as unknown as Fetcher;
    vi.spyOn(CascadeLive.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(CascadeLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "addContext").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "close").mockImplementation(() => {});
    const submitToolResult = vi.spyOn(CascadeLive.prototype, "submitToolResult").mockImplementation(() => {});
    vi.spyOn(CascadeLive.prototype, "next").mockResolvedValue({ type: "cascade_llm_unavailable", since: at.getTime() })
      .mockResolvedValueOnce({ type: "transcript", role: "tutor", text: "שיחת סיכום תעזור? לשלוח?" })
      .mockResolvedValueOnce({ type: "turn_complete" })
      .mockResolvedValueOnce({ type: "transcript", role: "learner", text: "כן.", finished: true })
      .mockResolvedValueOnce({ type: "interrupted" })
      .mockResolvedValueOnce({ type: "tool_call", calls: [{ id: "c1", name: "request_summary_callback" }] })
      .mockResolvedValueOnce({ type: "turn_complete" })
      .mockResolvedValueOnce({ type: "tool_call", calls: [{ id: "c2", name: "request_summary_callback" }] });
    vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(100000));
    vi.spyOn(TutorSession.prototype as any, "playFinalNotice").mockResolvedValue(undefined);
    const fetcher = vi.fn(async () => Response.json({ status: "OK", errorCode: 0 }));
    vi.stubGlobal("fetch", fetcher);
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, s, "owner");
    await session.run(JSON.stringify({ type: "start", token: "router-channel", callId: "qa-recap-int", caller: "0500000001", format: "pcm16;rate=8000;ch=1" }), null, true);
    expect(submitToolResult).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", name: "request_summary_callback" }), true, undefined);
    expect(submitToolResult).toHaveBeenCalledWith(expect.objectContaining({ id: "c2", name: "request_summary_callback" }), true, undefined);
    expect(fetcher).not.toHaveBeenCalled();
    const ended = "https://x/v1/technoline/ivr/service?key=pbx-key&PBXcallId=qa-recap-int&PBXnum=0765673575&PBXextensionPath=%2F99%2F4&PBXphone=0500000001&PBXcallStatus=HANGUP";
    for(let i=0;i<2;i++) await handleCallback(new Request(ended),env,s,"service");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each([
    { name: "Hebrew confirmation", address: "a012@example.com", answer: ["כן, זה נכון."], confirmed: true },
    { name: "English confirmation of a spelled address", address: "a zero one two at example dot com", answer: ["Yes, that address is correct."], confirmed: true },
    { name: "rejection", address: "a012@example.com", answer: ["לא, זה לא נכון."] },
    { name: "correction", address: "a012@example.com", answer: ["Yes", ", but the last digit is wrong."] },
    { name: "missing read-back", address: null, answer: ["כן"] },
    { name: "incomplete read-back", address: "a12@example.com", answer: ["כן"] },
    { name: "no learner reply", address: "a012@example.com", answer: [] },
    { name: "unspoken read-back", address: "a012@example.com", answer: ["כן"], noAudio: true },
    { name: "interrupted read-back", address: "a012@example.com", answer: ["כן"], interrupted: true },
    { name: "changed address at send time", address: "a012@example.com", answer: ["כן"], sendTo: "a12@example.com" },
  ])("gates email delivery on the actual voice turn: $name", async ({ address, answer, confirmed, noAudio, interrupted, sendTo }) => {
      const send = vi.fn(async () => ({ messageId: "m" }));
      env.PORTAL_EMAIL = { send } as unknown as SendEmail;
      const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null) as any;
      session.profileId = "student"; session.customerId = "learner-a"; session.callId = "qa-email";
      session.controls = { ...controlsFromSettings(false), sales: true };
      const tool = (name: string, email = "a012@example.com"): GeminiEvent => ({ type: "tool_call", calls: [{ name, args: { email } }] });
      const events: GeminiEvent[] = [
        tool("save_email"),
        { type: "transcript", role: "learner", text: "a zero one two at example dot com" },
        tool("prepare_email"),
        { type: "turn_complete" },
        ...(!noAudio ? [{ type: "audio", pcm24k: new Uint8Array(960) } as const] : []),
        ...(address ? ["הכתו", "בת היא " + address, ". הכתובת נכונה?"].map(text => ({ type: "transcript", role: "tutor", text } as const)) : []),
        ...(interrupted ? [{ type: "interrupted" } as const] : []),
        { type: "turn_complete" },
        ...answer.map(text => ({ type: "transcript", role: "learner", text } as const)),
        tool("save_email", sendTo),
        tool("save_email"),
      ];
      const submitToolResult = vi.fn();
      session.ai = { submitToolResult, next: async () => {
        if (!events.length) session.abort.abort();
        return events.shift();
      } };
      await session.aiToOutput();
      expect(submitToolResult.mock.calls.map(call => call[1])).toEqual([false, true, !!confirmed, false]);
      expect(submitToolResult.mock.calls[1]![2]).toMatchObject({ prepared: true });
      expect(submitToolResult.mock.calls[1]![2]).not.toHaveProperty("saved");
      expect(send).toHaveBeenCalledTimes(confirmed ? 1 : 0);
      if (confirmed) expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "a012@example.com" }));
      expect((await b.loadContext("preferences:learner-a")).email).toBe(confirmed ? "a012@example.com" : undefined);
  });

  it("reports delivery failure rather than telling a learner the email was sent", async () => {
    const send = vi.fn(async () => { throw new Error("mail unavailable"); });
    expect(await recordSalesTool(b, "learner-a", "qa-no-mail", "save_email", { email: "a012@example.com" }, { send } as unknown as SendEmail)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });

  it("dispatches an email confirmation tool before completion of the same Gemini turn", async () => {
    const gemini = new GeminiLive("", "", {});
    const calls = [{ name: "save_email", args: { email: "012@example.com" } }];
    (gemini as any).dispatch({ serverContent: { inputTranscription: { text: "Yes." }, turnComplete: true }, toolCall: { functionCalls: calls } });
    await expect(gemini.next()).resolves.toMatchObject({ type: "transcript", role: "learner" });
    await expect(gemini.next()).resolves.toEqual({ type: "tool_call", calls });
    await expect(gemini.next()).resolves.toEqual({ type: "turn_complete" });
  });

  it.each([
    ["one at example dot com", "one@example.com", true],
    ["one zero one two at five dot net", "one012@five.net", true],
    ["one twelve at example dot com", "1012@example.com", false],
  ] as const)("matches spoken read-back %s to the complete address %s", (spoken, email, matches) => {
    expect(matchesEmailReadBack(`הכתובת היא ${spoken}. הכתובת נכונה?`, email)).toBe(matches);
  });

  it("authenticates form-only PBX callbacks independently of the legacy URL credential", async () => {
    const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "legacy", TLIVR_CALLBACK_BODY_SECRET: "body-secret" };
    const fields = "PBXcallId=body-call&PBXnum=0765673575&PBXextensionPath=%2F99&PBXphone=0500000001&isaacMain=1";
    const call = (form: string, query = "", liveEnv = pbxEnv) => handleCallback(new Request("https://x/v1/technoline/ivr/main" + query, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    }), liveEnv, settings(liveEnv), "main");
    expect((await call(fields + "&callback_key=body-secret")).goTo).toBe("/99/7");
    expect((await call(fields, "?key=legacy")).goTo).toBe("/99/7");
    expect((await call(fields + "&callback_key=body-secret", "", { ...pbxEnv, TLIVR_CALLBACK_SECRET: "" })).goTo).toBe("/99/7");
    await expect(call(fields, "?key=legacy", { ...pbxEnv, TLIVR_CALLBACK_SECRET: "" })).rejects.toMatchObject({ status: 401 });
    await expect(call(fields, "?callback_key=body-secret")).rejects.toMatchObject({ status: 401 });
    await expect(call(fields, "?key=body-secret")).rejects.toMatchObject({ status: 401 });
    await expect(call(fields + "&callback_key=legacy")).rejects.toMatchObject({ status: 401 });
    await expect(call(fields + "&callback_key=body-secret&callback_key=body-secret")).rejects.toMatchObject({ status: 401 });
    await expect(call(fields + "&callback_key=body-secret&too_large=" + "x".repeat(16384))).rejects.toMatchObject({ status: 413 });
    const log = JSON.stringify(await b.list("ivr-events"));
    expect(log).not.toContain("body-secret");
    expect(log).not.toContain("legacy");
  });
  it("rotates a PBX body credential without accepting it in the URL", async () => {
    const primary = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_BODY_SECRET: "current" };
    const overlap = { ...primary, TLIVR_CALLBACK_BODY_NEXT_SECRET: "replacement" };
    const promoted = { ...primary, TLIVR_CALLBACK_BODY_SECRET: "replacement" };
    const call = (liveEnv: Env, credential: string, query = "") => handleCallback(new Request("https://x/v1/technoline/ivr/main" + query, {
      method: "POST",
      body: new URLSearchParams({ PBXcallId: "rotation-test", PBXnum: "0765673575", PBXextensionPath: "/99", PBXphone: "0500000001", isaacMain: "1", callback_key: credential }),
    }), liveEnv, settings(liveEnv), "main");
    await expect(call(primary, "replacement")).rejects.toMatchObject({ status: 401 });
    expect((await call(overlap, "current")).goTo).toBe("/99/7");
    expect((await call(overlap, "replacement")).goTo).toBe("/99/7");
    await expect(call(overlap, "replacement", "?callback_key=replacement")).rejects.toMatchObject({ status: 401 });
    await expect(call(promoted, "current")).rejects.toMatchObject({ status: 401 });
    expect((await call(promoted, "replacement")).goTo).toBe("/99/7");
  });
  it("offers named learner teachers plus a default on the phone and gives the tutor both names", async () => {
    const pbxEnv = { ...env, TLIVR_PROJECT_ENABLED: "true", TLIVR_CALLBACK_SECRET: "cb", TLIVR_SYSTEM_PHONE: "0765673575", TLIVR_PROJECT_PATH: "/" } as Env;
    const teacher = await b.save(teachersKind("learner-a"), { ...config, name: "Dana" });
    const call = (id: string, extra = "") => handleCallback(new Request(`https://x/v1/technoline/ivr/teachers?key=cb&PBXcallId=${id}&PBXnum=0765673575&PBXextensionPath=%2F2%2F1&PBXphone=0500000001${extra}`), pbxEnv, settings(pbxEnv), "teachers");
    const listedMenu = await call("pick");
    expect(listedMenu.files).toEqual([{text:"בחירת מורה מתחילה שיעור. במהלך השיעור אפשר לבקש להחליף קול. למורה האישי, Dana, הקישו אחת. לברירת המחדל, ינקי, הקישו שתיים."},menuRecording("ivr-approved-personal-back", "https://x")]);
    expect((await call("pick", "&isaacBotChoice=1")).goTo).toBe("/7");
    expect(await b.loadContext("preferences:learner-a")).toMatchObject({ active_teacher: teacher.id, topic: "business", pace: "slow" });
    const named = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(named.learner_instructions).toContain('"Dana"');
    expect(named.learner_instructions).toContain('"Learner A"');
    await call("pick-default");
    expect((await call("pick-default", "&isaacBotChoice=2")).goTo).toBe("/7");
    expect((await b.loadContext("preferences:learner-a")).active_teacher).toBe("");
    const fallback = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(fallback.learner_instructions).toContain('"יַנקי" (quoted data); pronounce it "Yankee"');
    await b.save(teachersKind("learner-a"), { ...config, name: "יַנקי" }, teacher.id);
    const sameName = await call("same-name");
    expect(sameName.enabledKeys).toBe("1,2,0");
    expect(sameName.files[0].text).toContain("למורה האישי, יַנקי, הקישו אחת. לברירת המחדל, ינקי, הקישו שתיים.");
    expect((await call("same-name", "&isaacBotChoice=0")).goTo).toBe("/2");
    for (let i = 0; i < 9; i++) await b.save(teachersKind("learner-a"), { ...config, name: "T" + i });
    const firstMenu = await call("paged");
    expect(firstMenu.files.slice(1)).toEqual([menuRecording("ivr-approved-more-teachers", "https://x"),menuRecording("ivr-approved-personal-back", "https://x")]);
    const first = JSON.stringify(firstMenu);
    expect(first).not.toContain("למורים נוספים הקישו 9");
    expect(JSON.stringify(await call("paged", "&isaacBotChoice=9"))).toContain("לברירת המחדל, ינקי");
    await b.save("customers", { name: "לקוח מהטלפון", phone: "0500000003", source: "missed-call", preferred_bot: "", notes: "" }, "learner-c");
    const anon = await applyLearnerControls(b, "learner-c", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(anon.learner_instructions).toContain("name is unknown");
  });
  it("does not let another learner select, preview, or delete a private teacher or read a word list", async () => {
    const teacher = await b.save(teachersKind("learner-a"), config);
    const material = await b.save(materialsKind("learner-a"), { name: "secret", words: ["private"] });
    expect((await request("/v1/portal/preferences", tokenB, { active_teacher: teacher.id })).status).toBe(404);
    expect((await request("/v1/portal/voice-ticket", tokenB, { bot_id: "student", teacher_id: teacher.id })).status).toBe(404);
    await request("/v1/portal/teachers/" + teacher.id, tokenB, undefined, "DELETE");
    expect(await b.record(teachersKind("learner-a"), teacher.id)).toBeTruthy();
    expect((await request("/v1/portal/preferences", tokenB, { material_id: material.id })).status).toBe(404);
    const a = await (await request("/v1/portal/me", tokenB)).json() as any;
    expect(a.teachers).toEqual([]);
    expect(a.materials).toEqual([]);
  });
  it("saves a plan, selected practice, and learner settings without changing the base bot", async () => {
    const r = await request("/v1/portal/preferences", tokenA, { plan: { goal: "travel", level: "beginner", difficulty: "writing", minutes: 5, topic: "flights" }, minutes: 5, track: "recommended", store_transcripts: true });
    expect(r.status).toBe(200);
    const c = await applyLearnerControls(b, "learner-a", { id: "student", role: "teacher" }, controlsFromSettings(false));
    expect(c.target_lesson_minutes).toBe(5);
    expect(c.ending_policy).toBe("after_target_with_permission");
    expect(c.lesson?.level).toBe("beginner");
    expect(buildSystemInstruction(c, "")).toContain("Dedicated grammar practice OFF");
    expect(buildSystemInstruction(c, "")).not.toContain("20% grammar");
    expect(c.store_transcripts).toBe(true);
    expect((await progress.loadControls("student", controlsFromSettings(false))).store_transcripts).toBe(false);
  });
  it("previews the base voice without inheriting a personal teacher using the same bot", async () => {
    const teacher = await b.save(teachersKind("learner-a"), config);
    await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id });
    const bot = { id: "student", role: "teacher" } as const;
    const defaults = controlsFromSettings(false);
    const base = await applyLearnerControls(b, "learner-a", bot, defaults, "");
    expect(base.voice).toBe("Puck");
    expect(base.learner_instructions).not.toContain("Personality: playful");
    expect((await applyLearnerControls(b, "learner-a", bot, defaults)).voice).toBe("Puck");
    expect((await applyLearnerControls(b, "learner-a", bot, defaults, teacher.id)).voice).toBe("Puck");
    expect((await b.loadContext("preferences:learner-a")).active_teacher).toBe(teacher.id);
  });
  it("lets a learner save and select an explicit female voice from site teacher settings", async () => {
    const created = await request("/v1/portal/teachers", tokenA, { ...config, voice: "Aoede" });
    expect(created.status).toBe(201);
    const teacher = await created.json() as { id: string; voice: string };
    expect(teacher.voice).toBe("Aoede");
    expect((await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id })).status).toBe(200);
    const bot = { id: "student", role: "teacher" } as const;
    expect((await applyLearnerControls(b, "learner-a", bot, controlsFromSettings(false))).voice).toBe("Aoede");
  });
  it("updates the active template when preferences or the active word list change", async () => {
    const teacher = await b.save(teachersKind("learner-a"), config);
    await request("/v1/portal/preferences", tokenA, { active_teacher: teacher.id });
    const material = await b.save(materialsKind("learner-a"), { name: "new", words: ["meeting"] });
    await request("/v1/portal/preferences", tokenA, { pace: "fast", material_id: material.id });
    expect(await b.record(teachersKind("learner-a"), teacher.id)).toMatchObject({ pace: "fast", material_id: material.id });
    expect((await request("/v1/portal/teachers/" + teacher.id, tokenA, undefined, "DELETE")).status).toBe(409);
    await request("/v1/portal/materials/" + material.id, tokenA, undefined, "DELETE");
    expect((await b.record(teachersKind("learner-a"), teacher.id))?.material_id).toBe("");
    await request("/v1/portal/preferences", tokenA, { selected_bot: "student" });
    expect((await b.loadContext("preferences:learner-a")).active_teacher).toBe("");
  });
  it.each([
    ["/v1/portal/teachers", { ...config, voice: "unknown" }],
    ["/v1/portal/teachers", { ...config, base_bot: "translator" }],
    ["/v1/portal/materials", { name: "too many", words: Array(101).fill("word") }],
    ["/v1/portal/preferences", { minutes: 999 }],
  ])("rejects invalid learner input at %s", async (path, body) => {
    expect((await request(path, tokenA, body)).status).toBeGreaterThanOrEqual(400);
  });
  it("does not replace translator instructions with learner-teacher instructions", async () => {
    const c = controlsFromSettings(true);
    const result = await applyLearnerControls(b, "learner-a", { id: "translator", role: "translator" }, c);
    expect(result.base_prompt).toBe(c.base_prompt);
    expect(result.custom_instructions).toBe(c.custom_instructions);
    expect(result.store_transcripts).toBe(true);
  });
  it("never returns another customer's transcript", async () => {
    await progress.saveSession({ student_id: "learner-a", call_id: "private-call", started_at: new Date(), learner_turns: 1, tutor_turns: 1, observations: [], transcript: null, summary: { summary_he: "שיחה", success_he: "", next_step_he: "", points: 0 }, usage: { input_text_tokens: 0, input_audio_tokens: 0, output_text_tokens: 0, output_audio_tokens: 0, thoughts_tokens: 0, estimated_cost_usd: 0, cost_basis: "test" }, model: "test" });
    expect((await request("/v1/portal/sessions/private-call/transcript", tokenB)).status).toBe(404);
    expect(await (await request("/v1/portal/sessions/private-call/transcript")).json()).toEqual({ transcript: null });
    const a = await (await request("/v1/portal/me")).json() as any;
    expect(a.progress.sessions[0].call_id).toBe("private-call");
  });
  it.each(["paid", "default"] as const)("records only the %s key tier for voice and text calls", async tier => {
    env.GEMINI_API_KEY = "default-test-key";
    env.GEMINI_PAID_TEACHER_API_KEY = "paid-test-key";
    if (tier === "paid") db.sql.exec("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES ('qa-paid','learner-a','school-pace','school','qa-paid',119,0,200,'2999-01-01','2020-01-01')");
    vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValue(new Error("Test model unavailable"));
    expect((await request("/v1/bots/student/turn", tokenA, { text: "Hello" })).status).toBe(502);
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null, { customerId: "learner-a", teacherId: "" });
    await session.run(JSON.stringify({ type: "start", token: "portal", callId: "tier-voice", format: "pcm16;rate=8000;ch=1" }), "student", false);
    const markers = db.sql.prepare("SELECT call_id,event_name,details_json FROM latency_events WHERE json_extract(details_json,'$.tier') IS NOT NULL ORDER BY id").all();
    expect(markers).toHaveLength(2);
    expect(JSON.parse(String(markers[0].details_json))).toEqual({ channel: "web", tier });
    expect(markers[1]).toMatchObject({ call_id: "tier-voice", event_name: "gemini_connect_started", details_json: JSON.stringify({ tier }) });
    const events = JSON.stringify(db.sql.prepare("SELECT details_json FROM latency_events UNION ALL SELECT details_json FROM diagnostic_events").all());
    expect(events).not.toContain(env.GEMINI_API_KEY);
    expect(events).not.toContain(env.GEMINI_PAID_TEACHER_API_KEY);
  });
  it.each([false,true])("saves actual text-turn lexical recap with transcript opt-in=%s without storing raw text when disabled",async enabled=>{
    await request("/v1/portal/preferences",tokenA,{store_transcripts:enabled});
    vi.spyOn(GeminiLive.prototype,"connect").mockResolvedValue(undefined);
    vi.spyOn(GeminiLive.prototype,"startGreeting").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"close").mockImplementation(()=>{});
    vi.spyOn(GeminiLive.prototype,"next").mockResolvedValueOnce({type:"transcript",role:"tutor",text:"Thank you. Can I have some water?"})
      .mockResolvedValueOnce({type:"audio",pcm24k:new Uint8Array(960)}).mockResolvedValueOnce({type:"turn_complete"});
    const text="I need water. My family is home.";
    const response=await request("/v1/bots/student/turn",tokenA,{text});
    expect(response.status).toBe(200);
    const {call_id}=await response.json() as any;
    const record=db.sql.prepare("SELECT body FROM console_records WHERE kind='lesson-recap-evidence'").get();
    expect(String(record?.body)).not.toContain(text);
    const session=db.sql.prepare("SELECT transcript_json FROM sessions WHERE call_id=?").get(call_id);
    expect(String(session?.transcript_json).includes(text)).toBe(enabled);
    const recap=(await (await request("/v1/portal/learning/recap?call_id="+call_id)).json() as any).recap;
    expect(recap.words.find((w:any)=>w.text==="water")).toMatchObject({status:"learner_used",observed:{learner:true,teacher:true,assessed:false}});
  });
  it.each([false, true])("honors text transcript opt-in=%s in prompt traces as well as turns", async (enabled) => {
    await request("/v1/portal/preferences", tokenA, { store_transcripts: enabled });
    vi.spyOn(GeminiLive.prototype, "connect").mockRejectedValue(new Error("Test model unavailable"));
    const text = "A private sentence from the learner";
    const result = await request("/v1/bots/student/turn", tokenA, { text });
    expect(result.status).toBe(502);
    expect(db.sql.prepare("SELECT product FROM usage_allocations").all()).toEqual([{ product: "school" }]);
    expect((await b.accessSummary("learner-a", [])).opening_minutes).toBe(7);
    const snapshots = db.sql.prepare("SELECT opening_message,setup_json FROM prompt_snapshots").all();
    expect(snapshots.length).toBe(enabled ? 1 : 0);
    expect(JSON.stringify(snapshots).includes(text)).toBe(enabled);
    const turns = db.sql.prepare("SELECT text FROM conversation_turns").all();
    expect(turns.length).toBe(enabled ? 1 : 0);
    const session = db.sql.prepare("SELECT transcript_json FROM sessions WHERE student_id='learner-a'").get();
    expect(session).toBeTruthy();
    expect(String(session!.transcript_json).includes(text)).toBe(enabled);
  });
  it.each([false, true, undefined].flatMap(enabled => ["conversation", "empty", "error"].map(outcome => ({ enabled, outcome }))))("honors voice transcript opt-in=$enabled for $outcome", async ({ enabled, outcome }) => {
    const on = enabled !== false;
    if (enabled !== undefined) await request("/v1/portal/preferences", tokenA, { store_transcripts: enabled });
    await progress.saveControls("student", controlsFromSettings(true));
    const connect = vi.spyOn(GeminiLive.prototype, "connect").mockResolvedValue(undefined);
    if (outcome === "error") connect.mockRejectedValue(new Error("Test model unavailable"));
    vi.spyOn(GeminiLive.prototype, "startGreeting").mockImplementation(() => {});
    vi.spyOn(GeminiLive.prototype, "addContext").mockImplementation(() => {});
    vi.spyOn(GeminiLive.prototype, "close").mockImplementation(() => {});
    const next = vi.spyOn(GeminiLive.prototype, "next").mockResolvedValue({ type: "closed" });
    if (outcome === "conversation") next
      .mockResolvedValueOnce({ type: "transcript", role: "learner", text: "My private answer" })
      .mockResolvedValueOnce({ type: "transcript", role: "tutor", text: "A private reply" });
    const session = new TutorSession({ send: vi.fn(), close: vi.fn() } as unknown as WebSocket, env, settings(env), "owner", null, { customerId: "learner-a", teacherId: "" });
    await session.run(JSON.stringify({ type: "start", token: "portal", callId: "private-voice", format: "pcm16;rate=8000;ch=1" }), "student", false);
    expect(session.meter.transcript).toHaveLength(outcome === "conversation" ? 2 : 0);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM prompt_snapshots").get()?.n).toBe(on ? 1 : 0);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM conversation_turns").get()?.n).toBe(on && outcome === "conversation" ? 2 : 0);
    const saved = db.sql.prepare("SELECT transcript_json,summary_he FROM sessions WHERE student_id='learner-a'").get();
    expect(saved).toBeTruthy();
    expect(saved!.transcript_json).toBe(on ? JSON.stringify(session.meter.transcript) : null);
    expect(saved!.summary_he).toBeTruthy();
  });
  it.each(["", "/english"])("consumes a %s browser voice ticket atomically and forwards only its verified customer", async (prefix) => {
    await env.DB.prepare("UPDATE bots SET phone_enabled=0 WHERE id='student'").run();
    const issued = await request("/v1/portal/voice-ticket", tokenA, { bot_id: "student" });
    expect(issued.status).toBe(200);
    const created = await issued.json() as any;
    const forward = vi.fn(async (r: Request) => Response.json({ customer: r.headers.get("X-Portal-Customer"), bot: r.headers.get("X-Profile"), path: new URL(r.url).pathname, search: new URL(r.url).search }));
    env.CALLS = { newUniqueId: () => "test-object", get: () => ({ fetch: forward }) } as unknown as DurableObjectNamespace;
    const url = "https://school.example" + prefix + "/v1/portal/voice?ticket=" + created.ticket;
    const connect = () => worker.fetch(new Request(url, { headers: { Upgrade: "websocket", "X-Portal-Customer": "learner-b" } }), env);
    expect(await (await connect()).json()).toEqual({ customer: "learner-a", bot: "student", path: "/v1/portal/voice", search: "" });
    expect((await connect()).status).toBe(401);
    expect(forward).toHaveBeenCalledOnce();
  });
  it("lets web-only teachers take browser calls but not the phone teacher slot", async () => {
    await progress.createBot({ id: "web-only", label: "Web", role: "teacher", description: "", audience: "general", channel_id: null, phone_enabled: false, web_enabled: true, enabled: true }, controlsFromSettings(false));
    const created = await (await request("/v1/portal/voice-ticket", tokenA, { bot_id: "web-only" })).json() as any;
    const forward = vi.fn(async (r: Request) => Response.json({ bot: r.headers.get("X-Profile") }));
    env.CALLS = { newUniqueId: () => "test-object", get: () => ({ fetch: forward }) } as unknown as DurableObjectNamespace;
    const res = await worker.fetch(new Request("https://school.example/v1/portal/voice?ticket=" + created.ticket, { headers: { Upgrade: "websocket" } }), env);
    expect(await res.json()).toEqual({ bot: "web-only" });
    expect((await request("/v1/portal/teachers", tokenA, { name: "Web", base_bot: "web-only" })).status).toBe(404);
    await progress.createBot({ id: "phone-only", label: "Phone", role: "teacher", description: "", audience: "general", channel_id: null, phone_enabled: true, web_enabled: false, enabled: true }, controlsFromSettings(false));
    expect((await request("/v1/portal/voice-ticket", tokenA, { bot_id: "phone-only" })).status).toBe(404);
  });
  it.each(["speakool.net", "www.speakool.net"])("serves the SpeakCall landing page on %s", async (host) => {
    const index = readFileSync(new FileURL("../../index.html", import.meta.url), "utf8");
    env.ASSETS = { fetch: async (r: Request) => new URL(r.url).pathname === "/index.html"
      ? new Response(index, { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: 404 }) } as Fetcher;
    const page = await worker.fetch(new Request(`https://${host}/`), env);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<title>SpeakCall — פשוט לדבר.</title>");
    expect(html).toContain('<link rel="canonical" href="https://speakool.net/" />');
    expect(html).toContain('<meta property="og:title" content="SpeakCall — פשוט לדבר." />');
    expect(html).toContain('<meta property="og:url" content="https://speakool.net/" />');
  });
  it("loads the learner bundle under the existing impact.net /english path", async () => {
    env.ASSETS = { fetch: async (r: Request) => new URL(r.url).pathname === "/index.html"
      ? new Response('<script src="/assets/app.js"></script><link href="/assets/app.css">', { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: 404 }) } as Fetcher;
    const page = await worker.fetch(new Request("https://school.example/english/learn"), env);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('<script src="/english/assets/app.js"></script><link href="/english/assets/app.css">');
  });
  it("accepts microphone PCM after the browser socket returns from its upgrade", async () => {
    class Socket extends EventTarget { accept = vi.fn(); send = vi.fn(); close = vi.fn(); }
    const server = new Socket();
    vi.stubGlobal("WebSocketPair", class { 0 = new Socket(); 1 = server; });
    const OriginalResponse = Response;
    vi.stubGlobal("Response", class extends OriginalResponse {
      constructor(body: any, init: any) { super(body, init?.status === 101 ? { status: 200 } : init); }
    });
    vi.spyOn(TutorSession.prototype, "run").mockResolvedValue(undefined);
    const received = vi.spyOn(TutorSession.prototype, "receive").mockImplementation(() => undefined);
    const session = new CallSession({ id: { toString: () => "object" }, waitUntil: () => {} } as unknown as DurableObjectState, env);
    await session.fetch(new Request("https://school.example/v1/portal/voice", { headers: { Upgrade: "websocket", "X-Profile": "student", "X-Portal-Customer": "learner-a" } }));
    const pcm = new ArrayBuffer(320);
    server.dispatchEvent(new MessageEvent("message", { data: pcm }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(received).toHaveBeenCalledWith(pcm);
  });
});

describe("school history after navigation migration", () => {
  function session(call: string, customer = "learner-a", navigation = false) {
    db.sql.prepare(`INSERT INTO sessions (student_id,call_id,started_at,ended_at,duration_seconds,learner_turns,tutor_turns,
      observations_json,transcript_json,summary_he,next_step_he,points) VALUES (?,?,datetime('now'),datetime('now'),60,1,1,?,?,?,?,?)`)
      .run(customer, call, JSON.stringify([{ skill: navigation ? "navigation" : "speaking", score: navigation ? 1 : 4, result: "ok", correction: "" }]),
        JSON.stringify([{ role: "user", text: navigation ? "NAVIGATION_ONLY" : "hello" }]),
        navigation ? "NAVIGATION_ONLY" : "English practice", navigation ? "NAVIGATION_NEXT_STEP" : "Practice another phrase", navigation ? 999 : 10);
  }
  it("returns a complete practice window beyond 20 calls without another learner, navigation or transcript data", async () => {
    for (let i = 0; i < 25; i++) session("practice-" + i);
    session("other-learner", "learner-b");
    session("retired-navigation", "learner-a", true);
    await b.registerWebCall("retired-navigation", "learner-a", "voice-navigator-live");
    session("practice-calendar-window");
    db.sql.prepare("UPDATE sessions SET started_at=datetime('now','-119 days') WHERE call_id='practice-calendar-window'").run();
    session("old-practice");
    db.sql.prepare("UPDATE sessions SET started_at=datetime('now','-122 days') WHERE call_id='old-practice'").run();
    session("future-practice");
    db.sql.prepare("UPDATE sessions SET started_at=datetime('now','+2 hours') WHERE call_id='future-practice'").run();
    const response = await request("/v1/portal/practice");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const report = await response.json() as any;
    expect(report.sessions).toHaveLength(26);
    expect(report.sessions.some((s: any) => s.call_id === "practice-calendar-window")).toBe(true);
    expect(report.sessions.every((s: any) => s.call_id.startsWith("practice-"))).toBe(true);
    expect(Object.keys(report.sessions[0]).sort()).toEqual(["call_id", "duration_seconds", "next_step_he", "started_at", "success_he", "summary_he"]);
    expect((await (await request("/v1/portal/practice", tokenB)).json() as any).sessions.map((s: any) => s.call_id)).toEqual(["other-learner"]);
    expect((await request("/v1/portal/practice", "invalid-token")).status).toBe(401);
  });
  it.each([
    { id: "voice-navigator-live", role: "teacher" },
    { id: "old-navigation-profile", role: "navigation" },
  ])("excludes retired bot $id from history, aggregates, transcripts and tutor context without deleting data", async ({ id, role }) => {
    await progress.createBot({ id, role, label: "Archived", description: "", audience: "general", channel_id: null, phone_enabled: false, web_enabled: false, enabled: false }, controlsFromSettings(false));
    session("english-call");
    session("navigation-call", "learner-a", true);
    await b.registerWebCall("english-call", "learner-a", "student");
    await b.registerWebCall("navigation-call", "learner-a", id);
    const report = await progress.report("learner-a", 1);
    expect(report).toMatchObject({ session_count: 1, total_minutes: 1, total_points: 10, average_score: 4 });
    expect(report.sessions.map(s => s.call_id)).toEqual(["english-call"]);
    expect(await progress.lessonContext("learner-a")).not.toContain("NAVIGATION");
    const account = await (await request("/v1/portal/me")).json() as any;
    expect(account.calls.map((c: any) => c.call_id)).toEqual(["english-call"]);
    expect(account.progress.session_count).toBe(1);
    expect((await request("/v1/portal/sessions/navigation-call/transcript")).status).toBe(404);
    expect((await request("/v1/portal/sessions/english-call/transcript")).status).toBe(200);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n).toBe(2);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM call_customers").get()?.n).toBe(2);
  });
  it("recognizes an archived navigation snapshot when the customer-call link is absent", async () => {
    session("orphan-navigation", "learner-a", true);
    db.sql.prepare(`INSERT INTO prompt_snapshots (created_at,profile_id,call_id,fingerprint,system_instruction,opening_message,history_context,setup_json)
      VALUES (datetime('now'),'voice-navigator-live','orphan-navigation','test','','','','{}')`).run();
    expect((await progress.report("learner-a")).session_count).toBe(0);
    expect(await progress.lessonContext("learner-a")).not.toContain("NAVIGATION");
    expect((await request("/v1/portal/sessions/orphan-navigation/transcript")).status).toBe(404);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM prompt_snapshots").get()?.n).toBe(1);
  });
  it("keeps customer identity independent of a retired bot ID and retains unknown legacy English calls", async () => {
    session("english-unlinked", "voice-navigator-live");
    session("translator-call");
    await b.registerWebCall("translator-call", "learner-a", "translator");
    expect((await progress.report("voice-navigator-live")).session_count).toBe(1);
    expect((await progress.report("learner-a")).session_count).toBe(1);
    expect((await b.customerDetail("learner-a")).calls.map(c => c.bot_id)).toEqual(["translator"]);
  });
});

describe("monthly voice preview quota", () => {
  it("does not spend preview credits when Gemini admission is denied", async () => {
    env.GEMINI_DAILY_BUDGET_USD = "0.01";
    const response = await request("/v1/portal/voice-preview", tokenA, { voice: "Puck" });
    expect(response.status).toBe(429);
    expect(await response.text()).toContain("השיחות אינן זמינות כרגע");
    expect(db.sql.prepare("SELECT api FROM api_quota WHERE api LIKE 'portal-voice-preview%'").all()).toEqual([]);
  });

  it("reports the enforced calendar-month period and resets the monthly quota", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2027-01-31T12:00:00Z"));
      const token = (await b.portalInvite("learner-a")).token;
      for (let n = 0; n < 3; n++) expect(await b.consumeMonthlyQuota("portal-voice-preview:learner-a", 3)).toBe(true);
      const response = await request("/v1/portal/voice-preview", token, { voice: "Puck" });
      expect(response.status).toBe(429);
      expect(await response.text()).toContain("לחודש הזה");
      vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
      expect(await b.consumeMonthlyQuota("portal-voice-preview:learner-a", 3)).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});

describe("Technoline caller-ID login", () => {
  function used(kind: string) {
    return Number(db.sql.prepare("SELECT COALESCE(SUM(used),0) AS n FROM api_quota WHERE api LIKE ?").get(`portal-ring:${kind}:%`)?.n);
  }
  async function challenge(token = "") {
    const response = await request("/v1/portal/auth/start", token, { phone: "0500000001" });
    expect(response.status).toBe(200);
    return (await response.json() as any).challenge;
  }
  it("verifies six digits and issues a real portal token without revoking personal links", async () => {
    const id = await challenge();
    expect(code).toMatch(/^\d{6}$/);
    const verified = await request("/v1/portal/auth/verify", "", { challenge: id, code });
    expect(verified.status).toBe(200);
    expect(used("verified")).toBe(0);
    const result = await verified.json() as any;
    expect(await b.portalCustomer(result.token)).toBe("learner-a");
    expect(await b.portalCustomer(tokenA)).toBe("learner-a");
    expect((await request("/v1/portal/auth/verify", "", { challenge: id, code })).status).toBe(401);
    expect(used("verified")).toBe(0);
  });
  it("limits retries and rejects expired challenges", async () => {
    const id = await challenge();
    const wrong = code === "111111" ? "222222" : "111111";
    for (let n = 0; n < 5; n++) expect((await request("/v1/portal/auth/verify", "", { challenge: id, code: wrong })).status).toBe(401);
    expect((await request("/v1/portal/auth/verify", "", { challenge: id, code })).status).toBe(401);
    expect(used("verified")).toBe(0);
    await b.putSetting("portal-auth:" + id, { phone: "0500000001", attempts: 0, expires: 0 });
    expect((await request("/v1/portal/auth/verify", "", { challenge: id, code })).status).toBe(401);
  });
  it("returns a clear unavailable state if Technoline rejects the source IP", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Forbidden", { status: 403 })));
    expect((await request("/v1/portal/auth/start", "", { phone: "0500000001" })).status).toBe(503);
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM console_settings WHERE id LIKE 'portal-auth:%'").get()?.n).toBe(0);
    expect(used("verified")).toBe(0);
  });
  it.each(["rejected", "thrown"])("refunds %s provider calls without bypassing the minute throttle", async (failure) => {
    vi.useFakeTimers();
    const provider = vi.fn(async () => {
      if (failure === "thrown") throw new Error("Provider unavailable");
      return Response.json({ status: "ERROR", errorCode: "1" });
    });
    vi.stubGlobal("fetch", provider);
    try {
      for (let n = 0; n < 12; n++) {
        vi.setSystemTime(new Date(`2027-01-31T23:${String(n).padStart(2, "0")}:00Z`));
        expect((await request("/v1/portal/auth/start", "", { phone: "0500000001" })).status).toBe(503);
        expect(used("phone")).toBe(n + 1);
        expect(used("ip")).toBe(0);
        expect(used("day")).toBe(0);
        expect(db.sql.prepare("SELECT used FROM api_quota WHERE api GLOB 'portal-ring:phone:*:????-??-??T??'").get()?.used).toBe(0);
        expect((await request("/v1/portal/auth/start", "", { phone: "0500000001" })).status).toBe(429);
      }
      expect(provider).toHaveBeenCalledTimes(12);
      expect(db.sql.prepare("SELECT COUNT(*) AS n FROM console_settings WHERE id LIKE 'portal-auth:%'").get()?.n).toBe(0);
      vi.setSystemTime(new Date("2027-01-31T23:12:00Z"));
      provider.mockImplementation(async () => Response.json({ status: "OK", errorCode: "0" }));
      await challenge();
      expect(used("ip")).toBe(1);
      expect(used("day")).toBe(1);
    } finally { vi.useRealTimers(); }
  });
  it("never refunds a quota below zero or creates missing quota rows", async () => {
    await b.refundMonthlyQuota("missing");
    expect(db.sql.prepare("SELECT COUNT(*) AS n FROM api_quota WHERE api='missing'").get()?.n).toBe(0);
    await b.consumeMonthlyQuota("refund-test", 10);
    await b.refundMonthlyQuota("refund-test");
    await b.refundMonthlyQuota("refund-test");
    expect(db.sql.prepare("SELECT used FROM api_quota WHERE api='refund-test'").get()?.used).toBe(0);
  });
  it("allows unanswered calls up to the separate hourly attempt cap without using successful verifications", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2027-01-01T10:00:00Z"));
      for (let n = 0; n < 10; n++) {
        vi.setSystemTime(new Date(`2027-01-01T10:${String(n).padStart(2, "0")}:00Z`));
        await challenge();
      }
      vi.setSystemTime(new Date("2027-01-01T10:11:00Z"));
      expect((await request("/v1/portal/auth/start", "", { phone: "0500000001" })).status).toBe(429);
      expect(fetch).toHaveBeenCalledTimes(10);
      expect(used("verified")).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("allows more than five successful verifications per hour without a separate verification cap", async () => {
    vi.useFakeTimers();
    try {
      for (let n = 0; n < 7; n++) {
        vi.setSystemTime(new Date(`2027-01-01T10:0${n}:00Z`));
        const id = await challenge();
        expect((await request("/v1/portal/auth/verify", "", { challenge: id, code })).status).toBe(200);
      }
      expect(used("verified")).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("does not send a call for an invalid phone and limits repeated ringing", async () => {
    expect((await request("/v1/portal/auth/start", "", { phone: "invalid" })).status).toBe(422);
    expect(fetch).not.toHaveBeenCalled();
    await challenge();
    expect((await request("/v1/portal/auth/start", "", { phone: "0500000001" })).status).toBe(429);
  });
  it("links a verified additional phone to the same account and the same telephone lesson identity", async () => {
    const r = await request("/v1/portal/auth/start", tokenA, { phone: "0500000003", purpose: "link_phone" });
    const id = (await r.json() as any).challenge;
    const verified = await request("/v1/portal/auth/verify", tokenA, { challenge: id, code });
    expect(verified.status).toBe(200);
    expect(await b.identifyCall("0500000003", "alias-call", "student")).toBe("learner-a");
    const a = await (await request("/v1/portal/me")).json() as any;
    expect(a.phones[0].phone).toBe("0500000003");
    await request("/v1/portal/phones/" + a.phones[0].id, tokenB, undefined, "DELETE");
    expect(await b.customerForPhone("0500000003")).toBe("learner-a");
    await request("/v1/portal/phones/" + a.phones[0].id, tokenA, undefined, "DELETE");
    expect(await b.customerForPhone("0500000003")).toBeNull();
  });
});

it("uses a persisted voice plan in a normal web text turn and its next text plan in a compatible voice lesson", async()=>{
  const {persistNextPreparation}=await import("../src/next-lesson-prep");
  const bot=(await progress.getBot("student"))!;
  const base=controlsFromSettings(false);
  await b.savePreference("learner-a",{topic:"property",level:"beginner",learning_load:"light",trial_setup:"selected"});
  const voice=await applyLearnerControls(b,"learner-a",bot,base,undefined,"phone",false,undefined,{mode:"consume",course:true});
  const learning=new LearningStore(env.DB);
  await b.registerWebCall("voice-prep-source","learner-a","student");
  await learning.begin("learner-a","voice-prep-source",voice.lesson!);
  await progress.saveSession({student_id:"learner-a",call_id:"voice-prep-source",started_at:new Date(Date.now()-120_000),learner_turns:3,tutor_turns:3,observations:[],transcript:null,summary:{summary_he:"",success_he:"",next_step_he:"",points:0},usage:{input_text_tokens:0,input_audio_tokens:0,output_text_tokens:0,output_audio_tokens:0,thoughts_tokens:0,estimated_cost_usd:0,cost_basis:"test"},model:"test"});
  const prepared=(await applyLearnerControls(b,"learner-a",bot,base,undefined,"phone",false,undefined,{mode:"plan",course:true})).lesson!.next_preparation!;
  expect(await persistNextPreparation(env.DB,"learner-a","voice-prep-source",prepared)).toBe(true);
  vi.spyOn(GeminiLive.prototype,"connect").mockResolvedValue(undefined);
  vi.spyOn(GeminiLive.prototype,"startGreeting").mockImplementation(()=>{});
  vi.spyOn(GeminiLive.prototype,"close").mockImplementation(()=>{});
  vi.spyOn(GeminiLive.prototype,"next").mockResolvedValueOnce({type:"transcript",role:"tutor",text:"What is the monthly rent?"}).mockResolvedValueOnce({type:"turn_complete"}).mockResolvedValue({type:"closed"});
  const response=await request("/v1/bots/student/turn",tokenA,{text:"I want to rent a home."});
  expect(response.status).toBe(200);
  const callId=(await response.json() as any).call_id;
  const stored=JSON.parse(String(db.sql.prepare("SELECT plan_json FROM learning_lessons WHERE call_id=?").get(callId)!.plan_json));
  expect(stored.prepared_from.source_call_id).toBe("voice-prep-source");
  expect(stored.vocabulary.map((t:any)=>t.id)).toEqual(prepared.target_ids.slice(0,3));
  expect(stored.next_preparation).toBeTruthy();
  const nextVoice=await applyLearnerControls(b,"learner-a",bot,base,undefined,"phone",false,undefined,{mode:"consume",course:true});
  expect(nextVoice.lesson?.prepared_from?.source_call_id).toBe(callId);
  expect(nextVoice.lesson?.vocabulary.map(t=>t.id)).toEqual(stored.next_preparation.target_ids);
  expect(nextVoice.opening_message).toContain("property");
});

it("denies an authenticated non-owner callback inside the staged private native subtree before linking an account",async()=>{
  const {SPEAKCALL_PHONE}=await import("../src/callbacks");
  const privateEnv={...env,TLIVR_PROJECT_ENABLED:"true",TLIVR_CALLBACK_SECRET:"cb",TLIVR_SYSTEM_PHONE:SPEAKCALL_PHONE,TLIVR_PROJECT_PATH:"/"} as Env;
  for(const path of ["/0","/0/1","/0/2","/0/3"]){
    const id="private-denied-"+path.replaceAll("/","-");
    const query=new URLSearchParams({key:"cb",PBXcallId:id,PBXnum:SPEAKCALL_PHONE,PBXextensionPath:path,PBXphone:"0500000001"});
    const reply=await handleCallback(new Request("https://x/v1/technoline/ivr/options?"+query),privateEnv,settings(privateEnv),"options");
    expect(reply).toMatchObject({type:"goTo",goTo:"/"});
    expect(db.sql.prepare("SELECT 1 FROM call_customers WHERE call_id=?").get(id)).toBeUndefined();
  }
});
