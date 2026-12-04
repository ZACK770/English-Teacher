import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { b64encode, wav } from "../src/audio";
import type { Env } from "../src/env";
import pilot, { CallSession } from "../src/pbx-pilot-entry";
import { TutorSession } from "../src/session";

const origin = "https://speakcall.app";
const base = origin + "/dashboard/pilot-888";
const cookie = "admin_session=" + "a".repeat(64);

function environment(role = "owner") {
  const query = { bind: vi.fn(() => query), first: vi.fn(async () => ({ role })) };
  const adminDb = { prepare: vi.fn(() => query) } as unknown as D1Database;
  return { ADMIN_DB: adminDb, PBX_CASCADE_PILOT: "1" } as Env & { ADMIN_DB: D1Database };
}

afterEach(() => vi.unstubAllGlobals());

describe("pilot voice lab", () => {
  it("renders the unified interface without a pilot key input and rejects unauthenticated history", async () => {
    const env = environment();
    const redirect = await pilot.fetch(new Request(base), env);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("Location")).toBe(origin+"/dashboard/crm?view=voice-lab");
    const page = await pilot.fetch(new Request(base+"?embedded=1"), env);
    expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    const html = await page.text();
    expect(html).toContain('<select id="model"');
    expect(html).toContain('id="minSoundMs" type="range"');
    expect(() => new Function(html.match(/<script>([\s\S]*?)<\/script>/)![1])).not.toThrow();
    expect(html).toContain('<select id="voice"');
    expect(html).toContain('Google Standard');
    expect(html).toContain('Google Standard / WaveNet / Chirp 3 HD');
    expect(html).toContain('<option value="ydd">');
    expect(html).toContain('<option value="inworld-tts-2">');
    expect(html).toContain('id="english-settings-panel"');
    expect(html).toContain('id="tier-save-paid"');
    expect(html).toContain('id="tier-test-interest"');
    expect(html).toContain('קולות גיבוי · לפי סדר הניסיון');
    expect(html).toContain("save('pilot-fallbacks')");
    expect(html).toContain("save('fallbacks')");
    expect(html).toContain('id="english-preview-panel"');
    expect(html).toContain('id="english-calls-panel"');
    expect(html).toContain('id="trial-toggle"');
    expect(html).toContain('id="channel-preview-panel"');
    expect(html).not.toContain('id="token"');
    expect(html).not.toContain('id="school-gemini"');
    expect((await pilot.fetch(new Request(base + "/calls"), env)).status).toBe(401);
  });

  it("offers Gemini 3 Flash in the English wizard and accepts its model preview", async () => {
    const model = "google/gemini-3-flash-preview";
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: model, supported_parameters: ["tools"] }] });
      expect(JSON.parse(String(init?.body)).model).toBe(model);
      return Response.json({ choices: [{ message: { content: "Coffee or water?" } }], usage: { cost: 0.0001 } });
    });
    vi.stubGlobal("fetch", fetch);
    const env = { ...environment(), PBX_PILOT_OPENROUTER_KEY: "test-provider" };
    const catalog = await pilot.fetch(new Request(base + "/catalog", { headers: { Cookie: cookie } }), env);
    expect((await catalog.json() as any).models).toContainEqual({ id: model, name: "Gemini 3 Flash (Preview)" });
    const session = new CallSession({} as DurableObjectState, { ...env, PBX_PILOT_ADMIN_TOKEN: "test-admin" });
    const preview = await session.fetch(new Request(base + "/preview", {
      method: "POST", headers: { Authorization: "Bearer test-admin" }, body: JSON.stringify({ mode: "model", model, text: "Hello" }),
    }));
    expect(preview.status).toBe(200);
    expect((await preview.json() as any).text).toBe("Coffee or water?");
  });

  it("lists only native Lite and runs owner model preview without Router or caller key", async () => {
    const provider=vi.fn(async(request:Request)=>{
      expect(await request.json()).toMatchObject({model:"gemini-2.5-flash-lite"});
      return new Response('data: {"choices":[{"delta":{"content":"Coffee or water?"}}]}\n\ndata: [DONE]\n');
    });
    const network=vi.fn(async()=>{throw new Error("unexpected direct network")});
    vi.stubGlobal("fetch",network);
    const env={...environment(),SPEAKCALL_DIRECT_TEXT:"on",DIRECT_GEMINI_TEXT:{fetch:provider}} as unknown as Env;
    const catalog=await pilot.fetch(new Request(base+"/catalog",{headers:{Cookie:cookie}}),env);
    expect(await catalog.json()).toMatchObject({directText:true,models:[{id:"google/gemini-2.5-flash-lite"}]});
    const session=new CallSession({} as DurableObjectState,{...env,PBX_PILOT_ADMIN_TOKEN:"test-admin"});
    const preview=(model:string,key="")=>session.fetch(new Request(base+"/preview",{method:"POST",headers:{Authorization:"Bearer test-admin"},body:JSON.stringify({mode:"model",model,key,text:"Hello"})}));
    expect((await preview("google/gemini-3-flash-preview")).status).toBe(400);
    expect((await preview("google/gemini-2.5-flash-lite","foreign-key")).status).toBe(400);
    expect(await (await preview("google/gemini-2.5-flash-lite")).json()).toMatchObject({text:"Coffee or water?"});
    expect(provider).toHaveBeenCalledOnce();
    expect(network).not.toHaveBeenCalled();
  });

  it("retains the selectable curated models during a catalog outage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const response = await pilot.fetch(new Request(base + "/catalog", { headers: { Cookie: cookie } }), environment());
    expect((await response.json() as any).models.map((m: any) => m.id)).toEqual(expect.arrayContaining([
      "google/gemini-2.5-flash", "google/gemini-3-flash-preview", "openai/gpt-4.1-mini",
    ]));
  });

  it("lists and previews native Chirp in the lab but rejects school promotion and fallback", async () => {
    const values=new Map<string,unknown>();
    const storage={
      get:async(key:string)=>values.get(key),put:async(key:string,value:unknown)=>{values.set(key,value);},
      transaction:async<T>(fn:(tx:unknown)=>Promise<T>)=>fn(storage),
    };
    const env={...environment(),PBX_PILOT_ADMIN_TOKEN:"test-admin",PBX_PILOT_SONIOX_KEY:"test-stt",
      PBX_PILOT_OPENROUTER_KEY:"test-brain",PBX_PILOT_GOOGLE_TTS_KEY:"test-google"};
    const requests:any[]=[];
    vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
      if(url.endsWith("/models"))return new Response(null,{status:503});
      requests.push(JSON.parse(String(init.body)));
      return Response.json({audioContent:b64encode(wav(Uint8Array.of(1,0,2,0),24000))});
    }));
    const catalog=await pilot.fetch(new Request(base+"/catalog",{headers:{Cookie:cookie}}),env);
    expect((await catalog.json() as any).voices.google.map((v:any)=>v.id)).toEqual(expect.arrayContaining(["he-IL-Chirp3-HD-Charon","en-US-Chirp3-HD-Orus","chirp-mix-orus"]));
    const session=new CallSession({storage} as unknown as DurableObjectState,env);
    const headers={Authorization:"Bearer test-admin"};
    const voice="chirp-mix-orus",model="google/gemini-3-flash-preview",text="שלום Hello!";
    const preview=await session.fetch(new Request(base+"/preview",{method:"POST",headers,body:JSON.stringify({mode:"google",voice,text,speed:1.1})}));
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({mime:"audio/wav",characters:Array.from(text).length,estimatedCostUsd:Array.from(text).length*30/1_000_000});
    expect(requests.map(r=>r.voice.name)).toEqual(["he-IL-Chirp3-HD-Orus","en-US-Chirp3-HD-Orus"]);
    expect(requests.every(r=>!Object.hasOwn(r.audioConfig,"speakingRate"))).toBe(true);
    const mix={model,voice,speech:"google"};
    const settings=(body:object)=>session.fetch(new Request(origin+"/v1/admin/pilot/settings",{method:"PUT",headers,body:JSON.stringify(body)}));
    const saved=await settings(mix);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({active:{voice,speech:"google"}});
    expect((await settings({production:"cascade",expectedMix:mix})).status).toBe(409);
    expect((await settings({production:"fallbacks",fallbackVoices:[{provider:"google",voice}]})).status).toBe(400);
    expect((await settings({production:"pilot-fallbacks",fallbackVoices:[{provider:"google",voice}]})).status).toBe(400);
  });

  it("uses an owner session to read actual pilot history", async () => {
    const stored = [{ call_id: "pilot-test-1", ended: 1 }];
    const all = vi.fn(async () => ({ results: stored }));
    const env = { ...environment(), DB: { prepare: () => ({ all }) } as unknown as D1Database };
    const response = await pilot.fetch(new Request(base + "/calls", { headers: { Cookie: cookie } }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ calls: stored });
    expect(all).toHaveBeenCalledOnce();
  });

  it("ignores the retained Google key only when Google is not selected", async () => {
    const page = await pilot.fetch(new Request(base + "?embedded=1"), environment());
    const html = await page.text();
    const script = html.slice(html.indexOf("const $ ="), html.indexOf("function measurementText"));
    const active = { model: "qwen/test", voice: "Amos", speech: "inworld", capture: true,
      interruption: "adaptive", speed: 1, tuning: { energyThreshold: 1200, minSoundMs: 500, resumeSilenceMs: 420 } };
    const fields: Record<string, string> = { ...Object.fromEntries(Object.entries(active).map(([key, value]) => [key, String(value)])),
      ...Object.fromEntries(Object.entries(active.tuning).map(([key, value]) => [key, String(value)])),
      endpoint: "", temperature: "", languages: "", "phone-google-key": "retained-trial-key" };
    const document = { getElementById: (id: string) => ({ value: fields[id], checked: active.capture }) };
    const changed = new Function("document", "version", script + "return draftChanged();");
    expect(changed(document, { active })).toBe(false);
    fields.speed = "1.2";
    expect(changed(document, { active })).toBe(true);
    fields.speed = "1";
    fields.speech = "google";
    fields.voice = "he-IL-Standard-B";
    const google = { ...active, speech: fields.speech, voice: fields.voice };
    expect(changed(document, { active: google })).toBe(true);
    fields["phone-google-key"] = "";
    expect(changed(document, { active: google })).toBe(false);
  });

  it("routes extension 888 without an Inworld key and checks the selected speech provider in the call object", async () => {
    const env = { ...environment(), TEST_TEACHER_CHANNEL_ID: "pilot",
      PBX_PILOT_SONIOX_KEY: "stt", PBX_PILOT_OPENROUTER_KEY: "llm" };
    const fetch = vi.fn(async () => new Response("pilot object"));
    const request = new Request(origin + "/v1/technoline/pilot", { headers: { Upgrade: "websocket" } });
    const calls = { idFromName: vi.fn(), get: () => ({ fetch }) } as unknown as DurableObjectNamespace;
    expect(await (await pilot.fetch(request, { ...env, CALLS: calls })).text()).toBe("pilot object");
    const mixes = { active: { model: "qwen/test", speech: "google", voice: "he-IL-Standard-B" } };
    const storage = { get: async (key: string) => key === "pilot-settings" ? mixes : undefined };
    const waitUntil = vi.fn();
    const db = { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) } as unknown as D1Database;
    const callEnv: Env = { ...env, DB: db };
    const session = new CallSession({ storage, waitUntil } as unknown as DurableObjectState, callEnv);
    const ready = () => session.fetch(new Request(origin + "/v1/internal/pilot-ready")).then(response => response.json());
    expect(await ready()).toEqual({ ok: true, configured: false });
    expect((await session.fetch(request)).status).toBe(503);
    callEnv.PBX_PILOT_GOOGLE_TTS_KEY = "google";
    expect(await ready()).toEqual({ ok: true, configured: true });
    mixes.active.speech = "inworld";
    expect(await ready()).toEqual({ ok: true, configured: false });
  });

  it("requires a same-origin owner to open a browser trial and routes it to the pilot object", async () => {
    const fetch = vi.fn(async (_request: Request) => new Response("pilot object"));
    const env = {
      ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", TEST_TEACHER_CHANNEL_ID: "test-channel",
      PBX_PILOT_SONIOX_KEY: "stt", PBX_PILOT_OPENROUTER_KEY: "llm", PBX_PILOT_INWORLD_KEY: "tts",
      CALLS: { idFromName: vi.fn(), get: () => ({ fetch }) } as unknown as DurableObjectNamespace,
    };
    const trial = (originHeader: string, cookieHeader = "") => pilot.fetch(new Request(base + "/trial", {
      headers: { Origin: originHeader, Cookie: cookieHeader, Upgrade: "websocket" },
    }), env);
    expect((await trial("https://example.net", cookie)).status).toBe(403);
    expect((await trial(origin)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    expect(await (await trial(origin, cookie)).text()).toBe("pilot object");
    expect(fetch.mock.calls[0][0].url).toBe(origin + "/v1/internal/voice-trial");
  });

  it("defaults legacy settings to capture and exports the saved mix without provider keys", async () => {
    const env = {
      ...environment(),
      PBX_PILOT_ADMIN_TOKEN: "test-admin",
      PBX_PILOT_OPENROUTER_KEY: "test-provider",
      DB: { prepare: () => ({ bind: () => ({ first: async () => ({
        settings_json: JSON.stringify({ vad_silence_ms: 950, custom_instructions: "teacher-only instructions" }),
      }) }) }) } as unknown as D1Database,
    };
    const state = { storage: { get: async () => ({ active: { model: "qwen/test", voice: "Amos", speed: 1.2,
      temperature: 0, languages: ["he", "en"], base_prompt: "private instructions" } }) } } as unknown as DurableObjectState;
    const session = new CallSession(state, env);
    const result = await session.fetch(new Request(origin + "/v1/admin/pilot/settings?export=1", {
      headers: { Authorization: "Bearer test-admin" },
    }));
    const config = await result.json();
    expect(config).toMatchObject({
      schema_version: 2,
      target: { extension: "1", status: "handoff_only" },
      pipeline: { model: { id: "qwen/test" }, speech: { voice: "Amos" } },
      voice_mix: { speed: 1.2, temperature: 0, languages: ["he", "en"] },
      turn_handling: { endpoint_ms: 950 },
      lab_transcript_enabled: true,
    });
    expect(JSON.stringify(config)).not.toContain("test-provider");
    expect(JSON.stringify(config)).not.toContain("private instructions");
    expect(JSON.stringify(config)).not.toContain("teacher-only instructions");
  });

  it("starts browser trials with saved pilot fallbacks and the draft primary voice", async () => {
    class Socket extends EventTarget { accept = vi.fn(); close = vi.fn(); }
    const server = new Socket();
    vi.stubGlobal("WebSocketPair", class { 0 = new Socket(); 1 = server; });
    const OriginalResponse = Response;
    vi.stubGlobal("Response", class extends OriginalResponse {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        super(body, init?.status === 101 ? { status: 200 } : init);
      }
    });
    const run = vi.spyOn(TutorSession.prototype, "run").mockResolvedValue(undefined);
    const fallbackVoices = [{ provider: "google", voice: "he-IL-Standard-B" }, { provider: "soniox", voice: "Adrian" }];
    const storage = { get: async (key: string) => key === "pilot-settings"
      ? { active: { model: "qwen/saved", voice: "Amos", fallbackVoices } } : undefined };
    const jobs: Promise<unknown>[] = [];
    const session = new CallSession({ storage, id: { toString: () => "pilot" },
      waitUntil: (promise: Promise<unknown>) => { jobs.push(promise); } } as unknown as DurableObjectState, {
      ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", TEST_TEACHER_CHANNEL_ID: "test-channel",
      PBX_PILOT_SONIOX_KEY: "test-stt", PBX_PILOT_INWORLD_KEY: "test-tts", PBX_PILOT_OPENROUTER_KEY: "test-llm",
    });
    try {
      await session.fetch(new Request(origin + "/v1/internal/voice-trial", { headers: {
        Authorization: "Bearer test-admin", Upgrade: "websocket",
      } }));
      server.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
        model: "qwen/draft", voice: "Eitan", fallbackVoices: [],
      }) }));
      await Promise.all(jobs);
      expect(run).toHaveBeenCalledOnce();
      expect((run.mock.contexts[0] as TutorSession)["pilotMix"]).toMatchObject({ model: "qwen/draft", voice: "Eitan", fallbackVoices });
    } finally {
      run.mockRestore();
    }
  });

  it("promotes a saved pilot snapshot and rejects returning the production teacher to Gemini", async () => {
    const values = new Map<string, unknown>([["pilot-settings", { active: { model: "qwen/test", voice: "Amos" } }]]);
    const storage = {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => { values.set(key, value); },
      delete: async (key: string) => values.delete(key),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(storage),
    };
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin",
      PBX_PILOT_SONIOX_KEY: "test-soniox", PBX_PILOT_OPENROUTER_KEY: "test-openrouter", PBX_PILOT_INWORLD_KEY: "test-inworld" };
    const session = new CallSession({ storage } as unknown as DurableObjectState, env);
    const headers = { Authorization: "Bearer test-admin" };
    const choose = (production: string, expectedMix?: object) => session.fetch(new Request(origin + "/v1/admin/pilot/settings", {
      method: "PUT", headers, body: JSON.stringify({ production, expectedMix }),
    }));
    const readPrivate = () => session.fetch(new Request("https://internal.invalid/v1/internal/school-voice", { headers }));
    const promotion = await choose("cascade", { model: "qwen/test", voice: "Amos" });
    expect(await promotion.text()).not.toContain("test-openrouter");
    values.set("pilot-settings", { active: { model: "google/new-test", voice: "Eitan" } });
    expect(await (await readPrivate()).json()).toMatchObject({ model: "qwen/test", openrouterKey: "test-openrouter" });
    expect((await pilot.fetch(new Request(origin + "/v1/internal/school-voice", { headers }), env)).status).toBe(404);
    expect((await choose("gemini")).status).toBe(400);
    expect((await choose("rollback")).status).toBe(409);
    values.set("school-teacher-previous", { mix: null });
    expect((await choose("rollback")).status).toBe(409);
    expect(await (await readPrivate()).json()).toMatchObject({ model: "qwen/test", openrouterKey: "test-openrouter" });
  });

  it("saves independent tier lab snapshots but preserves live default until explicit activation",async()=>{
    const values=new Map<string,unknown>();
    const storage={get:async(key:string)=>values.get(key),put:async(key:string,value:unknown)=>{values.set(key,value);},
      transaction:async<T>(fn:(tx:unknown)=>Promise<T>)=>fn(storage)};
    const env={...environment(),PBX_PILOT_ADMIN_TOKEN:"test-admin",PBX_PILOT_SONIOX_KEY:"mock-stt",PBX_PILOT_OPENROUTER_KEY:"mock-llm",
      PBX_PILOT_INWORLD_KEY:"mock-tts",PBX_PILOT_GOOGLE_TTS_KEY:"mock-google"};
    const session=new CallSession({storage} as unknown as DurableObjectState,env),headers={Authorization:"Bearer test-admin"};
    const settings=(body?:object)=>session.fetch(new Request(origin+"/v1/admin/pilot/settings",{headers,method:body?"PUT":"GET",body:body?JSON.stringify(body):undefined}));
    const school=async(include=true)=>(await session.fetch(new Request(origin+"/v1/internal/school-voice"+(include?"?include_tiers=1":""),{headers}))).json<any>();
    const baseMix={model:"google/gemini-3-flash-preview",voice:"Amos"}, cheap={model:"google/gemini-3.1-flash-lite",voice:"Adrian",speech:"soniox",speed:1},
      premium={model:"google/gemini-3-flash-preview",voice:"chirp-mix-orus",speech:"google",speed:1};
    expect((await settings(baseMix)).status).toBe(200);
    expect((await settings({production:"cascade",expectedMix:baseMix})).status).toBe(200);
    expect(await school()).toMatchObject({voice:"Amos"});
    expect((await settings({production:"tier-enable",expectedTiers:{}})).status).toBe(409);
    expect((await settings(cheap)).status).toBe(200);
    let active=(await (await settings()).json<any>()).active;
    expect((await settings({production:"tier-save",tier:"interest",expectedMix:active})).status).toBe(200);
    expect((await settings(premium)).status).toBe(200);
    active=(await (await settings()).json<any>()).active;
    expect((await settings({production:"tier-save",tier:"paid",expectedMix:active})).status).toBe(200);
    const view=await (await settings()).json<any>();
    expect(view.productionTiers).toMatchObject({enabled:false,interest:{voice:"Adrian"},paid:{voice:"chirp-mix-orus"}});
    expect(JSON.stringify(view)).not.toMatch(/mock-(stt|llm|tts|google)/);
    expect(await school()).toMatchObject({voice:"Amos"});
    expect((await settings({production:"tier-enable",expectedTiers:{...view.productionTiers,paid:cheap}})).status).toBe(409);
    expect((await settings({production:"tier-enable",expectedTiers:view.productionTiers})).status).toBe(200);
    expect(await school()).toMatchObject({default:{voice:"Amos"},tiers:{interest:{voice:"Adrian"},paid:{voice:"chirp-mix-orus"}}});
    expect(await school(false)).toMatchObject({voice:"Amos"});
    expect((await settings({production:"tier-save",tier:"paid",expectedMix:active})).status).toBe(409);
    expect((await settings({production:"tier-disable"})).status).toBe(200);
    expect(await school()).toMatchObject({voice:"Amos"});
    expect((await (await settings()).json<any>()).productionTiers).toMatchObject({enabled:false,paid:{voice:"chirp-mix-orus"}});
  });

  it("keeps school and pilot fallback settings separate through promotion, saves and resets", async () => {
    const values = new Map<string, unknown>();
    const storage = {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => { values.set(key, value); },
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(storage),
    };
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", PBX_PILOT_SONIOX_KEY: "mock-stt",
      PBX_PILOT_OPENROUTER_KEY: "mock-llm", PBX_PILOT_INWORLD_KEY: "mock-tts" };
    const session = new CallSession({ storage } as unknown as DurableObjectState, env);
    const headers = { Authorization: "Bearer test-admin" };
    const settings = (body?: object) => session.fetch(new Request(origin + "/v1/admin/pilot/settings", {
      headers, method: body ? "PUT" : "GET", body: body ? JSON.stringify(body) : undefined,
    }));
    const school = async () => (await session.fetch(new Request(origin + "/v1/internal/school-voice", { headers }))).json();
    const mix = { model: "qwen/test", voice: "Amos" };
    const schoolVoices = [{ provider: "google", voice: "he-IL-Standard-B" }, { provider: "soniox", voice: "Adrian" }];
    const defaultVoices = [...schoolVoices].reverse();
    const pilotVoices = [{ provider: "google", voice: "en-US-Standard-J" }];
    expect((await settings(mix)).status).toBe(200);
    expect((await settings({ production: "cascade", expectedMix: mix })).status).toBe(200);
    expect(await school()).toMatchObject({ voice: "Amos", fallbackVoices: defaultVoices });
    const unset = await (await settings()).json<any>();
    expect(unset.productionFallbackVoices).toBeNull();
    expect(unset.active).not.toHaveProperty("fallbackVoices");
    expect((await settings({ production: "fallbacks", fallbackVoices: [schoolVoices[0], schoolVoices[0]] })).status).toBe(400);
    expect((await settings({ production: "fallbacks", fallbackVoices: [{ provider: "soniox", voice: "unknown" }] })).status).toBe(400);
    expect((await settings({ production: "fallbacks", fallbackVoices: schoolVoices })).status).toBe(200);
    expect((await settings({ production: "pilot-fallbacks", fallbackVoices: pilotVoices })).status).toBe(200);
    expect((await settings({ ...mix, speed: 0.9 })).status).toBe(200);
    const view = await (await settings()).json<any>();
    expect(view).toMatchObject({ productionFallbackVoices: schoolVoices, active: { fallbackVoices: pilotVoices } });
    expect((await settings({ production: "cascade", expectedMix: view.active })).status).toBe(200);
    expect(await school()).toMatchObject({ voice: "Amos", fallbackVoices: schoolVoices });
    expect((await settings({ production: "fallbacks", fallbackVoices: [] })).status).toBe(200);
    expect(await school()).toMatchObject({ fallbackVoices: [] });
    expect((await settings({ production: "fallbacks", fallbackVoices: null })).status).toBe(200);
    expect(await school()).toMatchObject({ voice: "Amos", fallbackVoices: defaultVoices });
  });

  it("persists tuning, restores it and promotes the saved snapshot", async () => {
    const values = new Map<string, any>();
    const storage = {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => { values.set(key, value); },
      transaction: async (fn: any) => fn(storage),
    };
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", PBX_PILOT_SONIOX_KEY: "stt",
      PBX_PILOT_OPENROUTER_KEY: "llm", PBX_PILOT_INWORLD_KEY: "" };
    const session = new CallSession({storage} as unknown as DurableObjectState, env);
    const update = (body: object) => session.fetch(new Request(origin+"/v1/admin/pilot/settings", {
      method:"PUT", headers:{Authorization:"Bearer test-admin"}, body:JSON.stringify(body),
    }));
    const tuning = {energyThreshold:1800,minSoundMs:700,resumeSilenceMs:600};
    expect((await update({model:"qwen/test",voice:"Amos",tuning})).status).toBe(400);
    expect(values.size).toBe(0);
    env.PBX_PILOT_INWORLD_KEY = "tts";
    expect((await update({model:"qwen/test",voice:"Amos",tuning:{...tuning,minSoundMs:1}})).status).toBe(400);
    expect(values.size).toBe(0);
    expect(await (await update({model:"qwen/test",voice:"Amos",tuning})).json()).toMatchObject({active:{tuning}});
    await update({production:"cascade",expectedMix:{model:"qwen/test",voice:"Amos",tuning}});
    await update({model:"qwen/test",voice:"Amos",tuning:{...tuning,minSoundMs:900}});
    expect(values.get("school-teacher-settings").tuning).toEqual(tuning);
    expect(await (await update({rollback:true})).json()).toMatchObject({active:{tuning}});
  });

  it("checks the reviewed mix and rolls back only the previous school voice snapshot", async () => {
    const values = new Map<string, unknown>();
    const storage = {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => { values.set(key, value); },
      delete: async (key: string) => { values.delete(key); },
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(storage),
    };
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", PBX_PILOT_SONIOX_KEY: "stt",
      PBX_PILOT_OPENROUTER_KEY: "llm", PBX_PILOT_INWORLD_KEY: "tts" };
    const session = new CallSession({ storage } as unknown as DurableObjectState, env);
    const settings = (body?: object) => session.fetch(new Request(origin + "/v1/admin/pilot/settings", {
      headers: { Authorization: "Bearer test-admin" },
      ...(body ? { method: "PUT", body: JSON.stringify(body) } : {}),
    }));
    const first = { model: "qwen/first", voice: "Amos", speed: 1.25, capture: false, base_prompt: "do not copy" };
    const second = { model: "google/gemini-3-flash-preview", voice: "Amos", speed: 0.9 };
    expect((await settings({ production: "rollback" })).status).toBe(409);
    expect(await (await settings(first)).json()).toMatchObject({ activeEffective: { model: first.model, speed: first.speed } });
    expect(await (await settings()).json()).toMatchObject({ productionEffective: null, activeEffective: { model: first.model } });
    expect((await settings({ production: "cascade" })).status).toBe(409);
    expect((await settings({ production: "cascade", expectedMix: second })).status).toBe(409);
    const published = await (await settings({ production: "cascade", expectedMix: first })).json();
    expect(published).toMatchObject({ productionEffective: { model: first.model, speed: first.speed }, productionCanRollback: false });
    expect(JSON.stringify(published)).not.toMatch(/do not copy|capture|sonioxKey|openrouterKey|inworldKey/);
    await settings(second);
    expect(await (await settings({ production: "cascade", expectedMix: second })).json()).toMatchObject({ productionEffective: { model: second.model, speed: second.speed } });
    await settings({ production: "cascade", expectedMix: second });
    expect(await (await settings({ production: "rollback" })).json()).toMatchObject({ production: { model: first.model, speed: first.speed } });
    expect(await (await settings()).json()).toMatchObject({ active: { model: second.model, speed: second.speed, capture: false } });
    env.PBX_PILOT_INWORLD_KEY = "";
    expect(await (await settings()).json()).toMatchObject({ production: { model: first.model }, productionEffective: null, activeEffective: null });
    env.PBX_PILOT_INWORLD_KEY = "tts";
    expect((await settings({ production: "gemini" })).status).toBe(400);
    expect(await (await settings()).json()).toMatchObject({ production: { model: first.model }, productionCanRollback: true });
    expect(await (await settings({ production: "rollback" })).json()).toMatchObject({ production: { model: second.model } });
  });

  it("measures the entire call even when the event feed is paginated", async () => {
    const sql = new DatabaseSync(":memory:");
    sql.exec(`CREATE TABLE latency_events(id INTEGER PRIMARY KEY,call_id TEXT,profile_id TEXT,created_at TEXT,event_name TEXT,since_call_start_ms INTEGER,details_json TEXT);
      CREATE TABLE conversation_turns(id INTEGER,call_id TEXT,profile_id TEXT,created_at TEXT,direction TEXT,text TEXT);
      CREATE TABLE sessions(call_id TEXT,duration_seconds INTEGER,model TEXT,learner_turns INTEGER,tutor_turns INTEGER,summary_he TEXT,success_he TEXT,next_step_he TEXT,input_text_tokens INTEGER,output_text_tokens INTEGER,estimated_cost_usd REAL,cost_basis TEXT);`);
    const add = sql.prepare("INSERT INTO latency_events(call_id,profile_id,event_name,details_json) VALUES ('call','isaac-basic',?,?)");
    for (let i=0;i<202;i++) add.run("pilot_interruption_candidate","{}");
    add.run("pilot_interruption_resumed","{}");
    add.run("tutor_interrupted","{}");
    add.run("pilot_turn_to_audio",JSON.stringify({elapsed_ms:800}));
    add.run("pilot_turn_to_audio",JSON.stringify({elapsed_ms:1200}));
    add.run("cascade_connect_started",JSON.stringify({tuning:{minSoundMs:700}}));
    const db = {
      prepare(query: string) { return {bind: (...args: any[]) => ({all: async () => ({results:sql.prepare(query).all(...args)})})}; },
      batch: (statements: any[]) => Promise.all(statements.map(statement=>statement.all())),
    };
    try {
      const response = await pilot.fetch(new Request(base+"/calls?id=call",{headers:{Cookie:cookie}}), {...environment(),DB:db} as any);
      const result = await response.json() as any;
      expect(response.status).toBe(200);
      expect(result.events).toHaveLength(200);
      expect(result.measurements).toMatchObject({pauses:202,resumes:1,interruptions:1,response_ms:1000});
      expect(JSON.parse(result.configuration.details_json)).toEqual({tuning:{minSoundMs:700}});
    } finally { sql.close(); }
  });

  it("checks the origin and uses a Google key only in the provider request", async () => {
    const synthesize = vi.fn(async () => Response.json({ audioContent: "dGVzdA==" }));
    vi.stubGlobal("fetch", synthesize);
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin" };
    const call = new CallSession({ storage: { get: async () => "saved-test-key" } } as unknown as DurableObjectState, env);
    const gateway = { ...env, CALLS: { idFromName: () => "extension-888", get: () => call } as unknown as Env["CALLS"] };
    const send = (requestOrigin: string, key?: string, tuning: object = {}) => pilot.fetch(new Request(base + "/preview", {
      method: "POST", headers: { Cookie: cookie, Origin: requestOrigin },
      body: JSON.stringify({ mode: "google", voice: "he-IL-Standard-B", key, text: "שלום", ...tuning }),
    }), gateway);
    expect((await send("https://example.net")).status).toBe(403);
    for (const invalid of [{ speed: 1.6 }, { temperature: -1 }, { tuning: { minSoundMs: 1 } }]) {
      expect((await send(origin, undefined, invalid)).status).toBe(400);
    }
    expect(synthesize).not.toHaveBeenCalled();
    const response = await send(origin);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ audio: "dGVzdA==", characters: 4 });
    expect(synthesize).toHaveBeenCalledWith("https://texttospeech.googleapis.com/v1/text:synthesize",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Goog-Api-Key": "saved-test-key" }) }));
    expect((await send(origin, "example-test-key")).status).toBe(200);
    expect(synthesize).toHaveBeenCalledWith("https://texttospeech.googleapis.com/v1/text:synthesize",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Goog-Api-Key": "example-test-key" }) }));
  });
  it("sends an explicit testing language and model to Inworld without modifying defaults", async () => {
    const synthesize = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ audioContent: "dGVzdA==" }));
    vi.stubGlobal("fetch", synthesize);
    const env = { ...environment(), PBX_PILOT_ADMIN_TOKEN: "test-admin", PBX_PILOT_INWORLD_KEY: "test-inworld" };
    const call = new CallSession({} as DurableObjectState, env);
    const gateway = { ...env, CALLS: { idFromName: () => "extension-888", get: () => call } as unknown as Env["CALLS"] };
    const send = (extra: object) => pilot.fetch(new Request(base + "/preview", {
      method: "POST", headers: { Cookie: cookie, Origin: origin },
      body: JSON.stringify({ mode: "inworld", voice: "Amos", text: "אַ גוטן טאָג", ...extra }),
    }), gateway);
    expect((await send({ language: "ydd", ttsModel: "inworld-tts-2", speed: 1.2 })).status).toBe(200);
    expect(JSON.parse(String(synthesize.mock.calls[0][1].body))).toMatchObject({
      language: "ydd", modelId: "inworld-tts-2", voiceId: "Amos", audioConfig: { speakingRate: 1.2 },
    });
    expect((await send({})).status).toBe(200);
    expect(JSON.parse(String(synthesize.mock.calls[1][1].body))).not.toHaveProperty("language");
    expect(JSON.parse(String(synthesize.mock.calls[1][1].body))).toMatchObject({ modelId: "inworld-tts-2-flash" });
    expect((await send({ language: "invalid" })).status).toBe(400);
    expect((await send({ ttsModel: "invalid" })).status).toBe(400);
    expect(synthesize).toHaveBeenCalledTimes(2);
  });

});
