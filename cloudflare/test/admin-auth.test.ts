import { providerFixedPreviewScripts } from "../src/provider-fixed-preview-scripts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL as FileURL } from "node:url";
import worker from "../src/index";
import type { Env } from "../src/env";
import { controlsFromSettings } from "../src/controls";
import { ProgressStore } from "../src/progress";
import { withRuntimeSettings } from "../src/runtime-settings";
import type { ProviderBalanceReport } from "../../src/components/dashboard/providerBalanceData";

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
      first: async () => this.sql.prepare(query).get(...args) || null,
      all: async () => ({ results: this.sql.prepare(query).all(...args), success: true }),
      run: async () => ({ success: true, meta: { changes: Number(this.sql.prepare(query).run(...args).changes) } }),
    };
    return statement;
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN");
    try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sql.exec("COMMIT"); return results; }
    catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }
}

let db: SqlD1, env: Env;
const secret = "local-owner-password";
const base = "https://school.example";
function request(path: string, method = "GET", body?: unknown, cookie?: string, bearer?: string, origin = base) {
  return worker.fetch(new Request(base + path, {
    method, headers: { "Content-Type": "application/json", Origin: origin, "CF-Connecting-IP": "192.0.2.10", ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: "Bearer " + bearer } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
}
async function login(username = "owner", password = secret) {
  const response = await request("/v1/admin/auth/login", "POST", { username, password });
  expect(response.status).toBe(200);
  return response.headers.get("Set-Cookie")!.split(";")[0];
}
beforeEach(() => { db = new SqlD1(); env = { DB: db as unknown as D1Database, ADMIN_BEARER_SECRET: secret } as Env; });
afterEach(() => db.sql.close());

describe("ops API", () => {
  const token = "local-ops-token";
  const root = "/v1/ops";
  const ops = (path: string, method = "GET", body?: unknown) => request(root + path, method, body, undefined, token);

  it("fails closed and does not grant either credential access to the other API", async () => {
    expect((await ops("/bots")).status).toBe(401);
    env.OPS_API_TOKEN = token;
    expect((await request(root + "/bots")).status).toBe(401);
    expect((await request(root + "/bots", "GET", undefined, await login(), secret)).status).toBe(401);
    expect((await request("/v1/admin/bots", "GET", undefined, undefined, token)).status).toBe(401);
    expect((await ops("/bots", "POST", {})).status).toBe(404);
    expect((await ops("/bots")).status).toBe(200);
  });

  it("patches versioned controls without resetting other settings, and restores an earlier version as a new one", async () => {
    env.OPS_API_TOKEN = token;
    await new ProgressStore(env.DB).createBot({
      id: "teacher", label: "Teacher", role: "teacher", description: "", audience: "general",
      channel_id: null, enabled: true, phone_enabled: true, web_enabled: true,
    }, { ...controlsFromSettings(true), opening_message: "Preserve this greeting." });
    expect(await (await ops("/bots")).json()).toMatchObject({ bots: [{ id: "teacher" }] });
    const path = "/bots/teacher";
    const initial = await (await ops(path)).json<any>();
    const patch = await ops(path, "PATCH", { custom_instructions: "Use short sentences.", target_lesson_minutes: 10 });
    expect(patch.status).toBe(200);
    const updated = await patch.json<any>();
    expect(updated.controls).toEqual({ ...initial.controls, custom_instructions: "Use short sentences.", target_lesson_minutes: 10 });
    expect(updated.profile.active_version).toBe(initial.profile.active_version + 1);
    expect((await ops(path, "PATCH", { unknown: true })).status).toBe(422);
    expect((await ops(path, "PATCH", { context_target_tokens: 100000 })).status).toBe(422);
    const history = await (await ops(path + "/versions")).json<any>();
    expect(history.versions[0]).toMatchObject({ version: updated.profile.active_version, controls: updated.controls });
    const restored = await (await ops(path + "/restore/" + initial.profile.active_version, "POST")).json<any>();
    expect(restored.controls).toEqual(initial.controls);
    expect(restored.profile.active_version).toBe(updated.profile.active_version + 1);
  });

  it("records a top-up without inventing a starting balance and resets totals after a set", async () => {
    env.OPS_API_TOKEN = token;
    const path = "/provider-balances";
    const add = (provider: string, kind: string, amount_usd: number) => ops(path, "POST", { provider, kind, amount_usd });
    expect((await add("Inworld", "topup", 30)).status).toBe(201);
    expect(await (await ops(path)).json()).toMatchObject({ balances: [{ provider: "inworld", balance_usd: null, topups_usd: 30 }] });
    const crm = await request("/v1/admin/crm/provider-balances", "GET", undefined, undefined, secret);
    expect((await crm.json() as ProviderBalanceReport).items.find(row => row.id === "inworld")).toMatchObject({
      balance: null, daysLeft: null, manualBalance: { balance: null, topups: 30 },
    });
    expect((await add("inworld", "topup", 0)).status).toBe(422);
    expect((await add("inworld", "set", 1.001)).status).toBe(422);
    expect((await add("inworld", "set", 3.2)).status).toBe(201);
    expect((await add("inworld", "topup", 30)).status).toBe(201);
    expect((await add("gemini", "set", 0)).status).toBe(201);
    expect(await (await ops(path)).json()).toMatchObject({ balances: [
      { provider: "gemini", balance_usd: 0, topups_usd: 0 },
      { provider: "inworld", balance_usd: 33.2, topups_usd: 30 },
    ] });
  });

  it("validates settings, preserves the original environment with no overrides, and restores the original value on delete", async () => {
    env.OPS_API_TOKEN = token;
    env.SALES_OFFER_MODE = "allowlist";
    env.SALES_OFFER_ALLOWLIST = " 0501234567 ";
    expect(await withRuntimeSettings(env)).toBe(env);
    const path = "/settings/SALES_OFFER_MODE";
    expect((await ops(path, "PUT", { value: true })).status).toBe(422);
    expect((await ops("/settings/GEMINI_API_KEY", "PUT", { value: "fake" })).status).toBe(404);
    expect(await (await ops(path, "PUT", { value: "off" })).json()).toEqual({ key: "SALES_OFFER_MODE", source: "override", value: "off" });
    expect(await withRuntimeSettings(env)).toMatchObject({ SALES_OFFER_MODE: "off", SALES_OFFER_ALLOWLIST: " 0501234567 " });
    expect(env.SALES_OFFER_MODE).toBe("allowlist");
    expect(await (await ops(path, "DELETE")).json()).toEqual({ key: "SALES_OFFER_MODE", source: "env", value: "allowlist" });
    expect(await withRuntimeSettings(env)).toBe(env);
    expect(await (await ops("/settings")).json()).toMatchObject({ settings: expect.arrayContaining([
      { key: "SCHOOL_TEACHER_SPEED", source: "default", value: 1.3 },
      { key: "SALES_OFFER_ALLOWLIST", source: "env", value: ["0501234567"] },
    ]) });
  });
});

describe("dashboard authentication", () => {
  it("rejects anonymous admin and progress reads and preserves bearer access", async () => {
    for (const path of ["/v1/admin/business/customers", "/v1/admin/users", "/v1/admin/auth/me", "/v1/progress/student", "/english/v1/admin/profiles"]) {
      expect((await request(path)).status).toBe(401);
    }
    expect((await request("/v1/admin/business/customers", "GET", undefined, undefined, secret)).status).toBe(200);
    expect((await request("/v1/admin/users", "GET", undefined, undefined, secret)).status).toBe(200);
  });
  it("shows scoped provider usage and OpenRouter key limits only to owners, without leaking credentials", async () => {
    const path = "/v1/admin/crm/provider-balances";
    const owner = await login();
    expect((await request("/v1/admin/users", "POST", { username: "alice", password: "staff-password" }, owner)).status).toBe(201);
    const staff = await login("alice", "staff-password");
    expect((await request(path)).status).toBe(401);
    expect((await request(path, "GET", undefined, staff)).status).toBe(403);

    const now = Date.parse("2026-11-26T12:00:00Z");
    const recent = "2026-11-19T00:00:00.000+00:00";
    const session = db.sql.prepare(`INSERT INTO sessions (student_id,call_id,started_at,ended_at,duration_seconds,
      learner_turns,tutor_turns,observations_json,cost_basis,estimated_cost_usd) VALUES ('student',?,?,?,60,1,1,'[]',?,?)`);
    for (const [id, time, basis, cost] of [
      ["paid", recent, "gemini_usage_metadata", 0.2],
      ["default", recent, "gemini_usage_metadata", 0.3],
      ["web-paid", recent, "gemini_usage_metadata", 0.125],
      ["old", "2026-11-18T23:59:59.000Z", "gemini_usage_metadata", 99],
      ["today", "2026-11-26T00:00:00.000+00:00", "gemini_usage_metadata", 99],
      ["cascade", recent, "cascade_llm_reported_audio_estimated", 0.4],
      ["tts-fallback", recent, "cascade_llm_reported_audio_estimated", 0.4],
      ["stt-fallback", recent, "cascade_llm_reported_audio_estimated", 0.4],
    ] as const) session.run(id, time, time, basis, cost);
    const event = db.sql.prepare(`INSERT INTO latency_events (created_at,profile_id,call_id,event_name,since_call_start_ms,since_previous_ms,details_json)
      VALUES (?,'teacher',?,?,0,0,?)`);
    for (const tier of ["default", "paid"]) event.run(recent, tier, "gemini_connect_started", JSON.stringify({ tier }));
    event.run(recent, "web-paid", "session_started", '{"channel":"web","tier":"paid"}');
    event.run(recent, "default", "session_started", '{"channel":"phone"}');
    for (const [id, stt, tts] of [["cascade", 0.01, 0.02], ["tts-fallback", 0.04, 0.5], ["stt-fallback", 0.6, 0.03]] as const) {
      event.run(recent, id, "school_voice_selected", '{"speech":"Google Standard"}');
      event.run(recent, id, "cascade_usage", JSON.stringify({ stt_estimated_usd: stt, tts_estimated_usd: tts }));
    }
    event.run(recent, "tts-fallback", "cascade_speech_recovery", '{"provider":"soniox","reason":"tts_fallback_selected"}');
    event.run(recent, "stt-fallback", "cascade_speech_recovery", '{"provider":"soniox","reason":"soniox_switched_to_whisper"}');
    const receipt = db.sql.prepare(`INSERT INTO sales_receipts (id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at,payment_reversed_at)
      VALUES (?,'student','package','school',?,40,0,1,?,?,?)`);
    const order = db.sql.prepare(`INSERT INTO payment_orders (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,
      transaction_id,receipt_id,created_at,updated_at) VALUES (?,?,'student','package','{}',4000,0,'paid',?,?,?,?)`);
    for (const id of ["verified", "manual", "reversed"]) {
      receipt.run(id, id, recent, recent, id === "reversed" ? recent : null);
      if (id !== "manual") order.run(id, id, id, id, recent, recent);
    }

    env.PBX_PILOT_OPENROUTER_KEY = "mock-worker-key";
    env.TLIVR_SYSTEM_API_KEY = "mock-technoline-key";
    env.SCHOOL_VOICE_SETTINGS = { fetch: async () => Response.json({ openrouterKey: "mock-school-key", inworldKey: "mock-inworld-key" }) } as unknown as Fetcher;
    const external = vi.fn(async (input: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      if (input === "https://openrouter.ai/api/v1/key") {
        const key = new Headers(init.headers).get("Authorization");
        return Response.json({ data: key === "Bearer mock-school-key"
          ? { limit: 0.5, limit_remaining: 0.1, usage: 0.4, usage_weekly: 0.35, limit_reset: null, include_byok_in_limit: false }
          : { limit: null, limit_remaining: null, usage: 0.2, usage_weekly: 0 } });
      }
      if (input.startsWith("https://api.inworld.ai/")) return new Response("provider unavailable", { status: 503 });
      expect(input).toBe("https://api.tlivr.com/campaignApi.php");
      expect(JSON.parse(String(init.body))).toMatchObject({
        action: "campaignsHistory", fromDate: "2026-11-19", toDate: "2026-11-25",
      });
      return Response.json([{ billing: "1,234.5" }, { billing: "0" }]);
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    vi.stubGlobal("fetch", external);
    try {
      const read = () => request(path, "GET", undefined, undefined, secret);
      const response = await read();
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const report = await response.json<ProviderBalanceReport>();
      expect(report).toMatchObject({ windowStart: "2026-11-19T00:00:00.000Z", windowEnd: "2026-11-26T00:00:00.000Z" });
      expect(JSON.stringify(report)).not.toMatch(/mock-.*-key|provider unavailable/);
      expect(report.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "openrouter", account: "school-voice", status: "key-limit", balance: 0.1, keyLimit: 0.5, keyUsage: 0.4, daysLeft: expect.closeTo(1) }),
        expect.objectContaining({ id: "openrouter", account: "worker", status: "no-key-limit", balance: null, daysLeft: null }),
        expect.objectContaining({ id: "openrouter", account: "yiddish", status: "unavailable", balance: null, daysLeft: null }),
        expect.objectContaining({ id: "gemini-paid", usage: { kind: "estimated-usd", amount: 0.325 }, daysLeft: null }),
        expect.objectContaining({ id: "gemini", usage: { kind: "estimated-usd", amount: 0.3 }, daysLeft: null }),
        expect.objectContaining({ id: "google-tts", usage: { kind: "estimated-usd", amount: 0.05 } }),
        expect.objectContaining({ id: "soniox", status: "permission-required", usage: { kind: "estimated-usd", amount: 0.05 } }),
        expect.objectContaining({ id: "technoline", usage: { kind: "campaign-units", amount: 1234.5 } }),
        expect.objectContaining({ id: "nedarim", usage: { kind: "collections-ils", amount: 40 } }),
      ]));
      expect(report.items.some(row => row.id === "gemini-unclassified")).toBe(false);
      expect(await (await read()).json()).toEqual(report);
      expect(external).toHaveBeenCalledTimes(4);
      clock.mockReturnValue(now + 301_000);
      await read();
      expect(external).toHaveBeenCalledTimes(8);
    } finally {
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
  });
  it("bootstraps the owner with the existing secret, hashes session tokens and logs out", async () => {
    const response = await request("/v1/admin/auth/login", "POST", { username: "OWNER", password: secret });
    expect(response.status).toBe(200);
    const header = response.headers.get("Set-Cookie")!;
    expect(header).toMatch(/HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=43200/);
    const cookie = header.split(";")[0];
    expect(await (await request("/v1/admin/auth/me", "GET", undefined, cookie)).json()).toEqual({ username: "owner", role: "owner" });
    expect((await request("/v1/admin/business/customers", "GET", undefined, cookie)).status).toBe(200);
    const session = db.sql.prepare("SELECT * FROM admin_sessions").get()!;
    expect(cookie).not.toContain(String(session.token_hash));
    expect(Date.parse(String(session.expires_at)) - Date.parse(String(session.created_at))).toBeCloseTo(43200000, -2);
    expect((await request("/v1/admin/auth/logout", "POST", undefined, cookie)).headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect((await request("/v1/admin/auth/me", "GET", undefined, cookie)).status).toBe(401);
  });
  it("rejects wrong and empty passwords and throttles after ten failures", async () => {
    for (let i = 0; i < 10; i++) expect((await request("/v1/admin/auth/login", "POST", { username: "owner", password: i ? "wrong" : "" })).status).toBe(401);
    expect((await request("/v1/admin/auth/login", "POST", { username: "owner", password: secret })).status).toBe(429);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM admin_audit_log WHERE status=401").get()?.n).toBe(10);
    expect(JSON.stringify(db.sql.prepare("SELECT * FROM admin_audit_log").all())).not.toContain(secret);
  });
  it("creates salted staff passwords, enforces roles and invalidates disabled sessions", async () => {
    const owner = await login();
    for (const username of ["alice", "bob"]) {
      expect((await request("/v1/admin/users", "POST", { username, password: "staff-password", role: "staff" }, owner)).status).toBe(201);
    }
    const users = db.sql.prepare("SELECT * FROM admin_users WHERE role='staff'").all();
    expect(users[0].password_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(users[0].password_hash).not.toBe(users[1].password_hash);
    const staff = await login("alice", "staff-password");
    for (const path of ["/v1/admin/users", "/v1/admin/audit"]) expect((await request(path, "GET", undefined, staff)).status).toBe(403);
    expect((await request("/v1/admin/users", "POST", { username: "mallory", password: "password-long" }, staff)).status).toBe(403);
    expect((await request("/v1/admin/users/" + users[0].id, "PUT", { disabled: true }, owner)).status).toBe(200);
    expect((await request("/v1/admin/auth/me", "GET", undefined, staff)).status).toBe(401);
    expect(db.sql.prepare("SELECT COUNT(*) n FROM admin_sessions WHERE user_id=?").get(users[0].id)?.n).toBe(0);
    expect((await request("/v1/admin/auth/login", "POST", { username: "alice", password: "staff-password" })).status).toBe(401);
  });
  it("rejects cross-origin and missing-origin cookie mutations, but not bearer mutations", async () => {
    const owner = await login();
    const body = { username: "alice", password: "staff-password" };
    for (const origin of ["https://foreign.example", ""]) expect((await request("/v1/admin/users", "POST", body, owner, undefined, origin)).status).toBe(403);
    expect((await request("/v1/admin/users", "POST", body, undefined, secret, "")).status).toBe(201);
    expect((await request("/v1/admin/auth/logout", "POST", undefined, owner, undefined, "https://foreign.example")).status).toBe(403);
  });
  it("audits mutation status and actor without passwords; validates users and handles empty audit", async () => {
    expect(await (await request("/v1/admin/audit", "GET", undefined, undefined, secret)).json()).toEqual({ items: [] });
    expect((await request("/v1/admin/users", "POST", { username: "alice", password: "short" }, undefined, secret)).status).toBe(422);
    expect((await request("/v1/admin/users", "POST", { username: "alice", password: "staff-password" }, undefined, secret)).status).toBe(201);
    const rows = (await (await request("/v1/admin/audit?limit=1&offset=0", "GET", undefined, undefined, secret)).json() as any).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "bearer", method: "POST", path: "/v1/admin/users", status: 201 });
    expect(JSON.stringify(rows)).not.toContain("staff-password");
  });
  it("rejects expired sessions and password resets revoke sessions", async () => {
    const owner = await login();
    await request("/v1/admin/users", "POST", { username: "alice", password: "staff-password" }, owner);
    const staff = await login("alice", "staff-password");
    const user = db.sql.prepare("SELECT id FROM admin_users WHERE username='alice'").get()!;
    expect((await request("/v1/admin/users/" + user.id, "PUT", { password: "replacement-password" }, owner)).status).toBe(200);
    expect((await request("/v1/admin/auth/me", "GET", undefined, staff)).status).toBe(401);
    await login("alice", "replacement-password");
    db.sql.exec("UPDATE admin_sessions SET expires_at='2000-01-01T00:00:00.000Z'");
    expect((await request("/v1/admin/auth/me", "GET", undefined, owner)).status).toBe(401);
  });
});

describe("Google telephone menu draft recordings", () => {
  const root = "/v1/admin/ivr-menu-previews";
  it("requires owner authorization and exposes only the fixed catalog", async () => {
    expect((await request(root)).status).toBe(401);
    const response = await request(root, "GET", undefined, undefined, secret);
    const { scripts } = await response.json<any>();
    expect(scripts).toHaveLength(57 + Object.keys(providerFixedPreviewScripts).length);
    for (const [slug, text] of Object.entries(providerFixedPreviewScripts)) {
      expect(scripts.find((script:{slug:string}) => script.slug===slug)?.text).toBe(text);
    }
    expect(scripts.map((script:{slug:string}) => script.slug)).toEqual(expect.arrayContaining([
      "approved-root", "approved-service", "approved-owner", "approved-voicemail", "approved-personal", "approved-packages",
    ]));
    expect(scripts.find((script:{slug:string}) => script.slug === "approved-root").text).toContain("לשיעור אנגלית הקישו אחת");
    expect(scripts[0].text_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await request(root + "/arbitrary", "POST", {}, undefined, secret)).status).toBe(404);
    expect((await request(root + "/main", "GET", undefined, undefined, secret)).status).toBe(405);
  });

  it("identifies the exact alternate Google voice in the cached response after a Gemini provider failure", async () => {
    const { BasicTranslator } = await import("../src/basic");
    const speech = vi.spyOn(BasicTranslator.prototype, "speak").mockResolvedValue(new Uint8Array(4800).fill(12));
    const gemini = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", gemini);
    env.GEMINI_API_KEY = "test-google-key";
    env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON = "test-account";
    env.GEMINI_BUDGET = {getByName:() => ({fetch:()=>Response.json({})})} as unknown as DurableObjectNamespace;
    try {
      for (let i=0;i<2;i++) {
        const result = await request(root + "/main", "POST", undefined, undefined, secret);
        expect(result.status).toBe(200);
        expect(result.headers.get("X-Voice-Model")).toBe("Google Cloud Chirp 3 HD");
        expect(result.headers.get("X-Voice-Name")).toBe("he-IL-Chirp3-HD-Charon");
      }
      expect(speech).toHaveBeenCalledTimes(1);
      expect(gemini).toHaveBeenCalledTimes(2);
    } finally { speech.mockRestore(); vi.unstubAllGlobals(); }
  });

  it("recovers from text-only Gemini responses and validates a RIFF container before resampling", async () => {
    const { wav } = await import("../src/audio");
    const sample = Buffer.from(wav(new Uint8Array(9600).fill(17),24000)).toString("base64");
    const provider = vi.fn().mockResolvedValueOnce(Response.json({candidates:[{content:{parts:[{text:"no audio"}]}}]}))
      .mockResolvedValueOnce(Response.json({candidates:[{content:{parts:[{inline_data:{mime_type:"audio/wav",data:sample}}]}}]}));
    vi.stubGlobal("fetch", provider);
    env.GEMINI_API_KEY = "test-google-key";
    env.GEMINI_BUDGET = {getByName:() => ({fetch:()=>Response.json({})})} as unknown as DurableObjectNamespace;
    try {
      const res = await request(root + "/main", "POST", undefined, undefined, secret);
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Voice-Model")).toBe("gemini-2.5-flash-preview-tts");
      expect(provider).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("renders only an explicitly queued matching script, stores one private WAV, and reuses it", async () => {
    const { processMenuPreviewQueue, menuPreviewScripts } = await import("../src/ivr-menu-preview");
    const { sha256Hex } = await import("../src/env");
    const hash = await sha256Hex(menuPreviewScripts.main);
    const enqueue = (slug: string, hash: string) => db.sql.prepare("INSERT INTO console_records VALUES ('ivr-menu-preview-jobs',?,?,datetime('now'),datetime('now'))")
      .run(slug, JSON.stringify({state:"pending", text_sha256:hash}));
    enqueue("main", hash);
    enqueue("options", hash);
    const data = Buffer.alloc(9600, 17).toString("base64");
    const speech = vi.fn(async () => Response.json({ candidates:[{ content:{ parts:[{ inlineData:{ mimeType:"audio/L16;codec=pcm;rate=24000", data } }] } }] }));
    vi.stubGlobal("fetch", speech);
    env.GEMINI_API_KEY = "test-google-key";
    env.GEMINI_BUDGET = {getByName:() => ({fetch:()=>Response.json({})})} as unknown as DurableObjectNamespace;
    try {
      await processMenuPreviewQueue(env);
      await processMenuPreviewQueue(env);
      const record = (id:string) => JSON.parse(db.sql.prepare("SELECT body FROM console_records WHERE kind='ivr-menu-preview-jobs' AND id=?").get(id)?.body as string);
      expect(record("main")).toMatchObject({state:"ready",audio_sha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
      expect(record("options")).toMatchObject({state:"failed",failure:"script_mismatch"});
      const res = await request(root + "/main", "POST", {}, undefined, secret);
      expect(res.headers.get("X-Audio-SHA256")).toBe(record("main").audio_sha256);
      expect(Buffer.from(await res.arrayBuffer()).subarray(0,4).toString()).toBe("RIFF");
      expect(speech).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
});
