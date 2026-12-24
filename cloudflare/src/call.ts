import { navigationEndpointMs, navigationTuning } from "./vad/school";
import { microsoftTranscriptionKey } from "./microsoft-transcription";
import { TutorSession } from "./session";
import { visiblePhone } from "./phone";
import { ServiceVoiceSession } from "./service-voice-session";
import { consumeServiceVoiceAdmission, consumeTutorAdmission } from "./service-voice-admission";
import { parseStartFrame, transferCommand } from "./technoline";
import { extensionPath } from "./env";
import { type Env, settings, randomHex, secureEqual } from "./env";
import { pilotLog } from "./pbx-pilot-log";
import { controlsFromSettings } from "./controls";
import { ProgressStore } from "./progress";
import { pilotLab } from "./pbx-pilot-lab";
import { withRuntimeSettings } from "./runtime-settings";
import { knownQACall, qaAuthorized, qaMix, QA_MAX_MS, registerQACall, reserveQA } from "./voice-qa";

import { googlePilotVoices, googleVoiceModel, isGoogleChirpVoice, synthesizeGoogleStandard } from "./pbx-pilot-google";
import type { SchoolVoiceTiers, SchoolVoiceTier, SchoolVoiceSettingsEnvelope } from "./school-voice-tiers";
import { fallbackVoicesInput, type FallbackVoice } from "./tts-fallback";
import { cascadeForMix, managerMode, pilotActive, pilotCallEnv, pilotDefaults, resolveVoiceMix, voiceMixInput, voiceMixProblem, type PilotMix, type VoiceMix } from "./voice-mix";

type PilotVersions = { active: PilotMix; previous?: PilotMix };
const PILOT_SETTINGS_KEY = "pilot-settings";
const SCHOOL_SETTINGS = "school-teacher-settings";
const SCHOOL_FALLBACKS = "school-teacher-fallback-voices";
const SCHOOL_DEFAULT_FALLBACKS: FallbackVoice[] = [
  { provider: "soniox", voice: "Adrian" },
  { provider: "google", voice: "he-IL-Standard-B" },
];
const SCHOOL_PREVIOUS = "school-teacher-previous";
const SCHOOL_TIERS = "school-teacher-voice-tiers";
const GOOGLE_KEY = "pilot-google-tts-key";
const settingsHeaders = { "Cache-Control": "no-store" };

export class CallSession {
  private session: TutorSession | ServiceVoiceSession | null = null;
  private pilotPending = false;
  private browserTrial = false;

  constructor(private ctx: DurableObjectState, private env: Env) {}

