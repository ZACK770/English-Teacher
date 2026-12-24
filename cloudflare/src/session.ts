import { loadTeacherVoice, saveTeacherVoice, saveVoiceEstimate } from "./teacher-voice-store";
import { VoiceOption } from "./voice-option";
import { trialEnabled, trialModel } from "./trial-model";
import { navigationTuning, navigationEndpointMs } from "./vad/school";
import { reserveBlue } from "./blue-slots";
import { schoolBlue } from "./school-blue";
import { persistNextPreparation, type NextLessonPreparation } from "./next-lesson-prep";
import { saveRecapLexicalEvidence } from "./lesson-recap-evidence";
import { RECAP_EMAIL_GUIDANCE, RECAP_OFFER, directRecapEmailRequest, recapOfferConsent, recapRefusal, isRecapOffer, queueRecapEmail, flushRecapEmail } from "./lesson-recap-email";
import { schoolFaqCatalog, schoolFaqPrompt, type SchoolFaq } from "./school-faq";
import { startIntroAvailability } from "./start-intro";
import { TrialPlanInvite, priorTrialConversations, claimTrialInvite } from "./trial-plan-invite";
import { DIRECT_VOICE_GUIDANCE, directVoiceMode, explicitDirectTestRequest, runDirectVoicePayment, type VoicePaymentResult } from "./direct-voice-payment";
import { explicitLearnerStop } from "./lesson-speech-guard";
import { loadPilotTeacherControls } from "./pilot-teacher-controls";
import { verifyInferredFluency } from "./english-delivery";
import { resolveTurnTuning } from "./turn-tuning";
import { AD_EMAIL_GUIDANCE, hasEligibleSummaryCallResponse, isEmailConfirmation, matchesEmailReadBack, normalizeSalesEmail, PHONE_NUMBER_GUIDANCE, recordSalesTool, revokesSummaryCall, SALES_TOOL_NAMES, type SalesToolResult, SUMMARY_CALLBACK_GUIDANCE } from "./ad-entry";
import { AsyncQueue, sleep } from "./async";
import { QUOTA_EXTENSION_PATH } from "../../src/pbx-paths";
import { concat, downsample24kTo8k, FRAME_BYTES, FRAME_MS, meanSquare, SILENCE_FRAME, upsample8kTo16k, wavToPcm } from "./audio";
import { BasicTranslator } from "./basic";
import { type ContentDenial, ContentSafetyError, ContentSafetyStore, ContentTurn, confirmCriticalIncident, contentDenialMessage, contentPolicy, pilotContentPolicy } from "./content-safety";
import { type Allowance, BusinessStore } from "./business";
import { callWithLessonSummary, canCallWithLessonSummary, lessonSummaryAudioText, normalizePhone, SPEAKCALL_PHONE } from "./callbacks";
import { adultControls, controlsFromSettings, type TutorControls } from "./controls";
import { type Env, type Settings, bearer, extensionPath, HttpError, paymentsConfigured, randomHex, SCHOOL_TEACHER_SPEED, secureEqual, sha256Hex, withinBase } from "./env";
import { GeminiLive, type ToolCall } from "./gemini";
import { googleVoiceModel, googlePilotVoices } from "./pbx-pilot-google";
import { isSchoolVoiceEnvelope, schoolVoiceTierForCall, type SchoolVoiceSettingsEnvelope } from "./school-voice-tiers";
import { SCHOOL_DIRECT_MODEL, schoolDirectGeminiReply } from "./school-direct-gemini";
import { CascadeLive, synthesizeCascadeNotice, type CascadeConfig } from "./cascade";
import { googleFallbackSpeech, whisperTurn, workersAiReply } from "./cascade-fallback";
import { microsoftTranscriptionKey } from "./microsoft-transcription";
import { coachMode, TranscriptCoach } from "./lesson-coach";
import { pilotLog } from "./pbx-pilot-log";
import { geminiKeyForCall, hasPaidReceipt } from "./gemini-key";
import { acquireGeminiBudget, acquireCascadeBudget, GeminiBudgetError, isGeminiError, reportGeminiOutcome, type BudgetDenial } from "./gemini-budget";
import { SessionMeter } from "./meter";
import { CallRecorder } from "./recordings";
import { CH14_OWNER_PHONE, isCh14Bot, isCh14Owner, markQuickIntro, quickOpening, runtimeContext, startSchool } from "./pbx";
import { allowedPilotPhone } from "./pilot-access";
import { ProgressStore } from "./progress";
import { practiceSummary } from "./practice";
import { reminderGuidance, savePracticeReminder } from "./practice-reminders";
import { masteryDomainGuidance, saveMasteryDomain } from "./mastery-domain";
import { compilePrompt, type PromptArtifact } from "./prompt";
import { OFFER_GUIDANCE, offerGift, salesOfferTestPhone, SALES_EXTENSION_PATH } from "./sales-offer";
import { parseStartFrame, transferCommand } from "./technoline";
import { ownedLessonRecap, applyLearnerControls, goalFromLearnerSpeech, MaterialSchema, materialsKind, phoneTeacherFor, saveIntake, saveLearnerName } from "./learner";
import { LearningStore, materialTargets, validateLearningBatch, vocabularyCatalog } from "./learning";
import { ConversationEvidence, conversationCandidates, assessConversationEvidence } from "./conversation-evidence";
import { isProVocabularySelection } from "./pro-access";
import { allowedSchoolTarget, restrictedSchoolTopic } from "./school-scope";
import { masteredKnowledge, reviewDue } from "./phone-curriculum";
import { activePhoneSceneOpening } from "./success-scenes";
import { HIDDEN_CALLER_MESSAGE, visiblePhone } from "./phone";
import { noticePcm, type PhoneNotice } from "./phone-notice";
import {fixedTerminalWav,fixedDenialWav} from "./speakcall-google-ivr";
import { trialConversation, TRIAL_CONVERSATION, TRIAL_SUMMARY_ON_REQUEST, TRIAL_WRAP_UP, TRIAL_WRAP_UP_MS } from "./trial-lesson";

const RADIO_PREBUFFER_FRAMES = 100;
const RADIO_MAX_FRAMES = 300;
const LEGACY_SCHOOL_TEACHER_COACH_MODE = undefined;
const SCHOOL_TEACHER_COACH_MODE: ReturnType<typeof coachMode> = "active";

export const SILENCE_NUDGE_MS = 7000;
export const MAX_SILENCE_NUDGES = 2;
export const SILENCE_NUDGE_NOTE = "APPLICATION NOTE: the caller has been silent for several seconds after your last turn. They may not have heard you or may not know what to answer. In one short Hebrew sentence check that they can hear you (for example \"יש קליטה? גם עברית זה מצוין.\"), then ask your last question again more simply; if it had options, name them briefly.";
export const PHONE_SILENCE_NUDGE_NOTE = SILENCE_NUDGE_NOTE + " Rephrase the question itself in Hebrew, not English. Return to Hebrew and reset the independent-answer count according to the phone language policy.";
const AD_SCHOOL_SILENCE_NUDGE_NOTE = 'APPLICATION NOTE: check whether the caller can hear you in one short Hebrew sentence, e.g. "יש קליטה?" Never ask or re-ask their name. If the last question was about their name, just wait. Otherwise you may rephrase the last question briefly in Hebrew. Reset the independent-answer count according to the phone language policy.';

export function silenceNudgeDue(now: number, lastHuman: number, lastTutorAudio: number, nudges: number): boolean {
  return nudges < MAX_SILENCE_NUDGES && now - Math.max(lastHuman, lastTutorAudio) >= SILENCE_NUDGE_MS;
}

export class TutorSession {
  readonly meter = new SessionMeter();
  readonly startedAt = new Date();
  private input = new AsyncQueue<Uint8Array>((data) => data.byteLength);
  private output: Uint8Array[] = [];
  private partial = new Uint8Array();
  private carry: Uint8Array = new Uint8Array();
  private abort = new AbortController();
  private crmUsageLoggedAt = 0;
  private pilotTurnEndedAt: number | null = null;
  private ai: GeminiLive | CascadeLive | null = null;
  private cascadeConfig: CascadeConfig | null = null;
  private pilotTranscriptChunk = "";
  private reconnecting: Promise<void> | null = null;
  private reconnectAttempts = 0;
  private lastGeminiError = "";
  private geminiFailure = "";
  private failureStarted: number | null = null;
  private failureGapMs = 0;
  private cascadeUnavailable = false;
  private finalMessage: string | null = null;
  private finalNotice: PhoneNotice | null = null;
  private controls: TutorControls | null = null;
  private artifact: PromptArtifact | null = null;
  private lastInput = Date.now();
  private lastHuman = Date.now();
  private lastTutorAudio = Date.now();
  private silenceNudges = 0;
  private openingInterrupted = false;
  private lastSpeechActivity = 0;
  private nudgedAt = 0;
  private clockPrevious = this.startedAt.getTime();
  private meteredAt: number | null = null;
  private basicGeminiCost = 0;
  private disconnected = false;
  private reason = "";
  private disconnectDetails: Record<string, unknown> = {};
  private intakeReminded = false;
  private endConfirmationAt: number | null = null;
  private recapOfferHeard = false;
  private recapOfferPrompted = false;
  private recapOfferAnswered = false;
  private recapRequested = false;
  private recapQueued = false;
  private recapCanceled = false;
  private recapLearnerSpeech = "";
  private recapTutorSpeech = "";
  private recapTutorAudio = false;
  private pendingEmail: { email: string; phase: "readback" | "answer"; text: string; audio: boolean } | null = null;
  private summaryCallbackRequested = false;
  private summaryCallbackSpeech = "";
  private practiceReminders = false;
  private masteryDomain = false;
  private reminderSpeech = "";
  private learnerNameTurns: Parameters<typeof saveLearnerName>[3] = [];
  private schoolCascade = false;
  private schoolDirectKey?: string;
  private schoolFaq?: SchoolFaq;
  private conversationEvidence = new ConversationEvidence();
  private salesWindowOpen = false;
  private practiceStarted: { at: number; failureGapMs: number } | null = null;
  private returnPath: string | null = null;
  private offerCall = false;
  private pbxBase: string | null = null;

  private extension(suffix = "") {
    return extensionPath(this.pbxBase ?? this.s.projectPath, suffix);
  }

  private rebase(target: string) {
    const primary = this.s.projectPath;
    return this.pbxBase && this.pbxBase !== primary && withinBase(primary, target) ? this.extension(primary === "/" ? (target === "/" ? "" : target) : target.slice(primary.length)) : target;
  }
  private callId = "";
  private voiceOption?: VoiceOption;
  private voiceWrite: Promise<void> = Promise.resolve();
  private customerId = "";
  private callerPhone = "";
  private leaseCallId = "";
  private profileId = "";
  private firstPbx = false;
  private firstAudio = false;
  private tutorAudioReceived = false;
  private firstSent = false;
  private quickIntroUnavailable = false;
  private learnerSeen = false;
  private settling = false;
  private closingSent = false;
  private lessonDurationMs = 0;
  private allowanceMs = 0;
  private freeTrial = false;
  private trialEnglish = false;
  private trialInvite?: TrialPlanInvite;
  private freeFollowup = false;
  private finalSent = false;
  private b: BusinessStore;
  private progress: ProgressStore;
  private recorder?: CallRecorder;
  private directVoiceTest: "simulation"|"live"|null = null;
  private directVoiceAttempted = false;
  private privatePaymentAudio: AsyncQueue<Uint8Array>|null = null;
  private safety: ContentTurn | null = null;
  private safetyMuted = false;
  private safetyTimer?: ReturnType<typeof setTimeout>;
  private safetyFollowup?: Promise<void>;

  private sendAudio(frame: Uint8Array) {
    this.pbx.send(frame);
    this.recorder?.send(frame);
  }

  constructor(private pbx: WebSocket, private env: Env, private s: Settings, private ownerId: string, private authorization: string | null = null, private portal?: { customerId: string; teacherId: string }, private pilotMix?: CascadeConfig | null, private pilotBrowser = false) {
    this.b = new BusinessStore(env.DB);
    this.progress = new ProgressStore(env.DB);
    if (portal || env.RECORD_PHONE_CALLS === "1") this.recorder = new CallRecorder(env, () => `recordings/${this.callId}.ulaw`);
  }

  receive(data: string | ArrayBuffer) {
    if (this.abort.signal.aborted) return;
    this.lastInput = Date.now();
    if (typeof data === "string") {
      try {
        const p = JSON.parse(data);
        const type = String(p.type ?? "").toLowerCase();
        if (["stop", "hangup", "end"].includes(type)) this.stop("caller_disconnected", true, {
          disconnect_source: "pbx_control", control_type: type,
          ...(Number.isSafeInteger(p.code) ? { control_code: p.code } : {}),
          ...(typeof p.reason === "string" ? { control_reason: this.disconnectReason(p.reason) } : {}),
          ...(typeof p.wasClean === "boolean" ? { was_clean: p.wasClean } : {}),
        });
      } catch { /* Invalid optional controls do not affect the audio stream. */ }
      return;
    }
    if (data.byteLength > 128 * 1024 || this.input.size + data.byteLength > 4 * 1024 * 1024) {
      this.stop("invalid_audio_frame");
      return;
    }
    if (data.byteLength % 2) return;
    if (this.privatePaymentAudio) {
      // While the private collection is active, audio never enters the ordinary
      // live model, recorder, conversation transcript or lesson observer.
      if (this.privatePaymentAudio.size + data.byteLength <= 640000) this.privatePaymentAudio.push(new Uint8Array(data));
      return;
    }
    this.recorder?.receive(new Uint8Array(data));
    this.input.push(new Uint8Array(data));
  }

  pbxClosed(event: Pick<CloseEvent, "code" | "reason" | "wasClean">) {
    this.stop("caller_disconnected", true, {
      disconnect_source: "websocket_close", close_code: event.code,
      close_reason: this.disconnectReason(event.reason), was_clean: event.wasClean,
    });
  }

  private disconnectReason(value: string) {
    let text = value;
    for (const secret of [this.s.geminiKey, ...Object.values(this.env)]) {
      if (typeof secret === "string" && secret.length >= 8) text = text.split(secret).join("[redacted]");
    }
    return text.replace(/(?:https?|wss?):\/\/\S+/gi, "[redacted URL]")
      .replace(/\b(?:bearer\s+\S+|(?:token|key|secret|password|authorization)\s*[:=]\s*\S+)/gi, "[redacted]")
      .replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 123);
  }

  stop(reason = "admin_requested", disconnected = false, details?: Record<string, unknown>) {
    this.disconnected ||= disconnected;
    if (this.settling) return;
    if (!this.reason && details) this.disconnectDetails = details;
    this.reason ||= reason;
    this.abort.abort(new Error(this.reason));
    this.input.end();
    this.ai?.close();
  }

  private async relayRadio(url: string) {
    const response = await fetch(url, { signal: this.abort.signal });
    if (!response.ok || !response.body) throw new Error("Radio relay unavailable");
    const reader = response.body.getReader();
    const frames: Uint8Array[] = [];
    let rest = new Uint8Array(0);
    let ended = false;
    const pull = (async () => {
      try {
        while (!this.abort.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          const data = concat([rest, value]);
          let offset = 0;
          for (; offset + FRAME_BYTES <= data.length; offset += FRAME_BYTES) frames.push(data.slice(offset, offset + FRAME_BYTES));
          rest = data.slice(offset);
          if (frames.length > RADIO_MAX_FRAMES) frames.splice(0, frames.length - RADIO_MAX_FRAMES);
        }
      } finally {
        ended = true;
      }
    })();
    const drain = (async () => {
      while (await this.input.next(this.abort.signal) !== null) { /* Callers do not talk to the radio. */ }
    })();
    try {
      while (!ended && frames.length < RADIO_PREBUFFER_FRAMES) await sleep(FRAME_MS, this.abort.signal);
      let next = Date.now();
      while (!(ended && !frames.length)) {
        next += FRAME_MS;
        await sleep(Math.max(0, next - Date.now()), this.abort.signal);
        this.sendAudio(frames.shift() ?? SILENCE_FRAME);
      }
      this.reason ||= "radio_stream_ended";
    } catch (error) {
      if (!this.abort.signal.aborted) throw error;
    } finally {
      await reader.cancel().catch(() => {});
      await pull.catch(() => {});
      this.input.end();
      await drain.catch(() => {});
    }
  }

  async run(raw: string, requestedProfile: string | null, shared: boolean) {
    let claimed = false;
    let reserved = false;
    let releaseBudget: (() => Promise<void>) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let hardLimit: ReturnType<typeof setTimeout> | undefined;
    let geminiConnected = false;
    let authenticated = false;
    let helpEligible = false;
    let productionSharedPhone=false;
    let sentEndCommand = false;
    let nextPreparationFactory: (()=>Promise<NextLessonPreparation|undefined>) | undefined;
    const cascadePilot = this.env.PBX_CASCADE_PILOT === "1";
    try {
      if (this.abort.signal.aborted) return;
      const initial = JSON.parse(raw);
      let profileId = requestedProfile;
      const testChannel = !!this.env.TEST_TEACHER_CHANNEL_ID && initial.token === this.env.TEST_TEACHER_CHANNEL_ID;
      if (cascadePilot && (!testChannel || shared || this.portal || profileId !== "isaac-basic")) {
        await pilotLog(this.env, "channel_mismatch", {
          token_present: typeof initial.token === "string" && initial.token.length > 0, channel_matches: testChannel,
        });
        throw new Error("Unexpected pilot channel or profile");
      }
      if (testChannel) {
        if (!cascadePilot && !secureEqual(bearer(this.authorization), this.env.TEST_TEACHER_BEARER_SECRET ?? "")) throw new Error("Invalid test-channel authentication");
        const testProfile = cascadePilot ? "isaac-basic" : this.s.studentId;
        if (shared || (profileId && profileId !== testProfile)) throw new Error("Invalid test-channel profile");
        profileId = testProfile;
      }
      if (cascadePilot) {
        if (!this.pilotMix) throw new Error("Pilot engine is unconfigured");
        this.cascadeConfig = this.pilotMix;
        this.meter.useCascade();
      }
      if (shared) {
        const start = parseStartFrame(raw, this.s.routerChannels);
        authenticated = true;
        productionSharedPhone=!cascadePilot && !testChannel && !this.portal && !this.pilotBrowser;
        if (this.rejectHiddenCaller(start.caller)) return;
        helpEligible = !this.portal && !this.pilotBrowser && !cascadePilot;
        profileId = (await this.b.loadContext(start.callId)).selected_bot;
        if (!profileId) {
          const customerId = await this.b.identifyCall(start.caller || "private", start.callId, "ivr");
          await startSchool(this.b, this.progress, this.s, start.callId, customerId);
          profileId = (await this.b.loadContext(start.callId)).selected_bot;
        }
        if (!profileId) throw new Error("No phone teacher available");
      }
      if (!profileId) {
        const bots = await this.progress.listBots();
        profileId = bots.find((bot) => bot.channel_id && bot.channel_id === initial.token)?.id ?? this.s.studentId;
      }
      const bot = await this.progress.getBot(profileId);
      if (!bot || !bot.enabled || !(this.portal ? bot.web_enabled : bot.phone_enabled)) throw new Error("Tutor unavailable");
      this.profileId = profileId;
      const channel = this.portal ? "portal" : testChannel ? this.env.TEST_TEACHER_CHANNEL_ID : shared ? this.s.routerChannels : bot.channel_id;
      let start: ReturnType<typeof parseStartFrame>;
      try {
        start = parseStartFrame(raw, channel ?? "");
      } catch (error) {
        if (cascadePilot) await pilotLog(this.env, "start_rejected", { text_frame: true });
        throw error;
      }
      if (cascadePilot) await pilotLog(this.env, "start_validated");
      authenticated = true;
      if (!this.portal && !this.pilotBrowser && this.rejectHiddenCaller(start.caller)) {
        if (cascadePilot) await pilotLog(this.env, "caller_not_visible");
        return;
      }
      if (cascadePilot && !this.pilotBrowser && !allowedPilotPhone(this.env,start.caller,CH14_OWNER_PHONE)) {
        this.reason = "pilot_caller_not_authorized";
        await pilotLog(this.env,"caller_not_authorized");
        return;
      }
      if (cascadePilot && !this.pilotBrowser && isCh14Owner(start.caller) &&
          this.env.pilotRestaurantWaiter && this.cascadeConfig) {
        const rehearsal = await schoolBlue({
          ...this.cascadeConfig, voice: "Amos", speech: "inworld", googleKey: undefined,
          restaurantRoleplay: "guided", restaurantWaiter: this.env.pilotRestaurantWaiter,
        }, this.env, async () => true);
        if (!rehearsal.blue) throw new Error("Pilot restaurant teacher voice unavailable");
        this.cascadeConfig = rehearsal;
      }
      helpEligible = !this.portal && !this.pilotBrowser && !cascadePilot && !testChannel;
      this.callerPhone = this.portal ? "" : start.caller;
      this.leaseCallId = start.callId;
      if (isCh14Bot(profileId, this.s)) {
        const radio = this.s.radioStreams[profileId];
        if (radio && isCh14Owner(this.callerPhone)) await this.relayRadio(radio);
        else this.pbx.send(JSON.stringify({ type: "hangup" }));
        return;
      }
      claimed = await this.progress.claimCall(start.callId, profileId, this.ownerId);
      if (!claimed) {
        this.reason = "call_failed";
        return;
      }
      heartbeat = setInterval(() => {
        void this.progress.renewCall(this.leaseCallId, this.ownerId).then(async (renewed) => {
          if (!renewed) this.stop("call_lease_lost");
          else if (this.safety && !this.safetyMuted && !this.abort.signal.aborted) await this.checkContentHold();
        }).catch(() => this.stop("call_lease_failed"));
      }, 5000);
      this.callId = shared ? start.callId.slice(0, 160) + "~" + randomHex(8) : start.callId;
      if (shared) {
        await this.b.linkCallSegment(start.callId, this.callId, profileId);
        const context = await this.b.loadContext(start.callId);
        this.pbxBase = typeof context.pbx_base === "string" ? context.pbx_base : null;
        await this.b.saveContext(this.callId, context);
      }
      if (this.portal) {
        this.customerId = this.portal.customerId;
        await this.b.registerWebCall(this.callId, this.customerId, profileId);
        await this.b.saveContext(this.callId, await this.b.loadContext("preferences:" + this.customerId));
      } else {
        this.customerId = await this.b.identifyCall(start.caller, this.callId, profileId);
      }
      if (bot.role === "teacher") {
        const policy = cascadePilot ? pilotContentPolicy() : contentPolicy(this.env);
        if (policy) {
          this.safety = new ContentTurn(policy);
          if (await this.checkContentHold()) return;
        }
      }
      await this.latency("session_started", this.cascadeConfig ? {
        model: this.cascadeConfig.model, voice: this.cascadeConfig.voice,
        speech_model:this.cascadeConfig.inworldModel,speech_language:this.cascadeConfig.speechLanguage, speech: this.cascadeConfig.speech==="soniox"?"Soniox":this.cascadeConfig.googleKey ? ("Google "+googleVoiceModel(this.cascadeConfig.voice)) : "Inworld",
        transcript_enabled: this.env.PBX_PILOT_CAPTURE === "1",
        ...(this.cascadeConfig.restaurantRoleplay === "guided" ? { rehearsal: "restaurant_joe" } : {}),
      } : {});
      const defaults = profileId === this.s.adultStudentId ? adultControls(this.s.storeTranscripts) : controlsFromSettings(this.s.storeTranscripts);
      this.controls = await this.progress.loadControls(profileId, defaults);
      if (cascadePilot && profileId === "isaac-basic") {
        const result = await loadPilotTeacherControls((this.env as Env & {ADMIN_DB?:D1Database}).ADMIN_DB, this.controls);
        this.controls = result.controls;
        await this.latency("pilot_teacher_prompt_source",{source:result.source,...(result.reason?{reason:result.reason}:{})}).catch(()=>{});
      }
      const callContext = await this.b.loadContext(this.callId);
      this.offerCall = !!callContext.offer_call && !this.portal;
      const adCall = callContext.entry === "ad";
      const schoolVoiceRequired = !cascadePilot && shared && !this.portal && bot.role === "teacher" &&
        callContext.primary_teacher_entry && callContext.quick_entry === "school";
      let schoolVoiceSource = "settings_binding_missing";
      let schoolTiers: SchoolVoiceSettingsEnvelope["tiers"] | undefined;
      if (schoolVoiceRequired) {
        const selected = await this.env.SCHOOL_VOICE_SETTINGS?.fetch("https://internal.invalid/settings?include_tiers=1", {
          signal: AbortSignal.timeout(1500),
        }).then(async response => {
          schoolVoiceSource = "settings_unavailable";
          if (!response.ok) return null;
          const value = await response.json<CascadeConfig | SchoolVoiceSettingsEnvelope | null>();
          if (isSchoolVoiceEnvelope(value)) schoolTiers = value.tiers;
          const config = isSchoolVoiceEnvelope(value) ? value.default : value;
          schoolVoiceSource = config ? "cascade_configured" : "no_effective_cascade";
          return config;
        }).catch(() => { schoolVoiceSource = "settings_unavailable"; return null; });
        if (selected) {
          this.cascadeConfig = { ...selected, speed: Number(this.env.SCHOOL_TEACHER_SPEED) || SCHOOL_TEACHER_SPEED };
          this.schoolCascade = true;

        }
        this.controls = { ...this.controls, store_transcripts: true };
      }
      const preparationEligible=bot.role==="teacher"&&!cascadePilot&&!testChannel&&!this.offerCall&&!this.pilotBrowser&&!this.customerId.startsWith("anonymous-");
      const courseEnabled=!(callContext.quick_entry==="school"&&callContext.mode==="free");
      this.controls = await applyLearnerControls(this.b, this.customerId, bot, this.controls, this.portal?.teacherId, this.portal ? "web" : "phone", adCall, this.cascadeConfig?.voice, preparationEligible?{mode:"consume",course:courseEnabled}:undefined);
      if(preparationEligible&&this.controls.lesson&&(this.controls.lesson.language??"en")==="en") {
        // Recompute from real completed lesson progress and then-current preferences,
        // never from a fabricated recap. This is called after the session is saved.
        nextPreparationFactory=async()=> {
          if(!this.controls)return;
          return (await applyLearnerControls(this.b,this.customerId,bot,this.controls,this.portal?.teacherId,this.portal?"web":"phone",adCall,this.cascadeConfig?.voice,{mode:"plan",course:courseEnabled})).lesson?.next_preparation;
        };
      }
      const phoneLesson = this.controls.phone_lesson ? this.controls.lesson : undefined;
      const sceneOpening = phoneLesson ? activePhoneSceneOpening(phoneLesson) : "";
      const opening = await quickOpening(this.b, this.callId, phoneLesson);
      if (this.controls.lesson && adCall) this.controls = { ...this.controls, sales: true };
      if (this.controls.lesson && !this.portal) {
        const phonePayments = paymentsConfigured(this.env) && adCall
          ? ' If asked to pay by card on the phone, let them know they can use option 3 (packages and payment) from the main menu after the lesson. Do not take card details.' : "";
        this.controls.custom_instructions += "\n" + PHONE_NUMBER_GUIDANCE + phonePayments;
      }
      if (opening) this.controls = { ...this.controls, opening_message: opening + (this.controls.lesson && !adCall ? " Follow the active SpeakCall lesson configuration for ability, mode, targets and help; it overrides generic suggestions in this greeting." : "") };
      if (bot?.role === "teacher" && !this.customerId.startsWith("anonymous-")) {
        const practice = await practiceSummary(this.env.DB, this.customerId);
        this.practiceReminders = !!practice.package && !!this.controls.lesson;
        if (this.practiceReminders) this.controls.custom_instructions += "\n" + reminderGuidance(!!practice.reminder?.active);
        const domainGuidance = this.controls.lesson ? await masteryDomainGuidance(this.env.DB, this.customerId) : null;
        this.masteryDomain = !!domainGuidance;
        if (domainGuidance) this.controls.custom_instructions += "\n" + domainGuidance;
        const streak = practice.current_streak + (practice.today.practiced ? 0 : 1);
        if (practice.package && streak >= 2 && practice.current_streak > 0) this.controls.opening_message += sceneOpening
          ? ` At a natural pause after practice starts, mention "יום ${streak} ברצף!" briefly; use gender-neutral language.`
          : ` Open briefly in natural Hebrew with "יום ${streak} ברצף!", then continue normally; use gender-neutral language.`;
      }
      if (this.abort.signal.aborted) return;
      if (this.offerCall) {
        this.controls.custom_instructions += "\n" + OFFER_GUIDANCE;
        this.controls.opening_message = OFFER_GUIDANCE;
        this.controls.summary_callback = false;
      }
      const testGift = this.offerCall && salesOfferTestPhone(this.env, this.callerPhone)
        ? await offerGift(this.b, this.env, callContext.offer_call, this.customerId, this.callId) : 0;
      const qaPhone = this.env.QA_PHONE_TRIAL_CALLER;
      const qaPhoneTrial = !!qaPhone && shared && !this.portal && bot.role === "teacher"
        && callContext.qa_phone_trial_caller === qaPhone && visiblePhone(this.callerPhone) === qaPhone;
      let allowance: Allowance = cascadePilot ? { seconds: 300, mode: "pilot" }
        : testGift ? { seconds: testGift, mode: "free" }
        : await this.b.reserveCall(this.customerId, profileId, this.callId, this.controls.max_call_minutes * 60, "voice", qaPhoneTrial,
            !this.portal && !this.pilotBrowser && !testChannel && bot.role === "teacher" ? visiblePhone(this.callerPhone) : null);
      if (this.offerCall && !allowance.seconds && ["free", "blocked"].includes(allowance.mode)) {
        const seconds = await offerGift(this.b, this.env, callContext.offer_call, this.customerId, this.callId);
        if (seconds) allowance = { seconds, mode: "free" };
      }
      this.freeTrial = allowance.mode === "free";
      this.freeFollowup = allowance.free_followup === true;
      reserved = !cascadePilot && allowance.seconds > 0;
      if (this.abort.signal.aborted) return;
      await this.latency("access_checked", { mode: allowance.mode });
      if (!allowance.seconds) {
        if (allowance.mode === "busy") {
          this.reason = "customer_busy";
          if (!this.portal && !this.disconnected) await this.queueBusyNotice().catch(() => {});
          return;
        }
        this.returnPath = allowance.extension ? this.rebase(allowance.extension) : null;
        this.reason = allowance.mode === "payment_failed" ? "payment_failed" : "access_blocked";
        return;
      }
      if (this.abort.signal.aborted) return;
      let voiceTier: "default" | "paid" | "interest" = "default";
      if (schoolVoiceRequired) {
        const requested = await schoolVoiceTierForCall(allowance.mode,{ad:adCall,offer:this.offerCall,qa:qaPhoneTrial},()=>this.b.hasPaidSchoolReservation(this.callId));
        if (requested === "paid" && !testChannel && !this.pilotBrowser) {
          this.schoolDirectKey = this.env.GEMINI_PAID_TEACHER_API_KEY?.trim() || this.env.GEMINI_API_KEY;
        }
        const selected = requested ? schoolTiers?.[requested] : null;
        if (selected && requested) {
          this.cascadeConfig = selected;
          this.schoolCascade = true;
          voiceTier = requested;
          // The exposed pilot voice catalogue is male. Keep the spoken persona
          // in sync with the selected voice without recomputing the lesson.
          const maleVoice = selected.speech === "google" ? googlePilotVoices.some(v=>v.id===selected.voice) : ["Amos","Adrian"].includes(selected.voice);
          if (maleVoice && this.controls.teacher_female) this.controls = {...this.controls,teacher_female:false,
            learner_instructions:this.controls.learner_instructions?.replace("refer to yourself in feminine Hebrew forms.","refer to yourself in masculine Hebrew forms.")};
        }
      }
      if (schoolVoiceRequired && this.cascadeConfig && allowance.mode !== "basic") {
        const selected = this.cascadeConfig = await schoolBlue(this.cascadeConfig, this.env,
          () => reserveBlue(this.env, this.leaseCallId, this.ownerId));
        if (trialEnabled(allowance.mode, phoneLesson?.language, this.env.SCHOOL_TRIAL_GEMINI === "on",
          {offer:!!this.offerCall,qa:qaPhoneTrial,test:!!testChannel || !!this.pilotBrowser,direct:!!this.schoolDirectKey})) {
          selected.model = trialModel;
          selected.trialRoute = true;
        }
        if (selected.blue && !this.offerCall && !testChannel && !this.pilotBrowser &&
            !qaPhoneTrial && visiblePhone(this.callerPhone) && !this.customerId.startsWith("anonymous-")) {
          const saved = await loadTeacherVoice(this.env.DB,this.customerId,profileId);
          if (saved) {
            selected.blue.blueVoice=saved;
            selected.blue.chosen=true;
          }
          if(this.env.SCHOOL_VOICE_OPTION==="on") {
            this.voiceOption=new VoiceOption(selected.blue,fetch,estimate=>{
              if (selected.blue) selected.blue.address = estimate;
              this.voiceWrite=this.voiceWrite.then(()=>saveVoiceEstimate(this.env.DB,this.customerId,profileId,estimate))
                .catch(()=>{console.warn("voice_estimate_not_saved");});
            });
          }
          selected.blue.onChoice=voice=>{
            void this.latency("school_voice_changed",{voice}).catch(()=>{});
            this.voiceOption?.cancel();
            this.voiceWrite=this.voiceWrite.then(()=>saveTeacherVoice(this.env.DB,this.customerId,profileId,voice))
              .catch(()=>{console.warn("teacher_voice_not_saved");});
          };
        }
        selected.schoolVad = this.env.SCHOOL_VAD === "on";
        await this.latency("school_voice_selected",{model:selected.model,voice:selected.blue?.blueVoice ?? selected.voice,tier:voiceTier,
          speech:selected.blue ? "BlueV3" : selected.speech==="soniox"?"Soniox":selected.googleKey ? "Google "+googleVoiceModel(selected.voice) : "Inworld"});
      }
      if (schoolVoiceRequired && !this.cascadeConfig && allowance.mode !== "basic") {
        this.reason = "call_failed";
        this.finalNotice = "fault";
        await this.latency("school_voice_unavailable", { source: schoolVoiceSource }).catch(() => {});
        return;
      }
      const trial = this.freeTrial && shared && !this.portal && !this.pilotBrowser && !this.offerCall
        && callContext.quick_entry === "school" && !!phoneLesson;
      if (trial) {
        this.controls = { ...this.controls, trial_phone: true };
        this.trialEnglish = trialConversation(phoneLesson?.level, this.controls.intake_pending);
        if (schoolVoiceRequired && this.schoolCascade && !testChannel && !qaPhoneTrial && visiblePhone(this.callerPhone) &&
            !this.customerId.startsWith("anonymous-") && (phoneLesson?.language ?? "en") === "en") {
          const previous = await priorTrialConversations(this.env.DB, this.customerId, this.leaseCallId).catch(() => Infinity);
          if (previous < 2) this.trialInvite = new TrialPlanInvite(paymentsConfigured(this.env),
            () => claimTrialInvite(this.env.DB, this.leaseCallId),
            () => !this.abort.signal.aborted && !this.finalSent && !this.safetyMuted && !this.privatePaymentAudio &&
              this.meteredAt !== null && this.meteredAt + this.allowanceMs - Date.now() > TRIAL_WRAP_UP_MS + 15_000);
        }
      }
      if (this.controls.lesson && shared && !this.portal && !this.offerCall && !testChannel && canCallWithLessonSummary(this.env, this.callerPhone)
        && this.controls.session_end_action === "hangup" && callContext.summary_callback_caller === await sha256Hex(normalizePhone(this.callerPhone)!)) {
        this.controls = { ...this.controls, summary_callback: true, custom_instructions: this.controls.custom_instructions + "\n" + (trial ? TRIAL_SUMMARY_ON_REQUEST : SUMMARY_CALLBACK_GUIDANCE) };
      }
      if (this.schoolCascade && this.cascadeConfig && this.env.AI && this.controls?.lesson && !this.offerCall && !this.portal && !this.pilotBrowser) {
        this.directVoiceTest = await directVoiceMode(this.env,this.customerId,visiblePhone(this.callerPhone)??"",qaPhoneTrial,shared && !!callContext.primary_teacher_entry).catch(()=>null);
        if(this.directVoiceTest) this.controls.custom_instructions += "\n" + DIRECT_VOICE_GUIDANCE;
      }
      if (shared && !testChannel && !cascadePilot && !this.portal && !this.pilotBrowser && !this.offerCall &&
          !!phoneLesson && (phoneLesson.language ?? "en") === "en" && bot.role === "teacher" &&
          (callContext.quick_entry === "school" || callContext.primary_teacher_entry)) {
        const intro = await startIntroAvailability(this.b.db, this.customerId).catch(() => ({available:false,remaining:0}));
        this.schoolFaq = schoolFaqCatalog(await this.b.list("packages").catch(() => []), paymentsConfigured(this.env), intro.available);
        this.controls.custom_instructions += "\nReal SpeakCall service questions only: quote only verified public prices, never a promotion or discount not bound to this caller. For price questions: " + schoolFaqPrompt(this.schoolFaq) + ". Monthly plans renew monthly and can be cancelled at any time; fixed-term plans are total prices, not monthly subscriptions. Do not confuse fictional English roleplay payments with the service itself. Never request payment-card details. Do not proactively quote prices.";
      }
      // Same normal lesson path for paid/free Cascade and Gemini, phone and web.
      // Exclude pilots, sales-only, translation, anonymous callers and no-mail runtimes.
      if (bot.role === "teacher" && this.controls.lesson &&
          (this.controls.lesson.language ?? "en") === "en" && !this.offerCall && !cascadePilot &&
          !testChannel && !this.pilotBrowser && allowance.mode !== "basic" && !this.customerId.startsWith("anonymous-")) {
        this.controls = {...this.controls, recap_email: !!this.env.PORTAL_EMAIL,
          custom_instructions: this.controls.custom_instructions + "\n" + (this.env.PORTAL_EMAIL ? RECAP_EMAIL_GUIDANCE : "Lesson email is unavailable in this call. Do not ask for email or claim that it was sent.")};
      }
      const history = await this.progress.lessonContext(this.customerId) + (callContext.quick_entry === "school" && callContext.mode === "free" ? "" : await this.b.lessonContext(this.customerId, profileId)) + "\n" + await runtimeContext(this.b, this.callId, !!sceneOpening, trial, this.schoolFaq).then(v=>this.controls?.recap_email !== undefined ? v.replace(AD_EMAIL_GUIDANCE,"") : v);
      const paid = allowance.mode === "paid" && await hasPaidReceipt(this.env, this.callId);
      this.artifact = await compilePrompt(this.controls, history, profileId, this.s, { customerId: this.customerId, practiceReminders: this.practiceReminders, masteryDomain: this.masteryDomain, directVoiceTest: !!this.directVoiceTest });
      if (!this.cascadeConfig || allowance.mode === "basic") releaseBudget = await acquireGeminiBudget(this.env, () => this.basicGeminiCost || this.meter.usage(this.s).estimated_cost_usd, reason => this.stopForBudget(reason), { paid });
      else if (this.env.CASCADE_BUDGET_MODE === "on") releaseBudget = await acquireCascadeBudget(this.env, () => this.meter.cascadeCosts().total, reason => this.stopForBudget(reason));
      if (this.abort.signal.aborted) return;
      if (this.controls.lesson) {
        await new LearningStore(this.env.DB).begin(this.customerId, this.callId, this.controls.lesson);
        await this.latency("learning_plan_ready", { vocabulary_targets: this.controls.lesson.vocabulary.length, grammar_targets: this.controls.lesson.grammar.length, material_rows: this.controls.lesson.material_status?.rows ?? null, material_targets: this.controls.lesson.material_status?.target_count ?? null });
      }
      this.lessonDurationMs = Math.min(allowance.seconds, this.controls.target_lesson_minutes * 60) * 1000;
      this.allowanceMs = allowance.seconds * 1000;
      hardLimit = setTimeout(() => this.stopForAllowance(), (allowance.seconds + 20) * 1000);
      if (this.controls.store_transcripts) await this.progress.savePromptSnapshot(profileId, this.callId, this.artifact);
      if (this.abort.signal.aborted) return;
      if (allowance.mode === "basic") {
        this.cascadeConfig = null;
        this.controls = { ...this.controls, model: this.s.basicTranslatorModel };
        this.meteredAt = Date.now();
        clearTimeout(hardLimit);
        hardLimit = setTimeout(() => this.stopForAllowance(), allowance.seconds * 1000);
        await this.runTasks([this.basicListen(allowance.intro ?? ""), this.pacedOutput(), this.watchdog()]);
      } else {
        if (this.abort.signal.aborted) return;
        // Keep provider selection local to the normal Cascade teaching route.
        if (this.cascadeConfig && !cascadePilot && !testChannel && !this.pilotBrowser && !this.offerCall && bot.role === "teacher") {
          const key = microsoftTranscriptionKey(this.env, "lesson");
          if (key) this.cascadeConfig = { ...this.cascadeConfig, microsoftTranscriptionKey: key };
        }
        if (!this.cascadeConfig) {
          const selected = await geminiKeyForCall(this.env, this.callId, adCall);
          this.s = { ...this.s, geminiKey: selected.key };
          await this.latency("gemini_connect_started", { tier: selected.tier });
        } else await this.latency("cascade_connect_started", {
          stt_provider: this.cascadeConfig.microsoftTranscriptionKey ? "microsoft" : "soniox",
          llm_provider: this.schoolDirectKey ? "gemini_direct" : "openrouter",
          llm_model: this.schoolDirectKey ? SCHOOL_DIRECT_MODEL : this.cascadeConfig.model,
          tuning: this.cascadeConfig.schoolVad ? navigationTuning(!!this.cascadeConfig.microsoftTranscriptionKey) : resolveTurnTuning(this.cascadeConfig.tuning),
          ...(this.cascadeConfig.schoolVad ? {vad_profile:"navigation"} : {}),
          interruption: this.cascadeConfig.interruption,
          endpoint_ms: this.cascadeConfig.schoolVad ? navigationEndpointMs : Math.max(500, this.cascadeConfig.endpointMs ?? this.controls.vad_silence_ms),
          speed: this.cascadeConfig.speed ?? 1,
          temperature: this.cascadeConfig.temperature ?? this.controls.temperature,
          language_hints: this.cascadeConfig.languages ?? this.controls.transcription_language_codes,
        });
        if (this.cascadeConfig) this.meter.useCascade(this.cascadeConfig.microsoftTranscriptionKey ? "microsoft" : "soniox");
        const ai = this.makeVoiceEngine(this.artifact.setup_message);
        this.ai = ai;
        const playback = !this.portal && bot.role === "teacher" && !this.offerCall ? this.pacedOutput(!this.pilotBrowser) : undefined;
        void playback?.catch(() => {});
        await ai.connect();
        if (this.abort.signal.aborted) return;
        if (this.portal || this.pilotBrowser) this.pbx.send(JSON.stringify({ type: "ready" }));
        this.meteredAt = Date.now();
        this.lastHuman = Date.now();
        await this.latency(this.cascadeConfig ? "cascade_connected" : "gemini_connected");
        geminiConnected = !this.cascadeConfig;
        this.sendOpening(ai, this.controls, allowance);
        await this.latency("greeting_sent");
        clearTimeout(hardLimit);
        hardLimit = setTimeout(() => this.stopForAllowance(), allowance.seconds * 1000);
        await this.runTasks([this.pbxToAi(), this.aiToOutput(), playback ?? this.pacedOutput(), this.watchdog()]);
      }
    } catch (error) {
      if (this.env.PBX_CASCADE_PILOT === "1" && !this.callId) await pilotLog(this.env, "pre_session_failure");
      if (error instanceof ContentSafetyError) {
        this.endForContent(error.reason);
        return;
      }
      if (error instanceof GeminiBudgetError) {
        this.stopForBudget(error.reason);
        return;
      }
      const unexpected = !this.reason && !this.disconnected;
      if (unexpected) {
        this.reason = "call_failed";
        if (authenticated) this.finalNotice = "fault";
        if (this.ai) this.failureStarted ??= Date.now();
      }
      if (this.profileId && this.callId && unexpected) {
        const message = (error instanceof Error ? error.message : "Unknown error").split(this.s.geminiKey).join("[redacted]");
        await this.progress.logDiagnostic(this.profileId, this.callId, "call_failed", { error_type: error instanceof Error ? error.name : "Error", message: message.slice(0, 250) });
        if (isGeminiError(error)) {
          geminiConnected = false;
          await reportGeminiOutcome(this.env, false, message);
        }
      }
    } finally {
      if (geminiConnected) void reportGeminiOutcome(this.env, !this.geminiFailure, this.geminiFailure);
      this.settling = true;
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (hardLimit !== undefined) clearTimeout(hardLimit);
      clearTimeout(this.safetyTimer);
      if (this.safetyMuted && this.safety) this.verifyCriticalTurn(this.safety.finish(false));
      this.abort.abort(new Error("session_finished"));
      this.input.end();
      this.ai?.close();
      this.voiceOption?.cancel();
      const budgetRelease = releaseBudget?.();
      await this.voiceWrite;
      let willCallWithSummary = false;
      try {
        if (!this.disconnected) {
          const systems=this.s.systems.filter(system=>!this.pbxBase || system.base===this.pbxBase);
          const speakCall=productionSharedPhone && systems.length===1 && systems[0].phone===SPEAKCALL_PHONE;
          if(this.finalNotice && !this.portal && !this.pilotBrowser) await this.playFinalNotice(this.finalNotice,speakCall);
          else if(this.finalMessage) await this.speakFinalMessage(this.finalMessage,speakCall);
        }
        if (reserved && this.meteredAt === null) await this.b.cancelCallReservation(this.callId);
        if (this.callId && this.customerId && this.controls) {
          try {
            await this.latency("ai_connection_closed", { reason: this.reason || "transport_ended", ...this.disconnectDetails });
            await this.latency("audio_queue_at_end", { ...this.audioQueueDetails(), disconnected: this.disconnected, phase: "before_drain" }).catch(() => {});
            await this.drainFinalAudio();
          } finally {
            if (reserved && this.meteredAt !== null) {
              const billed = Math.max(0, ((this.failureStarted ?? Date.now()) - this.meteredAt - this.failureGapMs) / 1000);
              await this.b.settleCall(this.callId, billed);
            }
          }
          if ((reserved && releaseBudget) || (this.cascadeConfig && this.meteredAt !== null)) {
            await this.progress.saveSession({ student_id: this.customerId, call_id: this.callId, started_at: this.startedAt, learner_turns: this.meter.learnerTurns, tutor_turns: this.meter.tutorTurns, observations: this.meter.observations, transcript: this.controls.store_transcripts ? this.meter.transcript : null, summary: this.meter.summary(), usage: this.meter.usage(this.s), model: this.cascadeConfig?.model ?? this.controls.model });
            if (this.cascadeConfig) await this.latency("cascade_usage", this.meter.cascadeCosts());
            await this.latency("session_saved");
            // Before releasing the single-customer call lease, save the actual
            // next lesson plan. The closing recap/email only reads the durable value.
            if(nextPreparationFactory && !this.safetyMuted && this.meter.learnerTurns>0 && this.meter.tutorTurns>0) {
              try {
                const prep=await nextPreparationFactory();
                await persistNextPreparation(this.env.DB,this.customerId,this.callId,prep);
              } catch { /* legacy/no usable plan: the report labels suggestions, not promises */ }
            }
          }
        }
        await budgetRelease;
        if (claimed) await this.progress.releaseCall(this.leaseCallId, this.ownerId);
        const terminalFailure = this.reason !== "hard_time_limit" && (this.finalNotice === "fault" || this.finalNotice === "overload" ||
          ["call_failed","call_lease_lost","call_lease_failed"].includes(this.reason));
        if (this.offerCall && !this.disconnected && !this.safetyMuted && !terminalFailure) this.returnPath = this.extension(SALES_EXTENSION_PATH);
        const target = this.safetyMuted || cascadePilot ? null : terminalFailure ? (helpEligible ? this.extension("/4") : null) : this.offerCall && !this.disconnected ? this.returnPath : this.finalMessage || this.reason === "customer_busy" ? null : this.returnPath || (this.controls?.session_end_action === "return_to_menu" ? (shared ? this.extension() : this.s.returnExtension) : null);
        if (terminalFailure && target && !this.disconnected && this.summaryCallbackRequested && !this.safetyMuted) {
          const phone = normalizePhone(this.callerPhone);
          if (phone) await this.b.putSetting("summary-after-help:" + this.leaseCallId, {
            caller:await sha256Hex(phone), base:this.pbxBase ?? this.s.projectPath,
            points:this.meter.lessonSummary?.points, learnerTurns:this.meter.learnerTurns,
          });
        }
        if (!this.disconnected) {
          sentEndCommand = true;
          this.pbx.send(this.portal || this.pilotBrowser ? JSON.stringify({ type: "hangup", reason: this.reason }) : target ? transferCommand(target) : JSON.stringify({ type: "hangup" }));
        }
        willCallWithSummary = !cascadePilot && this.summaryCallbackRequested && !target && !this.safetyMuted && [
          "model:task_completed", "model:caller_requested", "caller_disconnected",
          "hard_time_limit", "idle_timeout", "pbx_input_timeout", "cascade_llm_unavailable", "gemini_reconnect_exhausted",
        ].includes(this.reason);
      } catch (error) {
        // A failed accounting/diagnostic write can precede the normal transfer.
        // Keep the error visible; make at most one handoff on the still-open leg.
        if (helpEligible && !sentEndCommand && !this.disconnected && !this.safetyMuted && !this.reason.startsWith("model:")) {
          this.pbx.send(transferCommand(this.extension("/4")));
        }
        throw error;
      } finally {
        await budgetRelease;
        if (claimed) await this.progress.releaseCall(this.leaseCallId, this.ownerId).catch(() => {});
        this.output = [];
        try { this.pbx.close(1000, "session ended"); } catch { /* peer already closed */ }
        await this.safetyFollowup;
        await this.recorder?.finish(this.callId, this.profileId, this.customerId);
      }
      // Only after the phone has hung up and billing/lease settlement has completed.
      // No additional model latency or interruption in the lesson itself.
      // A delivery recommendation is separate from saved learner preferences,
      // vocabulary grades, access and the original lesson. No write for anonymous,
      // blocked or non-school calls. The next call can begin at the observed level.
      if (this.schoolCascade && !this.offerCall && !this.safetyMuted && this.controls?.lesson?.phone_curriculum && this.controls.store_transcripts &&
          this.ai instanceof CascadeLive && this.ai.observedFluent() && this.customerId && !this.customerId.startsWith("anonymous-")) {
        const verified = this.ai.fluentByDeclaration() || (!!this.cascadeConfig && await verifyInferredFluency(this.conversationEvidence.snapshot(),this.cascadeConfig.model,this.cascadeConfig.openrouterKey));
        if (verified) {
          await this.b.saveContext("english-delivery:" + this.customerId, { level: "fluent", observed_at: new Date().toISOString() }).catch(() => {});
        }
        await this.progress.logDiagnostic(this.profileId, this.callId, "english_delivery_observed", { level:"fluent", verified }).catch(() => {});
      }
      if (!cascadePilot && !this.offerCall && !this.safetyMuted && this.controls?.lesson && this.meteredAt!==null &&
          !this.customerId.startsWith("anonymous-")) {
        await saveRecapLexicalEvidence(this.env.DB,this.customerId,this.callId,this.controls.lesson,this.meter.transcript).catch(()=>{});
      }
      await this.saveConversationEvidence().catch(() => {});
      if (this.recapQueued) {
        const delivery=await flushRecapEmail(this.env.DB,this.env.PORTAL_EMAIL,this.customerId,this.callId,
          ()=>ownedLessonRecap(this.env.DB,this.customerId,this.callId),this.recapCanceled||this.safetyMuted).catch(()=> "unknown");
        await this.progress.logDiagnostic(this.profileId,this.callId,"lesson_recap_email",{delivery}).catch(()=>{});
      }
      if (willCallWithSummary) {
        const text = lessonSummaryAudioText(this.meter.lessonSummary?.points, this.meter.learnerTurns);
        const accepted = await callWithLessonSummary(this.env, this.callerPhone, this.leaseCallId,
          () => new BasicTranslator(this.env, this.s).speak(text, "he-IL", "Standard-B", false)).catch(() => false);
        await this.progress.logDiagnostic(this.profileId, this.callId, "summary_callback", { accepted }).catch(() => {});
      }
    }
  }

  private async runTasks(tasks: Promise<void>[]) {
    try { await Promise.race(tasks); }
    catch (error) {
      if (!this.abort.signal.aborted && !this.reason && isGeminiError(error)) this.geminiFailure = (error as Error).message.split(this.s.geminiKey).join("[redacted]").slice(0, 200);
      throw error;
    }
    finally {
      this.abort.abort(new Error("bridge_finished"));
      this.ai?.close();
      this.input.end();
      await Promise.allSettled(tasks);
    }
  }

  private rejectHiddenCaller(caller: string): boolean {
    if (visiblePhone(caller)) return false;
    this.reason = "hidden_caller_rejected";
    this.finalMessage = HIDDEN_CALLER_MESSAGE;
    return true;
  }

  private async latency(event: string, details: Record<string, unknown> = {}) {
    const now = Date.now();
    const previous = this.clockPrevious;
    this.clockPrevious = now;
    await this.progress.logLatency(this.profileId, this.callId, event, now - this.startedAt.getTime(), now - previous, details);
  }

  private muteForContent() {
    if (this.safetyMuted) return;
    this.safetyMuted = true;
    if (this.meteredAt !== null) this.failureStarted ??= Date.now();
    this.output = [];
    this.partial = new Uint8Array();
    this.carry = new Uint8Array();
    if (this.portal && !this.disconnected) {
      try { this.pbx.send(JSON.stringify({ type: "clear_audio" })); } catch { /* Peer closed. */ }
    }
  }

  private endForContent(reason: ContentDenial) {
    if (this.safetyMuted && this.safety) this.verifyCriticalTurn(this.safety.finish(false));
    this.muteForContent();
    this.finalMessage = contentDenialMessage(reason);
    this.reason = reason;
    this.stop(reason);
  }

  private async checkContentHold() {
    const denied = await new ContentSafetyStore(this.env.DB).denied(this.customerId);
    if (denied && !this.abort.signal.aborted) this.endForContent(denied);
    return denied;
  }

  private async blockForTutor(waitForAudio = false) {
    this.muteForContent();
    this.finalMessage = contentDenialMessage("content_blocked");
    this.reason = "content_blocked";
    try {
      await new ContentSafetyStore(this.env.DB).block(this.customerId);
    } catch {
      console.warn("Tutor safety block could not be saved");
      this.endForContent("content_suspended");
      return;
    }
    if (!waitForAudio) { this.endForContent("content_blocked"); return; }
    // Keep only this already-muted turn open briefly to verify the critical word against its audio.
    this.safetyTimer = setTimeout(() => this.endForContent("content_blocked"), 5000);
  }

  private verifyCriticalTurn(result: ReturnType<ContentTurn["finish"]>) {
    if (!result.critical.length) return;
    if (this.cascadeConfig) {
      this.safetyFollowup = this.progress.logDiagnostic(this.profileId, this.callId, "pilot_content_block", {
        matched_terms: result.critical.length,
      }).catch(() => console.warn("Pilot safety incident could not be saved"));
      return;
    }
    this.safetyFollowup = confirmCriticalIncident(this.env, result.audio, result.critical)
      .catch(() => console.warn("Tutor safety incident could not be saved"));
  }

  private async finishContentTurn(safety: ContentTurn, complete = true) {
    const result = safety.finish(complete);
    this.verifyCriticalTurn(result);
    if (result.tutor || this.safetyMuted) {
        if (!this.safetyMuted) await this.blockForTutor();
      if (!this.abort.signal.aborted) this.endForContent("content_blocked");
      return true;
    }
    if (result.learner) {
      try {
        if (await new ContentSafetyStore(this.env.DB).strike(this.customerId, crypto.randomUUID())) {
          this.endForContent("content_blocked");
          return true;
        }
      } catch {
        this.endForContent("content_suspended");
        return true;
      }
    }
    return false;
  }

  private enqueue(pcm8: Uint8Array) {
    const data = concat([this.partial, pcm8]);
    const whole = data.byteLength - data.byteLength % FRAME_BYTES;
    for (let i = 0; i < whole; i += FRAME_BYTES) this.output.push(data.slice(i, i + FRAME_BYTES));
    this.partial = data.slice(whole);
  }

  private audioQueueDetails() {
    const bytes = this.output.reduce((sum, frame) => sum + frame.byteLength, this.partial.byteLength);
    return { queued_audio_bytes: bytes, queued_audio_ms: bytes * FRAME_MS / FRAME_BYTES };
  }

  private async pbxToAi() {
    let batch: Uint8Array[] = [];
    while (!this.abort.signal.aborted) {
      const audio = await this.input.next(this.abort.signal);
      if (!audio) return;
      if (!this.firstPbx) { this.firstPbx = true; await this.latency("first_pbx_audio", { bytes: audio.byteLength }); }
      if (meanSquare(audio) >= this.controls!.idle_audio_threshold ** 2) this.lastHuman = Date.now();
      if(this.voiceOption && !this.safetyMuted && !this.privatePaymentAudio && !this.reconnecting &&
         !this.reason && this.firstSent && !this.output.length && Date.now()-this.lastTutorAudio>250 &&
         !this.salesWindowOpen && !this.pendingEmail && !this.directVoiceTest){
        for (let off=0;off+FRAME_BYTES<=audio.byteLength;off+=FRAME_BYTES)
          this.voiceOption.listen(audio.subarray(off,off+FRAME_BYTES),this.abort.signal);
      }
      batch.push(audio);
      if (batch.length < this.controls!.input_batch_frames) continue;
      const pcm = upsample8kTo16k(concat(batch));
      this.meter.inputAudioBytes += pcm.byteLength;
      batch = [];
      if (this.reconnecting) await this.reconnecting;
      if (!this.abort.signal.aborted && !this.reason && !this.safetyMuted && !this.privatePaymentAudio) {
        try { this.ai!.sendAudio(pcm); } catch { this.ai?.close(); }
      }
    }
  }

  private async aiToOutput() {
    while (!this.abort.signal.aborted) {
      const event = await this.ai!.next();
      if (this.abort.signal.aborted) return;
      if (event.type === "closed") {
        if (this.cascadeConfig && event.reason) await this.latency("cascade_provider_closed", { reason: event.reason }).catch(() => {});
        if (this.safetyMuted) { this.endForContent("content_blocked"); return; }
        this.safety?.interrupt();
        this.reconnecting = this.reconnectGemini();
        await this.reconnecting;
        this.reconnecting = null;
        if (this.reason || this.abort.signal.aborted) return;
        continue;
      }
      if (event.type === "cascade_rate_limited") {
        await this.latency("cascade_openrouter_429", { attempt: event.attempt, upstream_reported: event.upstreamReported }).catch(() => {});
      } else if (event.type === "cascade_llm_diagnostic") {
        await this.latency("cascade_llm_diagnostic", {
          attempt: event.attempt, kind: event.kind, http_status: event.httpStatus,
          provider_code: event.providerCode, step: event.step, learning_continuation: event.learningContinuation,
        }).catch(() => {});
      } else if (event.type === "cascade_learning_continuation") {
        await this.latency("cascade_learning_continuation", {
          tool: "report_learning_batch", format: "plain_spoken",
        }).catch(() => {});
      } else if (event.type === "cascade_llm_unavailable") {
        if (this.safetyMuted) { this.endForContent("content_blocked"); return; }
        this.failureStarted ??= event.since;
        this.output = [];
        this.partial = new Uint8Array();
        this.finalNotice = "fault";
        this.stop("cascade_llm_unavailable");
        return;
      } else if (event.type === "cascade_unavailable") {
        this.cascadeUnavailable = true;
        this.quickIntroUnavailable ||= !this.tutorAudioReceived;
        this.failureStarted ??= event.since;
      } else if (event.type === "lesson_coach") {
        await this.latency("lesson_coach_turn", event.details).catch(() => {});
      } else if (event.type === "school_scope_redirect") {
        await this.latency("school_scope_redirect", { direction:event.direction, topic:event.topic }).catch(()=>{});
      } else if (event.type === "lesson_coach_semantic") {
        await this.latency("lesson_coach_semantic", event.details).catch(() => {});
      } else if (event.type === "pilot_interruption") {
        await this.latency("pilot_interruption_" + event.phase, { elapsed_ms: event.elapsed_ms }).catch(() => {});
      } else if (this.cascadeConfig && (event.type === "voice_activity" || event.type === "interim_transcript")) {
        // An incidental transcript can have a start but no matching end. Defer
        // silence checks on recent recognition without keeping the call alive.
        this.lastSpeechActivity = Date.now();
        if (event.type === "voice_activity" && event.activity === "end") this.pilotTurnEndedAt = this.lastSpeechActivity;
      } else if (event.type === "audio") {
        this.safety?.tutorAudio(event.pcm24k);
        if (this.safetyMuted) continue;
        if (this.cascadeUnavailable && this.failureStarted !== null && event.pcm24k.byteLength && !event.notice) {
          this.failureGapMs += Date.now() - this.failureStarted;
          this.failureStarted = null;
          this.cascadeUnavailable = false;
        }
        if (event.pcm24k.byteLength) this.tutorAudioReceived = true;
        if (this.controls?.recap_email) this.recapTutorAudio ||= event.pcm24k.byteLength>0;
        if (this.pendingEmail?.phase === "readback") this.pendingEmail.audio ||= event.pcm24k.byteLength > 0;
        if (!this.firstAudio) { this.firstAudio = true; await this.latency("first_gemini_audio", { tutor_turn: this.meter.tutorTurns + 1 }); }
        this.meter.outputAudioBytes += event.pcm24k.byteLength;
        const [pcm, carry] = downsample24kTo8k(event.pcm24k, this.carry);
        this.carry = carry;
        this.enqueue(pcm);
      } else if (event.type === "interrupted") {
        if (this.safetyMuted) { this.endForContent("content_blocked"); return; }
        this.safety?.interrupt();
        const queued = this.audioQueueDetails();
        this.pendingEmail = null;
        this.recapTutorSpeech = ""; this.recapTutorAudio = false;
        this.reminderSpeech = "";
        this.output = [];
        this.partial = new Uint8Array();
        this.carry = new Uint8Array();
        let clearSent = false;
        if (this.cascadeConfig?.interruption === "adaptive_clear" && !this.disconnected) {
          try {
            this.pbx.send(JSON.stringify({ type: "clear_audio" }));
            clearSent = true;
          } catch { /* Peer disconnected. */ }
        }
        if (this.ai instanceof CascadeLive) {
          this.ai.acknowledgeInterrupt();
          if (this.schoolCascade && !this.firstSent) {
            // The connecting clip is not a tutor turn. The opening generation
            // may have been cancelled before any tutor frame reached the phone.
            this.openingInterrupted = true;
            this.lastSpeechActivity = Date.now();
          }
        }
        await this.latency("tutor_interrupted", this.cascadeConfig ? { ...queued, clear_sent: clearSent, candidate_ms: event.pause_ms ?? null, cause: event.cause } : queued);
      } else if (event.type === "transcript") {
        if (this.safety?.transcript(event.role, event.rawText ?? event.text, event.finished) && !this.safetyMuted) {
          await this.blockForTutor(this.safety.criticalCandidate(event.finished));
        }
        if (this.cascadeConfig && this.env.PBX_PILOT_CAPTURE === "1" && event.role === "tutor") {
          if (!this.safetyMuted) {
            this.pilotTranscriptChunk += event.text;
            if (event.finished || /[.!?…]\s*$/.test(this.pilotTranscriptChunk) || this.pilotTranscriptChunk.length >= 120) {
              const chunk = this.pilotTranscriptChunk;
              this.pilotTranscriptChunk = "";
              await this.progress.logTurn(this.profileId, this.callId, "output", chunk, {}, true).catch(() => {});
            }
          } else this.pilotTranscriptChunk = "";
        }
        if (!this.safetyMuted && this.controls?.phone_lesson && (event.text || event.rawText || event.finished)) {
          this.learnerNameTurns.push(event);
          if (this.learnerNameTurns.length > 30) this.learnerNameTurns.shift();
          if (this.schoolCascade && event.role === "learner" && event.finished) await this.persistLearnerName(undefined, true);
        }
        if (!this.safetyMuted && this.schoolCascade && this.controls?.store_transcripts && this.controls.lesson?.phone_curriculum) this.conversationEvidence.observe(event);
        if (this.safetyMuted || !event.text) continue;
        const pending = this.pendingEmail;
        if (pending) {
          const expected = pending.phase === "readback" ? "tutor" : "learner";
          const text = event.rawText ?? event.text;
          if (event.role === expected && pending.text.length + text.length <= 1024) pending.text += text;
          else this.pendingEmail = null;
        }
        if (this.controls?.recap_email) {
          const text=event.rawText??event.text;
          if(event.role==="learner") {
            this.recapLearnerSpeech=(this.recapLearnerSpeech+text).slice(-1024);
            if(this.recapQueued && /אל תשלח|בטל.*(?:מייל|סיכום)|בלי מייל|don['’]t (?:email|send)|cancel.*(?:email|recap)/i.test(this.recapLearnerSpeech)) this.recapCanceled=true;
          } else this.recapTutorSpeech=(this.recapTutorSpeech+text).slice(-1024);
        }
        this.meter.transcript.push({ role: event.role, text: event.text });
        if (this.cascadeConfig && this.env.PBX_PILOT_CAPTURE === "1") {
          if (event.role === "learner") await this.progress.logTurn(this.profileId, this.callId, "input", event.text).catch(() => {});
        } else if (this.controls?.store_transcripts) {
          await this.progress.logTurn(this.profileId, this.callId, event.role === "learner" ? "input" : "output", event.text);
        }
        if (event.role === "learner") {
          if (this.practiceReminders) this.reminderSpeech = (this.reminderSpeech + " " + (event.rawText ?? event.text)).trim().slice(-512);
          if (this.controls?.summary_callback) {
            this.summaryCallbackSpeech = (this.summaryCallbackSpeech + (event.rawText ?? event.text)).slice(-512);
            if (revokesSummaryCall(this.summaryCallbackSpeech)) this.summaryCallbackRequested = false;
          }
          this.lastHuman = Date.now();
          if (!this.learnerSeen) this.meter.learnerTurns++;
          this.learnerSeen = true;
        }
      } else if (event.type === "turn_complete") {
        if (this.safety && await this.finishContentTurn(this.safety)) return;
        // Cascade speech often ends with a sub-frame tail. Pad it now, otherwise
        // it stays in partial forever and the next genuinely heard answer is
        // incorrectly rejected by the lesson observer's playback gate.
        if (this.cascadeConfig && this.partial.length) this.enqueue(new Uint8Array(FRAME_BYTES - this.partial.length));
        this.summaryCallbackSpeech = "";
        this.reminderSpeech = "";
        const pending = this.pendingEmail;
        // Gemini can finish a tool-only turn before speaking the read-back.
        if (pending?.phase !== "readback" || pending.audio || pending.text) {
          this.pendingEmail = pending?.phase === "readback" && pending.audio && matchesEmailReadBack(pending.text, pending.email)
            ? { ...pending, phase: "answer", text: "" } : null;
        }
        if(this.controls?.recap_email) {
          this.updateRecapRequest();
          if(this.recapTutorAudio && isRecapOffer(this.recapTutorSpeech)) {
            this.recapOfferHeard=true; this.recapOfferPrompted=true;
            this.ai?.addContext?.("APPLICATION NOTE: the optional recap email has been offered. Never repeat the offer. Wait for a clear learner answer, or continue practicing.");
          } else if(this.recapTutorSpeech.trim() && this.recapOfferHeard && !this.recapOfferAnswered) {
            // An intervening teacher question makes a subsequent generic yes
            // ambiguous. Only a fresh direct educational request can qualify.
            this.recapOfferAnswered=true;
          }
          this.recapLearnerSpeech=""; this.recapTutorSpeech=""; this.recapTutorAudio=false;
          if(!this.recapOfferPrompted && !this.recapRequested && this.meter.learnerTurns>=2 &&
              !this.closingSent && !this.finalSent && this.meteredAt!==null &&
              this.meteredAt+this.allowanceMs-Date.now()>35000) {
            this.recapOfferPrompted=true;
            this.ai?.addContext?.('APPLICATION NOTE: at the next natural pause after meaningful English practice, offer the optional lesson recap email once, in exactly this standalone sentence: "'+RECAP_OFFER+'" Wait for the learner. Do not interrupt practice, repeat the offer or extend the ending.');
          }
        }
        this.meter.tutorTurns++;
        this.learnerSeen = false;
        this.firstAudio = false;
        await this.latency("tutor_turn_complete", { tutor_turn: this.meter.tutorTurns, ...this.audioQueueDetails() });
        if (this.controls?.lesson) {
          await new LearningStore(this.env.DB).exposures(this.customerId, this.callId, this.controls.lesson.vocabulary, this.meter.transcript.filter(t => t.role === "tutor").map(t => t.text).join(" "));
        }
      } else if (event.type === "microsoft_transcription") {
        await this.latency("microsoft_transcription", { elapsed_ms: event.elapsed_ms, has_speech: event.has_speech }).catch(() => {});
      } else if (event.type === "usage") {
        this.meter.recordUsage(event.usage);
        if (this.cascadeConfig && typeof event.usage.cascade_input_tokens === "number") {
          const totals = this.meter.usage(this.s);
          await this.latency("pilot_usage", {
            ...this.meter.cascadeCosts(), input: totals.input_text_tokens, output: totals.output_text_tokens,
          }).catch(() => {});
        } else if (!this.cascadeConfig && this.controls?.store_transcripts && Date.now() - this.crmUsageLoggedAt >= 3000) {
          this.crmUsageLoggedAt = Date.now();
          const totals = this.meter.usage(this.s);
          await this.latency("crm_usage", { input: totals.input_text_tokens + totals.input_audio_tokens,
            output: totals.output_text_tokens + totals.output_audio_tokens, total: totals.estimated_cost_usd }).catch(() => {});
        }
      } else if (event.type === "tool_call") {
        if (this.safetyMuted) continue;
        for (const call of event.calls) {
          const result = await this.recordTool(call);
          const saved = typeof result === "boolean" ? result : result.saved;
          if (this.cascadeConfig) await this.latency("pilot_tool", { name: call.name, saved }).catch(() => {});
          if (call.name === "end_session" && saved && this.safety && await this.finishContentTurn(this.safety, false)) return;
          this.ai!.submitToolResult(call, saved, call.name === "prepare_email" ? {
            prepared: saved,
            next_step: saved ? "Read back the email and wait. After the caller confirms, call save_email." : "Ask the caller to clarify the address.",
          } : call.name === "prepare_recap_email" ? {prepared:saved,next_step:saved?"Read back the exact address and wait for separate explicit confirmation.":"Do not ask for an address without consent; if consent exists, clarify the address."}
            : call.name === "confirm_recap_email" ? {queued:saved,sent:false,next_step:saved?"Say address confirmed and that the request is recorded for after the call, not sent.":"Do not claim queued or sent; clarify if needed."}
            : typeof result === "boolean" ? undefined : result);
          if (call.name === "end_session" && saved) return;
        }
      } else if (event.type === "go_away") {
        if (this.safetyMuted) { this.endForContent("content_blocked"); return; }
        this.safety?.interrupt();
        this.reconnecting = this.reconnectGemini(true);
        await this.reconnecting;
        this.reconnecting = null;
        if (this.reason || this.abort.signal.aborted) return;
      }
    }
  }

  private sendOpening(ai: GeminiLive | CascadeLive, controls: TutorControls, allowance: Allowance) {
    const note = !controls.trial_phone && (allowance.mode === "free" || allowance.seconds <= 360)
      ? "APPLICATION NOTE: this call is limited to about " + Math.round(allowance.seconds / 60) + " minutes (" + (allowance.mode === "free" ? "free trial call" : "per-call limit of the learner's plan") + "). " + (controls.lesson ? "Do not announce this in the opening; answer briefly if asked." : "Mention this once, briefly and warmly in Hebrew, early in the call.")
      : null;
    if (note && this.cascadeConfig) ai.addContext(note);
    ai.startGreeting(controls.opening_message);
    if (note && !this.cascadeConfig) ai.addContext(note);
  }

  private async saveConversationEvidence() {
    const plan = this.controls?.lesson, config = this.cascadeConfig;
    if (!plan?.phone_curriculum || !this.controls?.store_transcripts || !config || !this.schoolCascade || this.offerCall || this.meteredAt === null ||
      this.safetyMuted || !this.customerId || this.customerId.startsWith("anonymous-")) return;
    const turns = this.conversationEvidence.snapshot();
    if (!turns.some(t=>t.role==="learner")) return;
    // Selected personal material is separate from general curriculum; never transfer
    // a word/meaning across material IDs or grant access to restricted targets.
    let eligible;
    if (plan.material_status) {
      const material = MaterialSchema.safeParse(await this.b.record(materialsKind(this.customerId), plan.material_status.id));
      eligible = material.success ? await materialTargets({id:plan.material_status.id,words:material.data.words}) : plan.vocabulary;
    } else {
      const paid = await this.b.hasPaidAccess(this.customerId);
      eligible = paid ? vocabularyCatalog : vocabularyCatalog.filter(t=>!isProVocabularySelection(t.domain,t.level));
    }
    const store = new LearningStore(this.env.DB);
    const known = new Map((await store.stats(this.customerId)).map(r=>[r.target_id,r]));
    const scored = await store.scoredVocabularyIds(this.customerId,this.callId);
    eligible = eligible.filter(t => allowedSchoolTarget(t) && !scored.has(t.id) &&
      (!masteredKnowledge(known.get(t.id)) || reviewDue({...known.get(t.id),last_exposed:undefined},Date.now())));
    const candidates = conversationCandidates(turns,eligible,new Set(plan.vocabulary.map(t=>t.id)));
    if (!candidates.length) return;
    const result = await assessConversationEvidence(candidates,config.model,config.openrouterKey);
    const saved = result ? await store.recordConversationEvidence(this.customerId,this.callId,result.approved,eligible) : 0;
    await this.progress.logDiagnostic(this.profileId,this.callId,"learning_conversation_evidence",{
      candidates:candidates.length, approved:result?.approved.length??0, saved, available:!!result, cost_usd:result?.cost??null,
    }).catch(()=>{});
  }

  private lessonCoachMode(configured = coachMode(this.env.LESSON_COACH_MODE)) {
    return configured ?? (this.schoolCascade && this.controls?.phone_lesson ? SCHOOL_TEACHER_COACH_MODE : LEGACY_SCHOOL_TEACHER_COACH_MODE);
  }

  private makeVoiceEngine(setup: Record<string, unknown>) {
    if (!this.cascadeConfig) return new GeminiLive(this.s.geminiLiveUrl, this.s.geminiKey, setup);
    const configuredMode = coachMode(this.env.LESSON_COACH_MODE);
    const mode = this.lessonCoachMode(configuredMode);
    const plan = this.controls?.lesson;
    const guardImitation = !!(this.schoolCascade && this.controls?.phone_lesson && plan && activePhoneSceneOpening(plan));
    const adSchoolLesson = this.schoolCascade && this.controls?.phone_lesson;
    // The ad's school lesson uses the coach; standalone purchase flows do not.
    const coach = (mode || guardImitation) && plan && (!this.controls?.sales || adSchoolLesson) && !this.offerCall
      ? new TranscriptCoach(plan, mode ?? "imitation", guardImitation, this.controls?.trial_phone, this.controls?.intake_pending) : undefined;
    // Sending another transcript excerpt to a separate assessor is explicitly opt-in,
    // and never done when the learner has disabled transcript storage.
    const semanticMode = coachMode(this.env.LESSON_COACH_SEMANTIC_MODE);
    const model = this.env.LESSON_COACH_SEMANTIC_MODEL?.trim();
    const semantic = configuredMode && coach && this.controls?.store_transcripts && semanticMode && model
      ? { model, mode: mode === "active" ? semanticMode : "shadow" as const } : undefined;
    const ai = this.env.AI;
    const schoolDirectKey = this.schoolDirectKey;
    const fallback = this.env.PBX_CASCADE_PILOT === "1" ? undefined : {
      directReply: schoolDirectKey ? (input: Parameters<typeof schoolDirectGeminiReply>[2], signal: AbortSignal) =>
        schoolDirectGeminiReply(this.env, schoolDirectKey, input, signal, fetch) : undefined,
      reply: !this.portal && !this.pilotBrowser ? (input: Record<string, unknown>, signal: AbortSignal) => {
        if (!ai) throw new Error("workers_ai_unavailable");
        return workersAiReply(ai, input, signal);
      } : undefined,
      transcribe: ai ? (pcm: Uint8Array, signal: AbortSignal) => whisperTurn(ai, pcm, signal) : undefined,
      speak: this.env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON
        ? (text: string, signal: AbortSignal, voice?: string) => googleFallbackSpeech(this.env, text, signal, this.cascadeConfig?.speed, voice) : undefined,
      report: (provider: string, reason: string) => {
        void this.latency("cascade_speech_recovery", { provider, reason }).catch(() => {});
      },
    };
    return new CascadeLive(this.cascadeConfig, setup, undefined, coach, () => !this.safetyMuted && this.output.length === 0 && this.partial.byteLength === 0, semantic, fallback,
      this.schoolCascade && !this.offerCall && this.controls?.phone_lesson && plan && (plan.language??"en")==="en" ? {level:plan.level, trialInvite:this.trialInvite, trial:this.controls.trial_phone === true} : undefined, this.schoolFaq,
      () => this.safetyMuted || this.partial.byteLength ? Infinity : this.output.length * FRAME_MS);
  }

  private async reconnectGemini(preservePlayback = false) {
    this.pendingEmail = null;
    this.summaryCallbackSpeech = "";
    this.reminderSpeech = "";
    this.failureStarted ??= Date.now();
    const previousLesson = this.ai instanceof CascadeLive && (this.controls?.trial_phone || (this.schoolCascade && this.controls?.sales)) ? this.ai : undefined;
    const handle = this.ai?.resumeHandle;
    this.ai?.close();
    if (!preservePlayback) {
      this.output = [];
      this.partial = new Uint8Array();
      this.carry = new Uint8Array();
    }
    while (!this.abort.signal.aborted && this.reconnectAttempts < 2 && this.artifact) {
      const attempt = ++this.reconnectAttempts;
      const setup = structuredClone(this.artifact.setup_message) as { setup: Record<string, unknown> };
      setup.setup.sessionResumption = handle ? { handle } : {};
      const replacement = this.makeVoiceEngine(setup);
      this.ai = replacement;
      try {
        if (previousLesson && replacement instanceof CascadeLive) replacement.restoreConversation(previousLesson);
        await replacement.connect(5000);
        if (this.abort.signal.aborted) { replacement.close(); return; }
        if (this.controls?.trial_phone && this.finalSent) {
          replacement.prompt(TRIAL_WRAP_UP);
        } else if (previousLesson && replacement instanceof CascadeLive) {
          const intake = this.controls?.intake_pending ? "Do not restart intake. If a required detail is still missing, continue from the current question without repeating any name question." : "Intake is complete: do not ask for name, level or goal again.";
          replacement.prompt("APPLICATION RECOVERY: The same phone call and lesson are still in progress. Do not greet, start a new lesson, say the last lesson ended, repeat any summary offer or claim a new result. " + intake + " Continue from the interrupted point with the same scene and targets; honor any pending application tool result, previous learner choice and the existing ending policy.");
        } else if (!handle) replacement.startGreeting("Continue the interrupted lesson without repeating the greeting. Recent conversation: " + JSON.stringify(this.meter.transcript.slice(-20)));
        if (!this.cascadeUnavailable) {
          this.failureGapMs += Date.now() - this.failureStarted!;
          this.failureStarted = null;
        }
        this.lastGeminiError = "";
        this.lastHuman = Date.now();
        await this.progress.logDiagnostic(this.profileId, this.callId, "gemini_reconnected", { attempt, resumed: !!handle }).catch(() => {});
        return;
      } catch (error) {
        replacement.close();
        this.lastGeminiError = (error instanceof Error ? error.message : "").split(this.s.geminiKey).join("[redacted]").slice(0, 150);
        await this.progress.logDiagnostic(this.profileId, this.callId, "gemini_reconnect_failed", { attempt }).catch(() => {});
      }
    }
    if (this.abort.signal.aborted) return;
    this.reason = "gemini_reconnect_exhausted";
    this.geminiFailure = "Gemini reconnect exhausted: " + this.lastGeminiError;
    if (!this.portal && !this.pilotBrowser) this.finalNotice = "fault";
    await this.progress.logDiagnostic(this.profileId, this.callId, this.reason, { attempts: this.reconnectAttempts }).catch(() => {});
  }

  private async speakFinalMessage(text: string, speakCall=false) {
    try {
      if(speakCall){
        const fixed=await fixedDenialWav(text,this.env,this.s);
        if(fixed){await this.playFinalAudio(wavToPcm(fixed));return;}
      }
      let pcm: Uint8Array;
      if (this.cascadeConfig) {
        try {
          const notice = await synthesizeCascadeNotice(this.cascadeConfig, text);
          [pcm] = downsample24kTo8k(notice.pcm24k);
          this.meter.recordUsage({ cascade_tts_usd: notice.cost });
        } catch {
          // The conversation TTS might be the failing provider; try independent Cloud TTS.
          pcm = await new BasicTranslator(this.env, this.s).speak(text, "he-IL");
        }
      } else pcm = await new BasicTranslator(this.env, this.s).speak(text, "he-IL");
      await this.playFinalAudio(pcm);
    } catch {
      if (this.callId) await this.progress.logDiagnostic(this.profileId, this.callId, "failure_prompt_failed").catch(() => {});
    }
  }

  private async playFinalNotice(notice: PhoneNotice, speakCall=false) {
    try {
      const pcm=speakCall?wavToPcm(await fixedTerminalWav(notice,this.env,this.s)):noticePcm(notice);
      await this.playFinalAudio(pcm);
    } catch {
      if (this.callId) await this.progress.logDiagnostic(this.profileId, this.callId, "failure_prompt_failed").catch(() => {});
    }
  }

  private async playFinalAudio(pcm: Uint8Array) {
    if (!pcm.length) throw new Error("empty_final_notice");
    for (let offset = 0; offset < pcm.length && !this.disconnected; offset += FRAME_BYTES) {
      const frame = new Uint8Array(FRAME_BYTES);
      frame.set(pcm.subarray(offset, offset + FRAME_BYTES));
      this.sendAudio(frame);
      await sleep(FRAME_MS);
    }
    if (!this.disconnected) await sleep(200);
  }

  private async persistLearnerName(proposed: unknown, fromTranscript = false) {
    const saved = await saveLearnerName(this.b, this.customerId, proposed, this.learnerNameTurns, fromTranscript).catch(() => false);
    if (saved) this.ai?.addContext("APPLICATION NOTE: the learner explicitly provided their actual first name and it was saved. Use it naturally; do not ask for it again.");
    if (saved || !fromTranscript) await this.progress.logDiagnostic(this.profileId, this.callId, "learner_name_saved", { saved }).catch(() => {});
    return saved;
  }

  private latestLearnerSpeech() {
    const turns=this.meter.transcript;
    const out:string[]=[];
    for(let i=turns.length-1;i>=0;i--){
      const t=turns[i];if(t.role==="tutor"&&out.length)break;
      if(t.role==="learner")out.unshift(t.text);
    }
    return out.join(" ").slice(-1000);
  }

  private async capturePaymentSpeech(prompt:string,signal:AbortSignal):Promise<string|null>{
    const queue=this.privatePaymentAudio,config=this.cascadeConfig,ai=this.env.AI;
    if(!queue||!config||!ai||signal.aborted)return null;
    // Only fixed prompts (or masked four-digit suffix) go to TTS. The captured
    // utterance is never sent to the conversational model or telemetry.
    const notice=await synthesizeCascadeNotice(config,prompt);
    this.meter.recordUsage({cascade_tts_usd:notice.cost});
    const [pcm]=downsample24kTo8k(notice.pcm24k,new Uint8Array(0));
    this.enqueue(pcm);
    if(this.partial.length){const tail=new Uint8Array(FRAME_BYTES);tail.set(this.partial);this.partial=new Uint8Array();this.output.push(tail);}
    const playbackDeadline=Date.now()+Math.ceil(pcm.length/16)+8000;
    while(this.output.length&&Date.now()<playbackDeadline&&!signal.aborted)await sleep(40,signal);
    if(this.output.length||signal.aborted)return null;
    await sleep(300,signal);
    queue.discard(x=>{x.fill(0);return true;});
    const captureSignal=AbortSignal.any([signal,AbortSignal.timeout(18000)]);
    const frames:Uint8Array[]=[];
    let speaking=false,silentMs=0,heardMs=0,bytes=0;
    try {
      while(!captureSignal.aborted){
        const chunk=await queue.next(captureSignal);if(!chunk)break;
        const ms=chunk.byteLength/16,active=meanSquare(chunk)>=180*180;
        if(active){speaking=true;silentMs=0;heardMs+=ms;}
        else if(speaking)silentMs+=ms;
        if(speaking){frames.push(chunk);bytes+=chunk.byteLength;}else chunk.fill(0);
        if(speaking&&(silentMs>=850||heardMs>=14500||bytes>520000))break;
      }
    }catch{/* bounded capture ends */}
    if(!speaking||heardMs<100||signal.aborted){for(const f of frames)f.fill(0);return null;}
    const pcm16=upsample8kTo16k(concat(frames));
    try { return await whisperTurn(ai,pcm16,signal); }
    finally { pcm16.fill(0);for(const f of frames)f.fill(0);queue.discard(x=>{x.fill(0);return true;}); }
  }

  private async handleDirectVoiceTest():Promise<VoicePaymentResult>{
    const fail={saved:false,status:"unavailable" as const};
    if(!this.directVoiceTest||this.directVoiceAttempted||this.finalSent||this.safetyMuted||!explicitDirectTestRequest(this.latestLearnerSpeech()))return fail;
    const remaining=this.meteredAt!==null?this.allowanceMs-(Date.now()-this.meteredAt):0;
    if(remaining<(this.directVoiceTest==="live"?110000:35000))return fail;
    this.directVoiceAttempted=true;
    this.privatePaymentAudio=new AsyncQueue<Uint8Array>(x=>x.byteLength);
    this.input.discard(()=>true);
    try {
      // Always finish before the exceptional tool timeout; a charge that already
      // crossed the provider boundary remains pending if the call disconnects.
      const signal=AbortSignal.any([this.abort.signal,AbortSignal.timeout(this.directVoiceTest==="live"?95000:30000)]);
      return await runDirectVoicePayment(this.env,this.customerId,this.directVoiceTest,prompt=>this.capturePaymentSpeech(prompt,signal),signal);
    }finally{
      this.privatePaymentAudio?.discard(x=>{x.fill(0);return true;});
      this.privatePaymentAudio?.end();this.privatePaymentAudio=null;
      this.lastHuman=Date.now();
    }
  }

  private updateRecapRequest() {
    const speech=this.recapLearnerSpeech;
    if(!speech.trim() || this.recapQueued)return;
    if(directRecapEmailRequest(speech)) { this.recapRequested=true; this.recapOfferAnswered=true; return; }
    if(this.recapOfferHeard && !this.recapOfferAnswered) {
      this.recapOfferAnswered=true;
      if(recapOfferConsent(speech))this.recapRequested=true;
    }
    if(this.recapRequested && recapRefusal(speech) && !this.pendingEmail) this.recapRequested=false;
  }

  private async recordTool(call: ToolCall): Promise<SalesToolResult | VoicePaymentResult | { saved: false; reason: "confirmation_required"; next_step: string } | { saved: boolean; omitted_vocabulary_ids: string[]; reason: "assisted_only" }> {
    const args = call.args ?? {};
    if (call.name === "direct_payment_test") return this.handleDirectVoiceTest();
    if (call.name === "save_mastery_domain") {
      if (!this.masteryDomain || !this.controls?.lesson) return false;
      const saved = await saveMasteryDomain(this.env.DB, this.customerId, args.domain).catch(() => false);
      if (saved) {
        this.masteryDomain = false;
        this.ai?.addContext("APPLICATION NOTE: the chosen Master vocabulary domain is saved. Continue the lesson; do not ask again.");
      }
      return saved;
    }
    if (call.name === "save_practice_reminder") {
      if (!this.practiceReminders || !this.controls?.lesson) return false;
      const saved = await savePracticeReminder(this.env.DB, this.customerId, this.reminderSpeech).catch(() => false);
      if (saved) {
        this.reminderSpeech = "";
        this.ai?.addContext("APPLICATION NOTE: reminder preference saved from the learner's answer. Do not ask about reminders again in this call unless the learner requests a change.");
      }
      return saved;
    }
    if (call.name === "request_summary_callback") {
      if (!this.controls?.summary_callback || !canCallWithLessonSummary(this.env, this.callerPhone)) return false;
      if (this.summaryCallbackRequested) return true;
      if (!hasEligibleSummaryCallResponse(this.summaryCallbackSpeech)) return false;
      this.summaryCallbackRequested = true;
      return true;
    }
    if (call.name === "start_ad_practice") {
      if (!this.controls?.sales || this.controls.intake_pending || !this.learnerSeen) return false;
      this.practiceStarted ??= { at: Date.now(), failureGapMs: this.failureGapMs };
      return true;
    }
    if (call.name === "report_learning_batch") {
      if (!this.controls?.lesson) return false;
      try {
        const batch = validateLearningBatch(args,this.controls.lesson);
        if (!batch) return false;
        const guarded = this.ai instanceof CascadeLive && this.lessonCoachMode() === "active";
        const assisted = new Set(guarded && this.ai instanceof CascadeLive ? this.ai.knownAssistedOnlyTargets() : []);
        const imitation = new Set(this.ai instanceof CascadeLive ? this.ai.knownImitationOnlyTargets() : []);
        const unheard = new Set(guarded && this.ai instanceof CascadeLive ? this.ai.unheardTargets() : []);
        const omitted = batch.vocabulary.filter(v=>imitation.has(v.word_id) || (v.score === 100 && (assisted.has(v.word_id) || unheard.has(v.word_id)))).map(v=>v.word_id);
        const remaining = {...batch,vocabulary:batch.vocabulary.filter(v=>!omitted.includes(v.word_id))};
        // Never assign a zero for missing independent evidence, or suppress an ambiguous
        // contextual response. Explicitly supported repetition alone cannot prove 100.
        const saved = omitted.length && !remaining.vocabulary.length && !remaining.grammar.length ? false
          : await new LearningStore(this.env.DB).record(this.customerId, this.callId, remaining);
        if (omitted.length) {
          await this.latency("lesson_coach_score_check", { repetition_only_100: batch.vocabulary.filter(v=>v.score === 100 && (imitation.has(v.word_id)||assisted.has(v.word_id))).length, unheard_100: batch.vocabulary.filter(v=>v.score===100&&unheard.has(v.word_id)).length, omitted: omitted.length }).catch(() => {});
          this.ai?.addContext("APPLICATION NOTE: the application omitted scores where the observed evidence was supplied repetition only or the exact word was not observed. Do not praise or score mere imitation, or tell the learner that this proves failure. Continue naturally; seek independent recall later rather than re-submitting the same grade.");
          return {saved,omitted_vocabulary_ids:omitted,reason:"assisted_only"};
        }
        await this.progress.logDiagnostic(this.profileId, this.callId, "learning_batch_result", { saved, vocabulary_count: Array.isArray(args.vocabulary) ? args.vocabulary.length : null, grammar_count: Array.isArray(args.grammar) ? args.grammar.length : null }).catch(() => {});
        return saved;
      } catch {
        await this.progress.logDiagnostic(this.profileId, this.callId, "learning_batch_failed");
        return false;
      }
    }
    if (this.controls?.lesson && call.name === "record_learning_observation") return false;
    if(call.name==="prepare_recap_email" || call.name==="confirm_recap_email") {
      if(!this.controls?.recap_email || !this.env.PORTAL_EMAIL || this.recapQueued || this.recapCanceled ||
          !this.customerId || this.customerId.startsWith("anonymous-") || !this.callId) return false;
      this.updateRecapRequest();
      const email=normalizeSalesEmail(args.email);
      if(call.name==="prepare_recap_email") {
        if(!this.recapRequested || !email)return false;
        this.pendingEmail={email,phase:"readback",text:"",audio:false};
        return true;
      }
      const pending=this.pendingEmail; this.pendingEmail=null;
      if(!this.recapRequested || !email || pending?.phase!=="answer" || pending.email!==email || !isEmailConfirmation(pending.text)) return false;
      this.recapQueued=await queueRecapEmail(this.env.DB,this.customerId,this.callId,email).catch(()=>false);
      return this.recapQueued;
    }
    if (call.name && SALES_TOOL_NAMES.has(call.name)) {
      if (!this.controls?.sales || !this.customerId || (this.controls.recap_email !== undefined && ["prepare_email","save_email"].includes(call.name))) return false;
      let allowed = true;
      let result: SalesToolResult = false;
      if (call.name === "prepare_email") {
        const email = normalizeSalesEmail(args.email);
        this.pendingEmail = email ? { email, phase: "readback", text: "", audio: false } : null;
        result = !!email;
      } else {
        if (call.name === "save_email") {
          const pending = this.pendingEmail;
          this.pendingEmail = null;
          allowed = pending?.phase === "answer" && normalizeSalesEmail(args.email) === pending.email && isEmailConfirmation(pending.text);
        }
        if (call.name === "schedule_next_lesson" && !this.salesWindowOpen) allowed = false;
        if (allowed) result = await recordSalesTool(this.b, this.customerId, this.callId, call.name, args, this.env.PORTAL_EMAIL, this.callerPhone,
          { name: this.controls.teacher_name, female: this.controls.teacher_female }).catch(() => false);
      }
      await this.progress.logDiagnostic(this.profileId, this.callId, "sales_tool", { tool: call.name, ...(typeof result === "boolean" ? { saved: result } : result) }).catch(() => {});
      return result;
    }
    if (call.name === "save_learner_name") {
      if (!this.controls?.phone_lesson || !this.controls.lesson) return false;
      return this.persistLearnerName(args.name);
    }
    if (call.name === "save_intake") {
      // Save verified phone names even when the rest of intake is incomplete; do not
      // let a later model-invented value overwrite the real name via the legacy tool.
      const { learner_name, ...remainingArgs } = args;
      const intakeArgs = this.controls?.phone_lesson ? remainingArgs : args;
      if (this.controls?.phone_lesson && learner_name !== undefined) await saveLearnerName(this.b, this.customerId, learner_name, this.learnerNameTurns).catch(() => false);
      const heard = this.meter.transcript.filter(t => t.role === "learner").map(t => t.text).join(" ");
      const goal = typeof args.goal === "string" && this.controls?.intake_pending ? goalFromLearnerSpeech(args.goal, heard) : args.goal;
      const previewTeacher = this.portal?.teacherId;
      const saved = await saveIntake(this.b, this.customerId, await phoneTeacherFor(this.progress, this.profileId), { ...intakeArgs, goal }, { lessonBotId: this.profileId, previewTeacher, allowLower: this.controls?.phone_lesson });
      await this.progress.logDiagnostic(this.profileId, this.callId, "intake_saved", { saved, goal, model_goal: args.goal, level: args.level, topic: args.topic ?? null }).catch(() => {});
      if (saved && this.controls) {
        if (this.controls.phone_lesson && args.level !== undefined) {
          await this.b.saveContext("english-delivery:" + this.customerId, { level: null }).catch(() => {});
        }
        const controls = this.controls = { ...this.controls, intake_pending: false };
        const bot = { id: this.profileId, role: "teacher" } as const;
        const refresh = (teacher?: string) => applyLearnerControls(this.b, this.customerId, bot, controls, teacher, this.portal ? "web" : "phone", false, this.cascadeConfig?.voice);
        const lesson = await refresh(previewTeacher).then(c => c.lesson).catch(async error => {
          if (!previewTeacher || !(error instanceof HttpError) || error.status !== 404) throw error;
          const previous = controls.lesson;
          if (!previous || (args.level === undefined && args.topic === undefined)) return previous;
          const updated = (await refresh("")).lesson;
          return {
            ...previous,
            level: args.level === undefined ? previous.level : updated?.level ?? previous.level,
            topic: args.topic === undefined ? previous.topic : updated?.topic ?? previous.topic,
          };
        });
        if (controls.trial_phone && lesson) this.trialEnglish = trialConversation(lesson.level);
        const access = controls.trial_phone
          ? (this.trialEnglish ? "Trial delivery overrides the usual phone language and conversation mode. " + TRIAL_CONVERSATION : "Use the beginner trial delivery and usual phone language policy.") + " Continue assessing only the original targets until the next call."
          : this.portal ? "These override the requested direction when access is limited." : "Apply the level to conversational difficulty immediately; it does not change the language you speak. Access limits apply to curriculum, not to conversational difficulty. Continue assessing only the original targets until the next call.";
        if (lesson && this.ai instanceof CascadeLive) this.ai.updateCoachDelivery(lesson);
        this.ai?.addContext(`APPLICATION NOTE: lesson direction saved (the same settings the website shows). For the rest of this call use the effective topic=${JSON.stringify(lesson?.topic)}, level=${JSON.stringify(lesson?.level)}, conversation_mode=${JSON.stringify(lesson?.conversation_mode)}, correction_policy=${JSON.stringify(lesson?.correction_policy)}. ${access} The full saved plan applies from the next call. Start or continue the lesson now.`);
      }
      return saved;
    }
    if (call.name === "end_session") {
      const reason = ["caller_requested", "task_completed", "no_response"].includes(String(args.reason)) ? String(args.reason) : "task_completed";
      if (this.controls?.intake_pending && !this.finalSent && !this.intakeReminded && args.reason !== "caller_requested" && args.reason !== "no_response" && !args.destination) {
        this.intakeReminded = true;
        if (reason === "task_completed") await this.logCompletionDecision(false, "intake_pending");
        await this.progress.logDiagnostic(this.profileId, this.callId, "intake_missing_at_end").catch(() => {});
        this.ai?.addContext("APPLICATION NOTE: the first-call intake was not saved. Do not hang up yet: call save_intake now with the goal and level the learner gave (omit unknown answers), then say goodbye and call end_session again.");
        return false;
      }
      if (reason === "task_completed") {
        const condition = this.completionCondition();
        const maySuggest = this.controls?.ending_policy === "model_discretion" || (this.controls?.ending_policy === "after_target_with_permission" && this.meteredAt !== null && Date.now() - this.meteredAt >= this.controls.target_lesson_minutes * 60000);
        if (!condition && maySuggest) this.endConfirmationAt ??= this.meter.transcript.length;
        await this.logCompletionDecision(!!condition, condition ?? "confirmation_required");
        if (!condition) return { saved: false, reason: "confirmation_required", next_step: maySuggest
          ? 'Ask the learner "רוצה לסיים?" and wait for their answer. Only after they agree, say the full goodbye and call end_session again. If they decline, continue the lesson.'
          : "Continue the lesson with another useful exercise. Do not suggest ending or ask for permission to end. End only if the learner explicitly asks to stop or the application signals the allowance is ending." };
      }
      const destinations: Record<string, string> = { main: "", school: "/1", options: "/2" };
      if (reason === "caller_requested" && typeof args.destination === "string" && Object.hasOwn(destinations, args.destination) && this.callId.includes("~")) this.returnPath = this.extension(destinations[args.destination]);
      this.reason = "model:" + reason;
      return true;
    }
    if (call.name === "save_translation_language") {
      const language = args.language === "auto" ? "" : args.language;
      if (!this.callId.includes("~") || typeof language !== "string" || !["", "English", "Hebrew", "Yiddish", "Arabic", "Russian", "French"].includes(language)) return false;
      if ((await this.b.loadContext(this.callId)).quick_entry !== "translation" || (this.env.PHONE_YIDDISH_PAUSED === "on" && language === "Yiddish")) return false;
      await this.b.saveContext(this.callId, { language });
      await this.b.saveContext(this.callId.slice(0, this.callId.lastIndexOf("~")), { language });
      await this.b.savePreference(this.customerId, { language });
      return true;
    }
    if (this.schoolCascade && this.controls?.phone_lesson && this.controls.lesson && (this.controls.lesson.language??"en")==="en"
      && ["record_lesson_summary","record_learning_observation"].includes(call.name??"")
      && Object.values(args).some(v=>typeof v==="string"&&restrictedSchoolTopic(v))) {
      // Do not write a restricted phrase into a generated recap or learning record.
      await this.latency("school_scope_redirect",{direction:"record",topic:"restricted_summary"}).catch(()=>{});
      return false;
    }
    return this.meter.recordLearning(call.name ?? "", args);
  }

  private async logCompletionDecision(allowed: boolean, condition: string) {
    await this.progress.logDiagnostic(this.profileId, this.callId, "task_completed_guard", {
      allowed, condition,
      confirmation_requested_at_turn: this.endConfirmationAt,
      transcript_turns: this.meter.transcript.length,
      ending_policy: this.controls?.ending_policy ?? null,
      has_lesson: !!this.controls?.lesson,
      has_lesson_summary: this.meter.lessonSummary !== null,
      learner_turns: this.meter.learnerTurns,
      tutor_turns: this.meter.tutorTurns,
      metered_at: this.meteredAt,
      elapsed_ms: this.meteredAt === null ? null : Date.now() - this.meteredAt,
      allowance_ms: this.allowanceMs,
      target_lesson_minutes: this.controls?.target_lesson_minutes ?? null,
      final_sent: this.finalSent,
    }).catch(() => {});
  }

  private completionCondition() {
    if (this.finalSent) return "quota_closing";
    if (this.meteredAt !== null && this.allowanceMs > 0 && Date.now() - this.meteredAt >= this.allowanceMs) return "quota_exhausted";
    const learner = this.meter.transcript.filter(t => t.role === "learner").at(-1)?.text.trim() ?? "";
    if (explicitLearnerStop(learner) || /^(?:תפסיק|תפסיקי|די|רוצה לסיים|אני רוצה לסיים|בוא נסיים|להתראות|stop|stop please|please stop|goodbye|bye|I want to stop|let's stop)[.!?\s]*$/i.test(learner)) return "explicit_stop";
    if (this.endConfirmationAt !== null) {
      const turns = this.meter.transcript.slice(this.endConfirmationAt);
      let answer = turns.length - 1;
      while (answer >= 0 && turns[answer].role !== "learner") answer--;
      let previous = answer - 1;
      while (previous >= 0 && turns[previous].role !== "learner") previous--;
      const question = turns.slice(previous + 1, answer).filter(t => t.role === "tutor").map(t => t.text).join(" ");
      if (answer >= 0 && /רוצה לסיים|want to (?:end|stop|finish)/i.test(question) && isEmailConfirmation(turns[answer].text)) return "learner_confirmation";
    }
    if (!this.controls?.lesson) return this.controls && this.meter.learnerTurns > 0 && this.meter.tutorTurns > 0 ? "non_lesson_turns" : null;
    return this.controls.ending_policy === "model_discretion" && this.meter.learnerTurns > 0 && this.meter.lessonSummary !== null ? "lesson_summary_under_policy" : null;
  }

  private async pacedOutput(withConnectingGreeting = false) {
    let greeting: Uint8Array | undefined;
    let offset = 0;
    if (withConnectingGreeting) {
      void this.loadConnectingGreeting().then(pcm => { greeting = pcm; }).catch(() => {});
    }
    while (!this.abort.signal.aborted) {
      await sleep(FRAME_MS, this.abort.signal);
      if (this.abort.signal.aborted) return;
      if (this.safetyMuted) continue;
      if (this.ai instanceof CascadeLive && this.ai.playbackPaused()) {
        this.sendAudio(SILENCE_FRAME);
        continue;
      }
      const audio = this.output.shift();
      if (!audio && !this.tutorAudioReceived && greeting && offset < greeting.length) {
        const frame = new Uint8Array(FRAME_BYTES);
        frame.set(greeting.subarray(offset, offset + FRAME_BYTES));
        offset += FRAME_BYTES;
        this.sendAudio(frame);
        continue;
      }
      if (!audio && withConnectingGreeting && this.meteredAt === null) continue;
      this.sendAudio(audio ?? SILENCE_FRAME);
      if (audio) {
        this.lastTutorAudio = Date.now();
        if (this.pilotTurnEndedAt !== null) {
          const elapsedMs = this.lastTutorAudio - this.pilotTurnEndedAt;
          this.pilotTurnEndedAt = null;
          void this.latency("pilot_turn_to_audio", { elapsed_ms: elapsedMs }).catch(() => {});
        }
      }
      if (audio && !this.firstSent) {
        this.firstSent = true;
        if (!this.quickIntroUnavailable) await markQuickIntro(this.b, this.callId, this.customerId);
        await this.latency("first_audio_sent_to_phone", { tutor_turn: 1, queue_frames: this.output.length });
      }
    }
  }

  private async loadConnectingGreeting() {
    const response = await this.env.ASSETS.fetch(new Request("https://assets.invalid/tutor-connecting.wav"));
    if (response.ok) return wavToPcm(new Uint8Array(await response.arrayBuffer()));
  }

  private stopForBudget(reason: BudgetDenial) {
    if (this.reason) return;
    if (this.meteredAt !== null) this.failureStarted ??= Date.now();
    this.finalNotice = reason === "gemini_guard_unavailable" ? "fault" : "overload";
    this.stop(reason);
  }

  private stopForAllowance() {
    if (this.reason) return;
    if (this.portal || this.pilotBrowser) {
      this.stop("hard_time_limit");
      return;
    }
    if (this.profileId.startsWith("isaac-")) this.returnPath ??= this.extension(QUOTA_EXTENSION_PATH);
    if (this.meteredAt === null) {
      this.finalNotice = "fault";
      this.stop("hard_time_limit");
      return;
    }
    this.finalSent = true;
    this.failureStarted ??= Date.now();
    this.finalNotice = this.freeTrial && !this.freeFollowup ? "renew" : "ended";
    this.stop("hard_time_limit");
  }

  private async watchdog() {
    const browser = this.portal || this.pilotBrowser;
    while (!this.abort.signal.aborted) {
      if (this.safetyMuted) { await sleep(100, this.abort.signal); continue; }
      if (Date.now() - this.lastInput >= 15000) { this.stop("pbx_input_timeout"); return; }
      if (!browser && this.meteredAt !== null && this.allowanceMs > 0 && Date.now() - this.meteredAt >= this.allowanceMs) {
        this.stopForAllowance();
        return;
      }
      if (this.privatePaymentAudio) { await sleep(100,this.abort.signal); continue; }
      this.maybeWrapUpTrial(Date.now());
      if (!this.finalSent && !this.reconnecting && Date.now() - this.lastHuman >= this.controls!.idle_timeout_seconds * 1000) { this.stop("idle_timeout"); return; }
      this.maybeOpenSalesWindow(Date.now());
      this.maybeNudgeSilence(Date.now());
      if (!this.controls?.trial_phone && this.lessonDurationMs && this.meteredAt !== null && !this.closingSent && !this.finalSent && !this.reconnecting && !this.output.length) {
        const target = this.lessonDurationMs;
        if (Date.now() - this.meteredAt >= target - Math.min(60000, target / 4)) {
          this.ai?.addContext("APPLICATION CLOCK: closing stage reached. At the next natural pause, begin the configured closing " + (this.controls?.lesson?.closing_activity ?? "short recap") + ", then save the results and the lesson summary (record_lesson_summary) before saying goodbye. Report only observed results from this connection. If no actual practice happened, do not give a practice recap or claim practice happened; offer one simple practice question instead. Never invent a recap. This is not permission to hang up; respect the ending policy and explicit requests to stop.");
          this.closingSent = true;
        }
      }
      if (browser && this.ai && this.allowanceMs && this.meteredAt !== null && !this.finalSent && !this.reconnecting && Date.now() - this.meteredAt >= this.allowanceMs - 25000) {
        this.finalSent = true;
        this.ai.prompt("APPLICATION CLOCK: the hard call allowance is ending in at most 25 seconds. This overrides the normal ending policy and unfinished intake. Stop asking questions and speak now in one or two short Hebrew sentences: " + (this.freeTrial ? this.freeFollowup ? '"זמן השיחה הזו הסתיים. אפשר להתקשר שוב ולהמשיך את ההתנסות החינמית."' : '"זמן ההתנסות החינמית הסתיים."' : '"זמן השיחה הסתיים."') + " Do not give a practice recap or claim any practice happened. If the lesson summary is not saved yet, call record_lesson_summary silently with only observed results. Finish speaking within the remaining time, then call end_session with reason task_completed. Do not wait for another answer.");
      }
      await sleep(500, this.abort.signal);
    }
  }

  private maybeWrapUpTrial(now: number) {
    if (!this.controls?.trial_phone || !this.ai || this.meteredAt === null || !this.allowanceMs || this.reconnecting || this.finalSent) return;
    const remaining = this.meteredAt + this.allowanceMs - now;
    if (remaining <= 0 || remaining > TRIAL_WRAP_UP_MS) return;
    if (remaining > 15_000 && (this.output.length || (this.ai instanceof CascadeLive && this.ai.tutorBusy()))) return;
    this.finalSent = true;
    this.ai.addContext(TRIAL_WRAP_UP);
    this.ai.prompt("Begin the application-directed trial closing now.");
  }

  private maybeNudgeSilence(now: number) {
    if (!this.ai || !this.controls?.lesson || this.pendingEmail || this.reconnecting || this.closingSent || this.finalSent ||
        this.output.length || this.reason || this.abort.signal.aborted || this.safetyMuted || this.privatePaymentAudio) return;
    if (!this.firstSent && !this.openingInterrupted) return;
    // Cascade.prompt interrupts the current generation. Never use a silence
    // check to cancel a reply that is still being generated or played.
    if (this.ai instanceof CascadeLive && (this.ai.waitingForLearner(now) || this.ai.tutorBusy() || this.ai.playbackPaused(now))) return;
    const lastSpeech = Math.max(this.lastHuman, this.lastSpeechActivity);
    if (this.firstSent && this.voiceOption && this.ai instanceof CascadeLive &&
        !this.safetyMuted && !this.privatePaymentAudio && !this.salesWindowOpen && !this.directVoiceTest &&
        this.meter.learnerTurns>0 && now-Math.max(lastSpeech,this.lastTutorAudio)>=3000 &&
        this.voiceOption.take() && this.ai.offerNoa()) {
      this.lastTutorAudio=now;
      return;
    }
    // Until playback actually starts, further interruptions must not replenish
    // the retry budget. Afterwards use the usual per-silence limit.
    if (this.firstSent && this.lastHuman > this.nudgedAt) this.silenceNudges = 0;
    if (!silenceNudgeDue(now, lastSpeech, this.lastTutorAudio, this.silenceNudges)) return;
    this.silenceNudges++;
    this.nudgedAt = this.lastTutorAudio = now;
    this.ai.prompt(!this.firstSent
      ? 'APPLICATION NOTE: No teacher audio has reached the caller yet. Ask briefly in Hebrew whether they can hear you and wait. Do not assume they heard a question, ask for a name, or restart the lesson.'
      : this.controls.trial_phone && (this.trialEnglish || (this.ai instanceof CascadeLive && this.ai.deliveryFluent()))
      ? 'APPLICATION NOTE: briefly check whether the learner can hear you. If the learner did not understand the last English sentence, translate that sentence into Hebrew and wait. Keep the same structured English exchange; do not restart intake or switch the lesson back to Hebrew.'
      : this.controls.trial_phone || (this.schoolCascade && this.controls.sales)
      ? AD_SCHOOL_SILENCE_NUDGE_NOTE : this.controls.phone_lesson ? PHONE_SILENCE_NUDGE_NOTE : SILENCE_NUDGE_NOTE);
    void this.progress.logDiagnostic(this.profileId, this.callId, "silence_nudge", { nudge: this.silenceNudges, before_first_audio: !this.firstSent }).catch(() => {});
  }

  private maybeOpenSalesWindow(now: number) {
    if (this.practiceStarted && !this.salesWindowOpen && !this.finalSent && !this.reconnecting && !this.output.length &&
      now - this.practiceStarted.at - (this.failureGapMs - this.practiceStarted.failureGapMs) >= 90000) {
      if (!this.controls?.trial_phone) this.ai?.addContext("APPLICATION CLOCK: the 90-second practice milestone has passed. At a natural pause, offer tomorrow's lesson only if the learner shows interest in continuing.");
      this.salesWindowOpen = true;
    }
  }

  private async queueBusyNotice() {
    const notice = await this.env.ASSETS.fetch(new Request("https://assets.invalid/customer-busy.wav"));
    if (notice.ok) this.enqueue(wavToPcm(new Uint8Array(await notice.arrayBuffer())));
  }

  private async drainFinalAudio() {
    if (this.disconnected || !(this.reason.startsWith("model:") || (this.reason === "customer_busy" && !this.portal))) return;
    const deadline = this.meteredAt !== null && this.allowanceMs ? this.meteredAt + this.allowanceMs : Infinity;
    if (this.partial.length) {
      const padded = new Uint8Array(FRAME_BYTES);
      padded.set(this.partial);
      this.output.push(padded);
      this.partial = new Uint8Array();
    }
    for (const frame of this.output.splice(0)) {
      if (this.disconnected || Date.now() + FRAME_MS > deadline) return;
      this.sendAudio(frame);
      await sleep(FRAME_MS);
    }
    for (let i = 0; i < 10 && !this.disconnected; i++) {
      if (Date.now() + FRAME_MS > deadline) return;
      this.sendAudio(SILENCE_FRAME);
      await sleep(FRAME_MS);
    }
  }

  private async basicListen(intro: string) {
    const context = this.callId.includes("~") ? await this.b.loadContext(this.callId) : {};
    const translator = new BasicTranslator(this.env, this.s, context.language || "");
    const say = async (content: string, language: string) => {
      const pcm = await translator.speak(content, language);
      if (this.abort.signal.aborted) return;
      this.meter.outputAudioBytes += pcm.length * 3;
      this.enqueue(pcm);
      if (this.partial.length) this.enqueue(new Uint8Array(FRAME_BYTES - this.partial.length));
      this.meter.tutorTurns++;
    };
    if (intro) await say(intro, "he-IL");
    let speech: Uint8Array[] = [], bytes = 0, voiced = 0, silent = 0;
    while (!this.abort.signal.aborted) {
      const audio = await this.input.next(this.abort.signal);
      if (!audio) return;
      if (this.output.length) { speech = []; bytes = voiced = silent = 0; this.lastHuman = Date.now(); continue; }
      if (meanSquare(audio) >= this.controls!.idle_audio_threshold ** 2) { speech.push(audio); bytes += audio.length; voiced += audio.length; silent = 0; this.lastHuman = Date.now(); }
      else if (speech.length) { speech.push(audio); bytes += audio.length; silent += audio.length; }
      if (!speech.length || (silent < 12800 && bytes < 240000)) continue;
      const utterance = concat(speech);
      const enough = voiced >= 4800;
      speech = []; bytes = voiced = silent = 0;
      if (!enough) continue;
      this.meter.learnerTurns++;
      this.meter.inputAudioBytes += utterance.length * 2;
      try {
        const result = await translator.translate(utterance, this.abort.signal);
        this.basicGeminiCost += (result.input_tokens * 0.5 + result.output_tokens * 1.5) / 1_000_000;
        if (this.abort.signal.aborted) return;
        if (this.safety) {
          this.safety.transcript("learner", result.heard);
          this.safety.transcript("tutor", result.text);
          if (await this.finishContentTurn(this.safety)) return;
        }
        if (result.text) {
          this.meter.transcript.push({ role: "learner", text: result.heard }, { role: "tutor", text: result.text });
          await say(result.text, result.language);
        }
      } catch {
        if (!this.abort.signal.aborted) await this.progress.logDiagnostic(this.profileId, this.callId, "basic_translation_failed");
      }
    }
  }
}