  private async pilotSettings(request: Request): Promise<Response> {
    const token = this.env.PBX_PILOT_ADMIN_TOKEN;
    if (!token) return new Response("Not found", { status: 404 });
    if (!secureEqual(request.headers.get("Authorization") ?? "", "Bearer " + token)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const defaults = pilotDefaults(this.env);
    if (request.method === "GET") {
      const saved = await this.ctx.storage.get<PilotVersions>(PILOT_SETTINGS_KEY);
      const versions = saved ?? { active: defaults };
      const production = await this.ctx.storage.get<VoiceMix>(SCHOOL_SETTINGS);
      if (new URL(request.url).pathname === "/v1/internal/school-voice") {
        const fallbackVoices = (await this.ctx.storage.get<FallbackVoice[] | null>(SCHOOL_FALLBACKS)) ?? SCHOOL_DEFAULT_FALLBACKS;
        const googleKey = await this.googleKey();
        const config = production ? cascadeForMix(this.env, { ...production, fallbackVoices }, googleKey) : null;
        const tiers = await this.ctx.storage.get<SchoolVoiceTiers>(SCHOOL_TIERS);
        if (tiers?.enabled && new URL(request.url).searchParams.get("include_tiers") === "1") {
          const effective = (mix?:VoiceMix) => mix ? cascadeForMix(this.env, {...mix,fallbackVoices},googleKey) : null;
          const envelope:SchoolVoiceSettingsEnvelope = {default:config,tiers:{interest:effective(tiers.interest),paid:effective(tiers.paid)}};
          return Response.json(envelope,{headers:settingsHeaders});
        }
        return Response.json(config, { headers: settingsHeaders });
      }
      const active = pilotActive(versions.active);
      const headers = settingsHeaders;
      if (new URL(request.url).searchParams.get("export") === "1") {
        const endpointMs = active.endpointMs ?? (await new ProgressStore(this.env.DB)
          .loadControls("isaac-basic", controlsFromSettings(settings(this.env).storeTranscripts))).vad_silence_ms;
        return Response.json({
          schema_version: 2,
          exported_at: new Date().toISOString(),
          source: { extension: "888", profile_id: "isaac-basic", worker: "english-teacher-pilot-888" },
          target: { extension: "1", status: "handoff_only" },
          audio: { transport: "Technoline WebSocket", encoding: "PCM16", channels: 1, sample_rate_hz: 8000 },
          pipeline: {
            transcription: { provider: "Soniox" },
            model: { provider: "OpenRouter", id: active.model },
            speech: active.speech === "google"
              ? { provider: "Google Cloud Text-to-Speech", model: googleVoiceModel(active.voice), voice: active.voice }
              : active.speech==="soniox"?{provider:"Soniox",model:"tts-rt-v2",voice:active.voice}
              : { provider: "Inworld", model: active.inworldModel??"inworld-tts-2-flash", voice: active.voice },
          },
          voice_mix: resolveVoiceMix(active),
          turn_handling: { interruption: active.interruption, endpoint_ms: endpointMs, tuning: active.tuning },
          lab_transcript_enabled: active.capture,
          integration_notes: [
            "This is a snapshot of the saved pilot settings, not a production WebSocket or a deployment.",
            "Keep extension 1 customer identity, lesson history, teacher tools and progress storage.",
            "Use the production Technoline channel and the existing provider secret bindings. Do not reuse the isolated 888 endpoint or database.",
            "Verify both a first and follow-up call before moving traffic. Browser-only provider previews are excluded.",
          ],
        }, { headers });
      }
      const googleKey = await this.googleKey();
      const activeEffective = this.effectiveMix(active, googleKey);
      return Response.json({ ...versions, active, activeEffective, googleConfigured: Boolean(googleKey),
        ...await this.productionStatus(this.ctx.storage, production) }, { headers });
    }
    if (request.method !== "PUT") return new Response("Expected GET or PUT", { status: 405 });
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    const mode = body?.production;
    if (mode === "fallbacks" || mode === "pilot-fallbacks") {
      const parsed = fallbackVoicesInput.nullable().safeParse(body?.fallbackVoices);
      if (!parsed.success) return Response.json({ error: "רשימת קולות הגיבוי אינה תקינה." }, { status: 400, headers: settingsHeaders });
      if(mode==="fallbacks"&&parsed.data?.some(v=>v.provider==="google"&&v.voice.startsWith("wave-mix-")))return Response.json({error:"קול דו־לשוני חדש זמין כרגע רק ב־888."},{status:409,headers:settingsHeaders});
      return this.ctx.storage.transaction(async transaction => {
        if (mode === "pilot-fallbacks") {
          const saved = await transaction.get<PilotVersions>(PILOT_SETTINGS_KEY);
          const versions = { ...saved, active: { ...(saved?.active ?? defaults), fallbackVoices: parsed.data ?? undefined } };
          await transaction.put(PILOT_SETTINGS_KEY, versions);
          return Response.json({ active: pilotActive(versions.active) }, { headers: settingsHeaders });
        }
        await transaction.put(SCHOOL_FALLBACKS, parsed.data);
        return Response.json(await this.productionStatus(transaction, await transaction.get<VoiceMix>(SCHOOL_SETTINGS)), { headers: settingsHeaders });
      });
    }
    if (mode === "tier-save" || mode === "tier-enable" || mode === "tier-disable") {
      return this.ctx.storage.transaction(async transaction => {
        const production = await transaction.get<VoiceMix>(SCHOOL_SETTINGS);
        const current = await transaction.get<SchoolVoiceTiers>(SCHOOL_TIERS) ?? {enabled:false};
        let next = current;
        const googleKey = await transaction.get<string>(GOOGLE_KEY) ?? this.env.PBX_PILOT_GOOGLE_TTS_KEY;
        if (mode === "tier-save") {
          const tier = body?.tier;
          if (tier !== "interest" && tier !== "paid") return Response.json({error:"בחר קהל לתמהיל."},{status:400,headers:settingsHeaders});
          if (current.enabled) return Response.json({error:"כבה את החלוקה לפני עריכת תמהיל, כדי לא לשנות שיחות חיות ללא אישור."},{status:409,headers:settingsHeaders});
          const saved = await transaction.get<PilotVersions>(PILOT_SETTINGS_KEY);
          const active = resolveVoiceMix(saved?.active ?? defaults);
          const expected = voiceMixInput.safeParse(body?.expectedMix);
          if (!expected.success || JSON.stringify(resolveVoiceMix(expected.data)) !== JSON.stringify(active))
            return Response.json({error:"שמור ובדוק קודם את תמהיל 888."},{status:409,headers:settingsHeaders});
          const mix = resolveVoiceMix({...active,fallbackVoices:undefined});
          if (!cascadeForMix(this.env,mix,googleKey))
            return Response.json({error:"חסר חיבור לספק בתמהיל."},{status:409,headers:settingsHeaders});
          next = {...current,[tier]:mix};
        } else if (mode === "tier-enable") {
          const expected = (body?.expectedTiers ?? {}) as Partial<SchoolVoiceTiers>;
          const unchanged = (tier:SchoolVoiceTier) => {
            const parsed = voiceMixInput.safeParse(expected[tier]);
            return parsed.success && !!current[tier] && JSON.stringify(resolveVoiceMix(parsed.data))===JSON.stringify(resolveVoiceMix(current[tier]!));
          };
          if (!unchanged("interest") || !unchanged("paid") || !current.interest || !current.paid ||
            !cascadeForMix(this.env,current.interest,googleKey) || !cascadeForMix(this.env,current.paid,googleKey) ||
            !production || !cascadeForMix(this.env,production,googleKey))
            return Response.json({error:"יש לשמור שני תמהילים זמינים וברירת מחדל פעילה לפני חלוקה. בדוק את שני התמהילים בחיוג 888."},{status:409,headers:settingsHeaders});
          next = {...current,enabled:true};
        } else next = {...current,enabled:false};
        await transaction.put(SCHOOL_TIERS,next);
        return Response.json(await this.productionStatus(transaction,production),{headers:settingsHeaders});
      });
    }
    if (mode !== undefined && mode !== "cascade" && mode !== "rollback") {
      return Response.json({ error: "שלוחה 1 תומכת רק בתמהילי Cascade." }, { status: 400, headers: settingsHeaders });
    }
    if (body && (mode === "cascade" || mode === "rollback")) {
      return this.ctx.storage.transaction(async transaction => {
        const current = await transaction.get<VoiceMix>(SCHOOL_SETTINGS);
        let target: VoiceMix;
        if (mode === "cascade") {
          const saved = await transaction.get<PilotVersions>(PILOT_SETTINGS_KEY);
          target = resolveVoiceMix(saved?.active ?? defaults);
          const expected = voiceMixInput.safeParse(body.expectedMix);
          if (!expected.success || JSON.stringify(resolveVoiceMix(expected.data)) !== JSON.stringify(target)) {
            return Response.json({ error: "טענו את התמהיל השמור ובדקו אותו לפני החלה." }, { status: 409, headers: settingsHeaders });
          }
          if(target.speech==="soniox"||target.voice.startsWith("wave-mix-")||isGoogleChirpVoice(target.voice)||target.inworldModel==="inworld-tts-2"||(target.speechLanguage&&target.speechLanguage!=="auto"))return Response.json({error:"התמהיל הזה מיועד כרגע למעבדת 888. נבדוק אותו לפני פרסום לשלוחה 1."},{status:409,headers:settingsHeaders});
          target.fallbackVoices = undefined;
        } else {
          const previous = await transaction.get<{ mix: VoiceMix | null }>(SCHOOL_PREVIOUS);
          if (!previous?.mix) return Response.json({ error: "אין תמהיל קודם לשחזור." }, { status: 409, headers: settingsHeaders });
          target = previous.mix;
        }
        const status = await this.productionStatus(transaction, target);
        if (!status.productionEffective) {
          return Response.json({ error: "חסר חיבור לספק בתמהיל המבוקש." }, { status: 409, headers: settingsHeaders });
        }
        const changed = JSON.stringify(status.production) !== JSON.stringify(current ? resolveVoiceMix(current) : null);
        if (changed) {
          await transaction.put(SCHOOL_PREVIOUS, { mix: current ? resolveVoiceMix(current) : null });
          await transaction.put(SCHOOL_SETTINGS, resolveVoiceMix(target));
        }
        return Response.json({ ...status, productionCanRollback: changed ? !!current : status.productionCanRollback }, { headers: settingsHeaders });
      });
    }
    if (!body) return Response.json({ error: "נתונים לא תקינים." }, { status: 400, headers: settingsHeaders });
    const parsed = voiceMixInput.safeParse(body);
    if (body.rollback !== true && !parsed.success) {
      return Response.json({ error: "תמהיל הקול מכיל ערכים מחוץ לטווח הנתמך." }, { status: 400, headers: settingsHeaders });
    }
    const speech = parsed.data?.speech;
    const key = typeof body.googleKey === "string" ? body.googleKey.trim() : "";
    if (key && (speech !== "google" || key.length > 256 || !/^[A-Za-z0-9_-]+$/.test(key))) {
      return Response.json({ error: "הדבק מפתח API תקין של Google Cloud בשדה מפתח Google לטלפון." }, { status: 400, headers: settingsHeaders });
    }
    if (speech === "google" && !googlePilotVoices.some(voice => voice.id === body.voice)) {
      return Response.json({ error: "בחר קול Google מהרשימה." }, { status: 400, headers: settingsHeaders });
    }
    if (key) {
      try {
        const voice = String(body.voice);
        await synthesizeGoogleStandard((input, init) => fetch(input, init), key, voice, voice.startsWith("chirp-mix-") ? "שלום, hello" : voice.startsWith("he-") ? "שלום" : "Hello", AbortSignal.timeout(8000));
      } catch (error) {
        const status = error instanceof Error ? /^google_tts_(\d+)$/.exec(error.message)?.[1] : undefined;
        return Response.json({ error: "בדיקת מפתח Google נכשלה" + (status ? " (HTTP " + status + ")" : "") +
          ". בדוק שהמפתח שייך לפרויקט עם Cloud Text-to-Speech API וחיוב פעיל." }, { status: 400, headers: settingsHeaders });
      }
    }
    return this.ctx.storage.transaction(async transaction => {
      const saved = await transaction.get<PilotVersions>(PILOT_SETTINGS_KEY);
      const previous = saved?.active ?? defaults;
      const selected = parsed.success && body.rollback !== true ? {
        ...previous,
        ...parsed.data,
        capture: typeof body.capture === "boolean" ? body.capture : previous.capture,
        coach: managerMode(body.coach) ?? previous.coach,
        semantic: managerMode(body.semantic) ?? previous.semantic,
      } : saved?.previous;
      if (!selected) return Response.json({ error: "No previous settings" }, { status: 409 });
      const active = pilotActive({ ...selected, fallbackVoices: saved?.active.fallbackVoices });
      const googleKey = key || ((await transaction.get<string>(GOOGLE_KEY)) ?? this.env.PBX_PILOT_GOOGLE_TTS_KEY);
      const googleConfigured = Boolean(googleKey);
      const problem = voiceMixProblem(active, this.env.PBX_PILOT_INWORLD_KEY, googleKey);
      if (problem) return Response.json({ error: problem }, { status: 400, headers: settingsHeaders });
      if (key) await transaction.put(GOOGLE_KEY, key);
      const activeEffective = this.effectiveMix(active, googleKey);
      if (JSON.stringify(active) === JSON.stringify(pilotActive(previous))) {
        return Response.json({ ...saved, active, activeEffective, googleConfigured }, { headers: settingsHeaders });
      }
      const versions = { active, previous };
      await transaction.put(PILOT_SETTINGS_KEY, versions);
      return Response.json({ ...versions, activeEffective, googleConfigured }, { headers: settingsHeaders });
    });
  }

  private async productionStatus(storage: Pick<DurableObjectStorage, "get">, mix?: VoiceMix | null) {
    const previous = await storage.get<{ mix: VoiceMix | null }>(SCHOOL_PREVIOUS);
    const googleKey = mix?.speech === "google" ? await storage.get<string>(GOOGLE_KEY) ?? this.env.PBX_PILOT_GOOGLE_TTS_KEY : undefined;
    const production = mix ? resolveVoiceMix(mix) : null;
    return {
      production,
      trialGemini: this.env.SCHOOL_TRIAL_GEMINI === "on",
      schoolVad: this.env.SCHOOL_VAD === "on" ? {
        ...navigationTuning(!!microsoftTranscriptionKey(this.env, "lesson")), endpointMs:navigationEndpointMs,
      } : null,
      productionEffective: production && this.effectiveMix(production, googleKey),
      productionCanRollback: !!previous?.mix,
      productionFallbackVoices: await storage.get<FallbackVoice[] | null>(SCHOOL_FALLBACKS) ?? null,
      productionTiers: await storage.get<SchoolVoiceTiers>(SCHOOL_TIERS) ?? {enabled:false},
    };
  }

  private effectiveMix(mix: VoiceMix, googleKey?: string) {
    return cascadeForMix(this.env, mix, googleKey) ? resolveVoiceMix(mix) : null;
  }

  private async googleKey() {
    return await this.ctx.storage.get<string>(GOOGLE_KEY) ?? this.env.PBX_PILOT_GOOGLE_TTS_KEY;
  }

  private async pilotCallConfig() {
    const versions = await this.ctx.storage.get<PilotVersions>(PILOT_SETTINGS_KEY);
    const mix = versions?.active ?? pilotDefaults(this.env);
    return { mix, cascade: cascadeForMix(this.env, mix, await this.googleKey()) };
  }

  private async voiceTrial(request: Request, machine = false) {
    const token = this.env.PBX_PILOT_ADMIN_TOKEN;
    if (machine ? !qaAuthorized(request,this.env) : !token || !secureEqual(request.headers.get("Authorization") ?? "", "Bearer " + token)) return new Response("Unauthorized", { status: 401 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    if (this.browserTrial) return new Response("Browser trial already active", { status: 409 });
    const channel = this.env.TEST_TEACHER_CHANNEL_ID;
    if (!channel) return new Response("Pilot trial unavailable", { status: 503 });
    this.browserTrial = true;
    if (machine) {
      try {
        if (!await reserveQA(this.ctx.storage)) {
          this.browserTrial = false;
          return new Response("QA daily quota reached", {status:429});
        }
      } catch {
        this.browserTrial = false;
        return new Response("QA quota unavailable", {status:503});
      }
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    let session: TutorSession | undefined;
    let incoming = Promise.resolve();
    let starting = false;
    let closed = false;
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    const opened = Date.now();
    let totalBytes = 0;
    let stopping = false;
    const finish = () => { if (!closed) { closed = true; this.browserTrial = false; clearTimeout(hardTimer); } };
    const reject = (reason: string) => {
      if (closed || stopping) return;
      stopping = true;
      if (session && machine) session.stop(reason, true);
      else finish();
      try { server.close(1008, reason); } catch { /* already closed */ }
    };
    const timer = setTimeout(() => reject("start_timeout"), 10000);
    if (machine) hardTimer = setTimeout(() => reject("qa_hard_limit"), QA_MAX_MS);
    server.addEventListener("message", event => {
      if (closed || stopping) return;
      if (session) {
        const active = session;
        if (machine) {
          const data: unknown = event.data;
          // Account before queuing; a burst of frames cannot outrun the real-time quota.
          if (typeof data === "string") {
            try {
              const control = data.length <= 64 ? JSON.parse(data) : null;
              if (!control || Object.keys(control).length !== 1 || control.type !== "stop") {
                return reject("qa_invalid_frame");
              }
              active.receive(data);
              return;
            } catch { return reject("qa_invalid_frame"); }
          }
          const length = data instanceof ArrayBuffer ? data.byteLength : data instanceof Blob ? data.size : 0;
          if (!length || length > 3200 || length % 2) return reject("qa_invalid_frame");
          if ((totalBytes += length) > Math.min(QA_MAX_MS, Date.now()-opened+2000)*16) return reject("qa_audio_limit");
        }
        incoming = incoming.then(async () => {
          if (machine && (closed || stopping)) return;
          const data: unknown = event.data;
          if (typeof data === "string" || data instanceof ArrayBuffer) active.receive(data);
          else if (data instanceof Blob) active.receive(await data.arrayBuffer());
        }).catch(() => active.stop("invalid_audio_frame"));
        return;
      }
      if (starting) return;
      starting = true;
      this.ctx.waitUntil((async () => {
        const supplied = typeof event.data === "string" && event.data.length <= 4096 ? JSON.parse(event.data) : null;
        const draft = machine ? qaMix(supplied) : supplied;
        if (!draft) return reject("invalid_voice_mix");
        const parsed = voiceMixInput.safeParse(draft);
        if (!parsed.success) return reject("invalid_voice_mix");
        const saved = await this.ctx.storage.get<PilotVersions>(PILOT_SETTINGS_KEY);
        const mix = { ...parsed.data, fallbackVoices: saved?.active.fallbackVoices };
        const trialKey = !machine && typeof draft.googleKey === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(draft.googleKey) ? draft.googleKey : undefined;
        const cascade = cascadeForMix(this.env, mix, trialKey ?? await this.googleKey());
        if (closed) return;
        if (!cascade) return reject("provider_unavailable");
        clearTimeout(timer);
        const env = pilotCallEnv(this.env, draft);
        const id = (machine ? "lab-web-qa-" : "lab-web-") + randomHex(12);
        if (machine) {
          await registerQACall(this.ctx.storage,id);
          if (closed || stopping) return;
          server.send(JSON.stringify({type:"qa_call",callId:id}));
        }
        session = new TutorSession(server, env, settings(env), this.ctx.id.toString(), null, undefined, cascade, true);
        await session.run(JSON.stringify({ type: "start", token: channel, callId: id, format: "pcm16;rate=8000;ch=1" }), "isaac-basic", false);
      })().catch(() => { if (!closed) reject("trial_failed"); }).finally(() => { clearTimeout(timer); finish(); }));
    });
    server.addEventListener("close", event => {
      clearTimeout(timer);
      if (session) session.pbxClosed(event); else finish();
    });
    server.addEventListener("error", () => {
      clearTimeout(timer);
      if (session) session.stop("web_transport_error", true); else finish();
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const isPilot = this.env.PBX_CASCADE_PILOT === "1";
    if (isPilot && path === "/dashboard/pilot-888/preview") {
      const token = this.env.PBX_PILOT_ADMIN_TOKEN;
      if (!token || !secureEqual(request.headers.get("Authorization") ?? "", "Bearer " + token)) return new Response("Unauthorized", { status: 401 });
      return pilotLab(request, this.env, "preview", () => this.googleKey());
    }
    if (isPilot && path === "/v1/internal/voice-trial") return this.voiceTrial(request);
    if (isPilot && path === "/v1/internal/voice-qa-trial") return this.voiceTrial(request,true);
    if (isPilot && path === "/v1/internal/voice-qa-calls") {
      if (!qaAuthorized(request,this.env)) return new Response("Unauthorized",{status:401});
      if (request.method !== "GET") return new Response("Method not allowed",{status:405});
      if (!await knownQACall(this.ctx.storage,new URL(request.url).searchParams.get("id"))) {
        return new Response("Unknown synthetic QA call",{status:404});
      }
      return pilotLab(request,this.env,"calls");
    }
    if (isPilot && path === "/v1/internal/pilot-ready") {
      return Response.json({
        ok: true, configured: Boolean((await this.pilotCallConfig()).cascade),
        ...(this.env.pilotRestaurantWaiter ? {
          restaurant_joe_configured: Boolean(this.env.BLUE_TTS_URL && this.env.BLUE_TTS_TOKEN),
        } : {}),
      });
    }
    if (isPilot && ["/v1/admin/pilot/settings", "/v1/internal/school-voice"].includes(path)) {
      return this.pilotSettings(request);
    }
    if (new URL(request.url).pathname === "/stop") {
      if (!this.session) return Response.json({ detail: "Session no longer active" }, { status: 404 });
      this.session.stop();
      return Response.json({ stopping: true }, { status: 202 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const trace = (stage: Parameters<typeof pilotLog>[1], details?: Parameters<typeof pilotLog>[2]) => {
      if (isPilot) this.ctx.waitUntil(pilotLog(this.env, stage, details));
    };
    const config = isPilot ? await this.pilotCallConfig() : undefined;
    const { mix, cascade } = config ?? {};
    if (isPilot && !cascade) {
      trace("not_configured");
      return new Response("Selected pilot providers are not configured", { status: 503 });
    }
    const callEnv = isPilot ? (mix ? pilotCallEnv(this.env, mix) : this.env) : await withRuntimeSettings(this.env);
    if (this.session || this.pilotPending) {
      trace("socket_busy");
      return new Response("Call already active", { status: 409 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    trace("socket_accepted");
    let started = false;
    let expired = false;
    if (isPilot) this.pilotPending = true;
    const timeout = setTimeout(() => {
      if (!started) {
        expired = true;
        trace("start_timeout");
        if (isPilot) this.pilotPending = false;
        server.close(1008, "Start frame timeout");
      }
    }, 10000);
    const s = settings(callEnv);
    const profile = request.headers.get("X-Profile");
    let incoming: Promise<void> = Promise.resolve();
    const portalCustomer = new URL(request.url).pathname === "/v1/portal/voice" ? request.headers.get("X-Portal-Customer") : null;
    if (portalCustomer && profile) {
      const session = new TutorSession(server, isPilot ? this.env : callEnv, s, this.ctx.id.toString(), null, { customerId: portalCustomer, teacherId: request.headers.get("X-Portal-Teacher") || "" });
      this.session = session;
      clearTimeout(timeout);
      server.addEventListener("message", (event) => {
        incoming = incoming.then(async () => {
          const data = event.data as string | ArrayBuffer | Blob;
          session.receive(data instanceof Blob ? await data.arrayBuffer() : data);
        }).catch(() => session.stop("invalid_audio_frame"));
      });
      server.addEventListener("close", event => session.pbxClosed(event));
      server.addEventListener("error", () => session.stop("web_transport_error", true));
      this.ctx.waitUntil(session.run(JSON.stringify({ type: "start", token: "portal", callId: "web-" + randomHex(12), format: "pcm16;rate=8000;ch=1" }), profile, false)
        .catch(() => { try { server.close(1011, "Call failed"); } catch { /* Peer closed. */ } })
        .finally(() => { this.session = null; }));
      return new Response(null, { status: 101, webSocket: client });
    }
    const shared = request.headers.get("X-Shared-Router") === "1";
    server.addEventListener("message", (event) => {
      if (expired) return;
      if (started) {
        incoming = incoming.then(async () => {
          const data = event.data as string | ArrayBuffer | Blob;
          this.session?.receive(data instanceof Blob ? await data.arrayBuffer() : data);
        }).catch(() => this.session?.stop("invalid_audio_frame"));
        return;
      }
      started = true;
      if (isPilot) this.pilotPending = false;
      clearTimeout(timeout);
      if (typeof event.data !== "string" || event.data.length > 16384) {
        trace("start_rejected", { text_frame: typeof event.data === "string" });
        server.close(1008, "Invalid start frame");
        return;
      }
      trace("start_received");
      const raw = event.data;
      // Resolve a server-issued service admission before constructing a tutor.
      // Buffer subsequent frames behind this short routing promise so no
      // audio or close event is raced into the wrong persona/session.
      const newTutor = () => new TutorSession(server, callEnv, s, this.ctx.id.toString(), request.headers.get("Authorization"), undefined, cascade);
      const sharedSession = async () => {
        const start = parseStartFrame(raw, s.routerChannels);
        let choice: Awaited<ReturnType<typeof consumeServiceVoiceAdmission>>;
        try {
          choice = await consumeServiceVoiceAdmission(callEnv, start);
          if (choice.kind === "none" && !await consumeTutorAdmission(callEnv, start)) {
            if (!expired) {
              console.info("direct_router_denied");
              server.send(transferCommand("/"));
              server.close(1000, "menu selection required");
            }
            return null;
          }
        } catch {
          // The router start frame was authenticated above. With no admission
          // database we cannot tell if this was a lesson or a service call.
          const bases = new Set(s.systems.map(system => system.base));
          if (!expired && visiblePhone(start.caller) && bases.size === 1) {
            server.send(transferCommand(extensionPath(s.systems[0].base, "/4")));
            server.close(1000, "transferred to help");
          } else if (!expired) server.close(1011, "Service admission unavailable");
          return null;
        }
        if (expired) return null;
        if (choice.kind === "none") return newTutor();
        const base = choice.kind === "accepted" ? choice.admission.base : choice.base;
        if (!s.systems.some(system => system.base === base)) {
          server.close(1008, "Invalid service route");
          return null;
        }
        if (choice.kind === "denied") {
          server.send(transferCommand(extensionPath(base, "/4")));
          server.close(1000, "service unavailable");
          return null;
        }
        return new ServiceVoiceSession(server, callEnv, s, this.ctx.id.toString(), start, choice.admission);
      };
      const ready = shared && !isPilot
        ? sharedSession().then(session => this.session = expired ? null : session)
        : Promise.resolve(this.session = newTutor());
      // The lifecycle below closes the transport on admission failure. A
      // rejected independent input queue must not escape the request.
      incoming = ready.then(() => {}, () => {});
      this.ctx.waitUntil(ready.then(session=>session?.run(raw,profile,shared)).catch(()=>{
        try { server.close(1011,"Call failed"); } catch { /* peer closed */ }
      }).finally(()=>{this.session=null;}));
    });
    server.addEventListener("close", event => {
      clearTimeout(timeout);
      trace("socket_closed", { code: event.code, start_received: started });
      if (expired) return;
      if (isPilot && !started) this.pilotPending = false;
      else if(this.session)this.session.pbxClosed(event);
      else expired=true;
    });
    server.addEventListener("error", () => {
      clearTimeout(timeout);
      trace("socket_error", { start_received: started });
      if (expired) return;
      if (isPilot && !started) this.pilotPending = false;
      else if(this.session)this.session.stop("pbx_transport_error",true);
      else expired=true;
    });
    return new Response(null, { status: 101, webSocket: client });
  }
}
