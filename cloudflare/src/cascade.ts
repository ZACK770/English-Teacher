import { addressSpeech } from "./address-speech";
import { modelRoute } from "./trial-model";
import {teacherPacing} from "./teacher-pacing";
import { SchoolVad, navigationTuning, navigationEndpointMs } from "./vad/school";
import { TelephoneTurns } from "./vad/telephone";
import { LessonBarge, lessonCommand, shortLessonAnswer } from "./vad/barge";
import { namedBlueVoice, teacherVoiceChoice, VOICE_CLARIFICATION, OFFER_NOA, offerAnswer, failedVoiceReply, teacherVoicePersona, teacherVoiceReply } from "./voice-choice";
import { streamSchoolBlue, type SchoolBlue } from "./school-blue";
import { schoolFaqReply, type SchoolFaq } from "./school-faq";
import { successfulTrialChoice, unsolicitedTrialPitch, type TrialPlanInvite } from "./trial-plan-invite";
import { fluentDeliverySystem, learnerLedTopicSystem, repeatedSchoolGreeting } from "./english-delivery";
import { spokenHebrewText } from "./spoken-hebrew";
import { explicitLearnerStop, lessonSpeechPrefix, stripSpokenLessonScore, confusedLearner, LESSON_SPOKEN_CONTRACT, CONFUSION_GUIDANCE } from "./lesson-speech-guard";
import { resolveTurnTuning, type TurnTuning } from "./turn-tuning";
import { b64decode, concat, meanSquare, wav } from "./audio";
import { transcribeMicrosoft } from "./microsoft-transcription";
import { synthesizeGoogleStandard, estimateGoogleSpeechUsd, googleHebrewNoticeVoice } from "./pbx-pilot-google";
import { estimateSonioxSpeechUsd, synthesizeSoniox, synthesizeSonioxMixed, type FallbackVoice } from "./tts-fallback";
import { inworldSpeechText } from "./speech-language";
import type { PilotInterruption } from "./env";
import { AsyncQueue, sleep } from "./async";
import type { GeminiEvent, ToolCall } from "./gemini";
import type { TranscriptCoach, CoachDecision } from "./lesson-coach";
import type { LessonPlan } from "./learning";
import { assessSemantic, semanticDirective, type SemanticInput } from "./lesson-semantic-observer";
import { noticePcm } from "./phone-notice";
import { restrictedSchoolTopic, schoolScopeQuestion, schoolScopeEndRequest } from "./school-scope";
import {schoolConversationHelp, stockSchoolRefusal, refusalRecovery} from "./school-conversation-repair";
import { SCHOOL_SCOPE_FINAL } from "./content-rules";
import type { GeminiPart, SchoolDirectInput } from "./school-direct-gemini";

import type { BlueVoice } from "./blue-voices";
import { RestaurantRoleplay, type RestaurantLevel, type RestaurantTurn, type RestaurantWaiter, type PiperWaiter } from "./restaurant-roleplay";

type Message = Record<string, unknown>;
export type CascadeConfig = {
  schoolVad?: boolean;
  restaurantRoleplay?: RestaurantLevel;
  restaurantWaiter?: RestaurantWaiter;
  trialRoute?: boolean;
  trialFallback?: boolean;
  blue?: SchoolBlue;
  sonioxKey: string;
  microsoftTranscriptionKey?: string;
  openrouterKey: string;
  inworldKey: string;
  googleKey?: string;
  fallbackGoogleKey?: string;
  fallbackVoices?: FallbackVoice[];
  interruption?: PilotInterruption;
  endpointMs?: number;
  tuning?: TurnTuning;
  model: string;
  voice: string;
  speech?: "google"|"inworld"|"soniox";
  inworldModel?: "inworld-tts-2-flash"|"inworld-tts-2";
  speechLanguage?: "auto"|"he"|"en"|"mixed";
  speed?: number;
  temperature?: number;
  languages?: string[];
};
type Setup = {
  setup?: {
    systemInstruction?: { parts?: { text?: string }[] };
    tools?: { functionDeclarations?: { name: string; description?: string; parameters?: Message }[] }[];
    inputAudioTranscription?: { languageCodes?: string[]; customVocabulary?: string[] };
    generationConfig?: { temperature?: number };
    realtimeInputConfig?: {
      activityHandling?: string;
      automaticActivityDetection?: { silenceDurationMs?: number };
    };
  };
};
type GeneratedTool = { id: string; type: "function"; function: { name: string; arguments: string }; geminiPart?: GeminiPart };
type CascadeFallback = {
  directReply?: (input: SchoolDirectInput, signal: AbortSignal) => Promise<Response>;
  reply?: (input: Record<string, unknown>, signal: AbortSignal) => Promise<Response>;
  transcribe?: (pcm: Uint8Array, signal: AbortSignal) => Promise<string>;
  speak?: (text: string, signal: AbortSignal, voice?: string) => Promise<Uint8Array>;
  report: (provider: "blue" | "soniox" | "inworld" | "whisper" | "google" | "microsoft", reason: string) => void;
};

// Acoustic evidence alone needs sustained sound; recognized speech may interrupt sooner.
const RECOGNIZED_SPEECH_SECONDS = 0.09;

const ENDPOINTS = new Set(["<end>", "<fin>"]);
const STT_URL = "https://stt-rt.soniox.com/transcribe-websocket";
const LLM_URL = "https://openrouter.ai/api/v1/chat/completions";
const SPEECH_URL = "https://api.inworld.ai/tts/v1/voice:stream";
const TRANSCRIPTION_NOTICE = "לא הצלחתי לשמוע. אפשר לחזור על מה שאמרת?";
// Provider errors may contain caller text or secrets. Only bounded numeric
// status/codes and known categorical names are suitable for diagnostics.
function safeHttpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599
    ? value : undefined;
}

function safeProviderCode(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 999999) return value;
  const knownCodes = /^(?:rate_limit_exceeded|invalid_request_error|provider_error|context_length_exceeded|service_unavailable|timeout|internal_error|authentication_error|bad_request|not_found|unsupported|model_not_found)$/;
  return typeof value === "string" && knownCodes.test(value) ? value : undefined;
}

// A past tool exchange can elicit another call even when declarations
// are omitted. Only project the dialogue for this one spoken continuation.
// Keep the full history (including native signatures) for later turns.
function spokenHistory(history: Message[]): Message[] {
  return history.flatMap(message => {
    if (message.role === "tool") return [];
    if (!Array.isArray(message.tool_calls)) return [message];
    return typeof message.content === "string" && message.content.trim()
      ? [{ role: "assistant", content: message.content }] : [];
  });
}

function llmFailureDetails(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const kind = /^(?:openrouter_\d{3}|openrouter_stream|workers_ai_empty|gemini_direct_(?:\d{3}|empty|blocked))$/.test(message)
    ? message : "provider_request_failed";
  const providerError = error as { status?: unknown; statusCode?: unknown; httpCode?: unknown; code?: unknown; providerCode?: unknown; internalCode?: unknown } | null;
  const statusFromMessage = Number(/^(?:openrouter|gemini_direct)_(\d{3})$/.exec(kind)?.[1]);
  const status = safeHttpStatus(statusFromMessage) ?? safeHttpStatus(providerError?.status) ?? safeHttpStatus(providerError?.statusCode) ?? safeHttpStatus(providerError?.httpCode);
  const code = safeProviderCode(providerError?.providerCode) ?? safeProviderCode(providerError?.code) ?? safeProviderCode(providerError?.internalCode);
  return {
    kind,
    ...(status === undefined ? {} : { httpStatus: status }),
    ...(code === undefined ? {} : { providerCode: code }),
  };
}
const CHIRP_MIXED_PRONUNCIATION = "MIXED CHIRP PRONUNCIATION (only for a pronunciation question or report that the audio is unclear): acknowledge briefly in Hebrew, then first say a tiny natural English phrase containing the target, followed if useful by the word itself in the same contiguous English span, joined by a comma or dash, e.g. ‘for her, her’. If needed, spell the letters once in English. Do not guess a Hebrew transliteration, claim that the learner mispronounced the word based on uncertain recognition, or repeat the same unclear isolated word endlessly. Only if the learner explicitly asks for pronunciation rendered in Hebrew, and only if a reasonably accurate Hebrew approximation exists, give one brief niqqud-marked approximation, clearly describing it as approximate; omit it for sounds with no close Hebrew equivalent (such as the American r-colored vowel in her). If it still is not clear, offer the spelling once and pause or move on. In ordinary vocabulary practice, a legitimate standalone target word is still allowed.";

async function* lines(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error("empty_body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (done) break;
      let offset: number;
      while ((offset = buffer.indexOf("\n")) >= 0) {
        yield buffer.slice(0, offset).trim();
        buffer = buffer.slice(offset + 1);
      }
      if (buffer.length > 2_000_000) throw new Error("frame_too_large");
    }
    if (buffer.trim()) yield buffer.trim();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** A fixed notice spoken independently of the failed conversation model/STT. */
export async function synthesizeCascadeNotice(config: CascadeConfig, text: string, request: typeof fetch = fetch): Promise<{ pcm24k: Uint8Array; cost: number }> {
  if (config.blue) text = addressSpeech(text, config.blue.address);
  if (config.blue && !config.blue.failed) {
    const chunks: Uint8Array[] = [];
    try {
      await streamSchoolBlue(request, config.blue, text, AbortSignal.timeout(7000), pcm => chunks.push(pcm));
      return { pcm24k: concat(chunks), cost: 0 };
    } catch {
      // Nothing has played yet. Retry the entire notice through Inworld.
      config.blue.failed = true;
    }
  }
  const signal = AbortSignal.timeout(7000);
  if(config.speech==="soniox"){
    const pcm24k=await synthesizeSonioxMixed(request,config.sonioxKey,config.voice,text,signal,config.speed);
    return {pcm24k,cost:estimateSonioxSpeechUsd(pcm24k.byteLength)};
  }
  if (config.googleKey) {
    const voice = config.speech === "google" ? googleHebrewNoticeVoice(config.voice) : "he-IL-Standard-B";
    const pcm24k = await synthesizeGoogleStandard(request, config.googleKey, voice, text, signal);
    return { pcm24k, cost: estimateGoogleSpeechUsd(voice, text) };
  }
  const response = await request(SPEECH_URL, {
    method: "POST", signal, headers: { Authorization: "Basic " + config.inworldKey, "Content-Type": "application/json" },
    body: JSON.stringify({ text:inworldSpeechText(text,config.inworldModel??"inworld-tts-2-flash",config.speechLanguage), voiceId: config.voice, modelId: config.inworldModel??"inworld-tts-2-flash", ...(config.speechLanguage==="he"||config.speechLanguage==="en"?{language:config.speechLanguage}:{}), audioConfig: { audioEncoding: "PCM", sampleRateHertz: 24000 } }),
  });
  if (!response.ok) throw new Error("notice_tts_failed");
  const parts: Uint8Array[] = [];
  for await (const line of lines(response)) {
    if (signal.aborted) throw new Error("notice_tts_timeout");
    const data = JSON.parse(line);
    if (data.error || data.result?.error) throw new Error("notice_tts_failed");
    if (data.result?.audioContent) parts.push(b64decode(data.result.audioContent));
  }
  const pcm24k = concat(parts);
  if (!pcm24k.length || pcm24k.byteLength % 2) throw new Error("notice_tts_empty");
  return { pcm24k, cost: Array.from(text).length * (config.inworldModel==="inworld-tts-2"?25:15) / 1_000_000 };
}

export class CascadeLive {
  readonly resumeHandle = null;
  private readonly events = new AsyncQueue<GeminiEvent>();
  private readonly restaurant?: RestaurantRoleplay;
  private readonly history: Message[] = [];
  // Interrupted turns never enter assistant history. Track only real PCM
  // output, without giving credit for a completed turn or discarding input.
  private schoolAudioStarted = false;
  private openingScene = "";
  private readonly context: string[] = [];
  private readonly toolReplies = new Map<string, (value: Message) => void>();
  private readonly tuning: TurnTuning;
  private readonly setup: NonNullable<Setup["setup"]>;
  private socket: WebSocket | null = null;
  private generation: AbortController | null = null;
  private closed = false;
  private closureReason?: string;
  private learnerText = "";
  private learnerEndMs = 0;
  private speechFrames = 0;
  private readonly vad?: SchoolVad;
  private readonly barge?: LessonBarge;
  private telephone?: TelephoneTurns;
  private audioUntil = 0;
  private learnerActive = false;
  private pauseStarted: number | null = null;
  private lastLoud = 0;
  private holdOutputForInterrupt = false;
  private candidateSuppressed = false;
  private readonly lifetime = new AbortController();
  private sonioxRetried = false;
  private audioBackup: Uint8Array[] = [];
  private backupBytes = 0;
  private sonioxAudioBytes = 0;
  private bufferedTranscription = false;
  private microsoftFailed = false;
  private whisperFrames: Uint8Array[] = [];
  private whisperBytes = 0;
  private whisperSpeechBytes = 0;
  private whisperSilenceBytes = 0;
  private whisperPending = 0;
  private whisperQueue = Promise.resolve();
  private speechFallbackIndex: number | null = null;

  private get adaptive() {
    return this.config.interruption === "adaptive" || this.config.interruption === "adaptive_clear";
  }

  playbackPaused(now = Date.now()) {
    if (this.pauseStarted !== null && (now - this.lastLoud >= (this.vad ? navigationTuning(this.bufferedTranscription).resumeSilenceMs : this.tuning.resumeSilenceMs) || now - this.pauseStarted >= 1100)) {
      this.events.push({ type: "pilot_interruption", phase: "resumed", elapsed_ms: now - this.pauseStarted });
      this.pauseStarted = null;
    }
    return this.adaptive && (this.pauseStarted !== null || this.holdOutputForInterrupt);
  }

  acknowledgeInterrupt() { this.holdOutputForInterrupt = false; }

  constructor(
    private readonly config: CascadeConfig,
    setup: Setup,
    private readonly request: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private coach?: TranscriptCoach,
    private readonly tutorPlaybackDrained: () => boolean = () => true,
    private readonly semantic?: { model: string; mode: "shadow" | "active" },
    private readonly fallback?: CascadeFallback,
    private readonly schoolScope?: { level: LessonPlan["level"]; trialInvite?: TrialPlanInvite; trial?: boolean },
    private readonly schoolFaq?: SchoolFaq,
    private readonly playbackRemainingMs?: () => number,
  ) {
    this.setup = setup.setup ?? {};
    if (config.restaurantRoleplay) this.restaurant = new RestaurantRoleplay(config.restaurantRoleplay, config.restaurantWaiter);
    if (config.schoolVad) { this.vad = new SchoolVad(); this.barge = new LessonBarge(); }
    this.tuning = resolveTurnTuning(config.tuning);
  }

  async connect(timeoutMs = 10000) {
    if (this.config.microsoftTranscriptionKey) {
      this.bufferedTranscription = true;
      return;
    }
    try {
      await this.connectSoniox(this.fallback?.transcribe ? Math.min(timeoutMs, 2000) : timeoutMs);
    } catch (error) {
      if (!this.fallback?.transcribe) throw error;
      await this.recoverSoniox(error instanceof Error ? error.message : "upgrade_failed");
    }
  }

  private async connectSoniox(timeoutMs: number) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const response = await this.request(STT_URL, {
      headers: { Upgrade: "websocket", Authorization: "Bearer " + this.config.sonioxKey },
      signal: AbortSignal.any([controller.signal, this.lifetime.signal]),
    }).finally(() => clearTimeout(timeout));
    const socket = response.webSocket;
    if (!socket) {
      void response.body?.cancel().catch(() => {});
      throw new Error("soniox_upgrade_" + response.status);
    }
    if (this.closed) { socket.accept(); socket.close(1000, "done"); return; }
    this.socket = socket;
    this.sonioxAudioBytes = 0;
    socket.accept();
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string" || this.closed || this.socket !== socket) return;
      try { this.transcription(JSON.parse(event.data)); } catch { void this.recoverSoniox("soniox_invalid_message"); }
    });
    socket.addEventListener("close", () => { if (this.socket === socket) void this.recoverSoniox("soniox_socket_closed"); });
    socket.addEventListener("error", () => { if (this.socket === socket) void this.recoverSoniox("soniox_socket_error"); });
    const languages = this.config.languages ?? this.setup.inputAudioTranscription?.languageCodes
      ?.map((language) => language.toLowerCase().split("-")[0])
      .filter((language) => /^[a-z]{2}$/.test(language));
    const terms = this.setup.inputAudioTranscription?.customVocabulary?.slice(0, 100);
    const silenceMs = this.vad ? navigationEndpointMs : this.config.endpointMs ?? this.setup.realtimeInputConfig?.automaticActivityDetection?.silenceDurationMs ?? 500;
    socket.send(JSON.stringify({
      model: "stt-rt-v6", audio_format: "pcm_s16le", num_channels: 1, sample_rate: 16000,
      language_hints: languages?.length ? [...new Set(languages)] : ["he", "en"],
      enable_endpoint_detection: true, max_endpoint_delay_ms: Math.min(3000, Math.max(500, silenceMs)),
      ...(terms?.length ? { context: { terms } } : {}),
    }));
  }

  private detachSoniox() {
    const socket = this.socket;
    this.socket = null;
    try { socket?.close(1000, "done"); } catch { /* already closed */ }
  }

  private async recoverSoniox(reason: string) {
    if (this.closed) return;
    if (!this.fallback?.transcribe) { this.close(reason); return; }
    const safeReason = /^soniox_[a-z0-9_]{1,64}$/.test(reason) ? reason : "soniox_connect_failed";
    this.fallback.report("soniox", safeReason);
    this.detachSoniox();
    this.vad?.resetOverlap();
    this.learnerText = "";
    this.learnerEndMs = 0;
    if (!this.sonioxRetried) {
      this.sonioxRetried = true;
      try {
        await sleep(350, this.lifetime.signal);
        await this.connectSoniox(2000);
        for (const frame of this.audioBackup) this.sendSonioxAudio(frame);
        return;
      } catch (error) {
        this.detachSoniox();
        if (!this.closed) {
          const code = error instanceof Error && /^soniox_upgrade_\d{3}$/.test(error.message) ? error.message : "soniox_retry_failed";
          this.fallback.report("soniox", code);
        }
      }
    }
    if (this.closed || this.bufferedTranscription) return;
    this.bufferedTranscription = true;
    this.fallback.report("soniox", "soniox_switched_to_whisper");
    for (const frame of this.clearAudioBackup()) this.captureTranscriptionTurn(frame);
  }

  private clearAudioBackup() {
    const frames = this.audioBackup;
    this.audioBackup = [];
    this.backupBytes = 0;
    return frames;
  }

  private pruneAudioBackup(endMs: number) {
    const consumed = Math.min(this.sonioxAudioBytes, Math.floor(endMs * 16) * 2);
    let remove = consumed - (this.sonioxAudioBytes - this.backupBytes);
    while (remove > 0 && this.audioBackup.length) {
      const head = this.audioBackup[0];
      if (remove < head.byteLength) {
        this.audioBackup[0] = head.subarray(remove);
        this.backupBytes -= remove;
        break;
      }
      this.audioBackup.shift();
      this.backupBytes -= head.byteLength;
      remove -= head.byteLength;
    }
  }

  private sendSonioxAudio(pcm: Uint8Array) {
    if (!this.socket) return;
    this.socket.send(pcm);
    this.sonioxAudioBytes += pcm.byteLength;
  }

  private captureTranscriptionTurn(pcm: Uint8Array) {
    if (this.vad) {
      this.telephone ??= new TelephoneTurns(clip => {
        if (this.whisperPending < 2) this.enqueueTranscription([clip]);
      }, active => {
        this.learnerActive = active;
        this.events.push({ type:"voice_activity", activity:active ? "start" : "end", offset_ms:null });
      });
      this.telephone.push(pcm);
      return;
    }
    if (meanSquare(pcm) > this.tuning.energyThreshold ** 2) {
      this.whisperSpeechBytes += pcm.byteLength;
      this.whisperSilenceBytes = 0;
      if (!this.learnerActive) {
        this.learnerActive = true;
        this.events.push({ type: "voice_activity", activity: "start", offset_ms: null });
      }
    } else if (!this.whisperBytes) return;
    else this.whisperSilenceBytes += pcm.byteLength;
    this.whisperFrames.push(pcm);
    this.whisperBytes += pcm.byteLength;
    const endpoint = Math.max(500, Math.min(1500,
      this.config.endpointMs ?? this.setup.realtimeInputConfig?.automaticActivityDetection?.silenceDurationMs ?? 600));
    if (this.whisperSilenceBytes < endpoint * 32 && this.whisperBytes < 32000 * 12) return;
    const audio = this.whisperFrames;
    const speechBytes = this.whisperSpeechBytes;
    this.whisperFrames = [];
    this.whisperBytes = this.whisperSpeechBytes = this.whisperSilenceBytes = 0;
    this.learnerActive = false;
    this.events.push({ type: "voice_activity", activity: "end", offset_ms: null });
    if (speechBytes < 3200 || this.whisperPending >= 2) return;
    this.enqueueTranscription(audio);
  }

  private enqueueTranscription(audio: Uint8Array[]) {
    this.whisperPending++;
    this.whisperQueue = this.whisperQueue.then(async () => {
      if (this.closed) return;
      const pcm = concat(audio);
      const started = Date.now();
      const signal = this.lifetime.signal;
      const key = this.config.microsoftTranscriptionKey;
      if (key && !this.microsoftFailed) {
        try {
          const result = await transcribeMicrosoft(key, wav(pcm, 16000), "wav", signal, {
            terms: this.setup.inputAudioTranscription?.customVocabulary,
          }, this.request);
          if (this.closed) return;
          this.events.push({ type: "usage", usage: { cascade_stt_usd: result.costUsd } });
          this.events.push({ type: "microsoft_transcription", elapsed_ms: result.elapsedMs, has_speech: !!result.text });
          if (result.text && !this.incidental(result.text)) this.hear(result.text);
          return;
        } catch {
          if (this.closed) return;
          this.microsoftFailed = true;
          this.fallback?.report("microsoft", "microsoft_switched_to_whisper");
        }
      }
      const transcribe = this.fallback?.transcribe;
      for (let attempt = 0; transcribe && attempt < (key ? 1 : 2) && !this.closed; attempt++) {
        try {
          const utterance = await transcribe(pcm, signal);
          if (this.closed) return;
          if (utterance && !this.incidental(utterance)) this.hear(utterance);
          return;
        } catch {
          if (this.closed) return;
          this.fallback?.report("whisper", "whisper_turn_failed");
        }
      }
      if (!this.closed) await this.askToRepeat(started);
    }).finally(() => { this.whisperPending--; });
  }

  private async askToRepeat(since: number) {
    if (this.tutorBusy()) this.interrupt("stt_failure");
    const generation = new AbortController();
    this.generation = generation;
    this.events.push({ type: "cascade_unavailable", since });
    try {
      await this.speak(TRANSCRIPTION_NOTICE, generation.signal, true);
      if (!generation.signal.aborted) this.events.push({ type: "turn_complete" });
    } catch {
      if (!generation.signal.aborted) this.close("whisper_notice_failed");
    } finally {
      if (this.generation === generation) this.generation = null;
    }
  }

  private hear(utterance: string) {
    this.events.push({ type: "transcript", role: "learner", text: utterance, finished: true });
    this.launch(utterance, true);
  }

  next(): Promise<GeminiEvent> {
    return this.events.next().then((event) => event ?? { type: "closed", ...(this.closureReason ? { reason: this.closureReason } : {}) });
  }

  sendAudio(pcm: Uint8Array) {
    if (this.closed || !pcm.byteLength) return;
    if (this.bufferedTranscription) this.captureTranscriptionTurn(pcm);
    else {
      if (this.fallback?.transcribe) {
        this.audioBackup.push(pcm);
        this.backupBytes += pcm.byteLength;
        while (this.backupBytes > 32000 * 12 && this.audioBackup.length) this.backupBytes -= this.audioBackup.shift()!.byteLength;
      }
      if (!this.socket) return;
      try { this.sendSonioxAudio(pcm); } catch { void this.recoverSoniox("soniox_socket_error"); }
    }
    if (this.vad && this.adaptive) {
      // Audio already went to the recognizer. Keep playing the tutor without
      // an acoustic pause, even while STT emits tentative words.
      if (this.schoolPlaying()) {
        if (this.vad.sustained(pcm)) {
          this.learnerText = this.vad.takePrefix() + this.learnerText;
          this.interrupt("acoustic");
        }
      } else this.vad.resetOverlap();
      return;
    }
    const sampleSeconds = pcm.byteLength / 32000;
    if (this.setup.realtimeInputConfig?.activityHandling !== "NO_INTERRUPTION" &&
        this.tutorBusy()) {
      const tuning = this.vad ? navigationTuning(this.bufferedTranscription) : this.tuning;
      const speech = !this.vad || this.vad.playbackSpeech(pcm);
      this.speechFrames = speech && meanSquare(pcm) >= tuning.energyThreshold ** 2 ? this.speechFrames + sampleSeconds : 0;
      const now = Date.now();
      if (this.speechFrames === 0) { if (!this.vad) this.candidateSuppressed = false; }
      else this.lastLoud = now;
      const minimum = this.adaptive ? tuning.minSoundMs / 1000 : RECOGNIZED_SPEECH_SECONDS;
      if (this.speechFrames + 1e-9 < minimum) return;
      if (!this.adaptive && this.config.interruption !== "observe") {
        this.interrupt("acoustic");
      } else if (this.pauseStarted === null && !this.candidateSuppressed) {
        this.candidateSuppressed = true;
        this.pauseStarted = now;
        this.events.push({ type: "pilot_interruption", phase: "candidate", elapsed_ms: 0 });
      }
    } else {
      this.speechFrames = 0;
      this.candidateSuppressed = false;
    }
  }

  startGreeting(text: string) {
    if (this.restaurant || this.config.trialRoute) this.launch(text, false, false, true);
    else this.prompt(text);
  }
  restoreConversation(previous: CascadeLive) {
    this.history.push(...previous.history);
    this.schoolAudioStarted = previous.schoolAudioStarted;
    this.openingScene = previous.openingScene;
    this.context.push(...previous.context);
    this.coach = previous.coach;
  }
  addContext(text: string) { this.context.push(text); }
  prompt(text: string) { this.launch(text); }
  tutorBusy(): boolean { return this.generation !== null || Date.now() < this.audioUntil || (!!this.vad && !this.holdOutputForInterrupt && !this.tutorPlaybackDrained()); }
  updateCoachDelivery(plan: Pick<LessonPlan, "level" | "conversation_mode" | "correction_policy">) { this.coach?.updateDelivery(plan); if(this.schoolScope) this.schoolScope.level=plan.level; }
  deliveryFluent() { return this.coach?.deliveryFluent() ?? false; }
  fluentByDeclaration() { return this.coach?.fluentByDeclaration() ?? false; }
  observedFluent() { return this.coach?.observedFluent() ?? false; }
  unheardTargets() { return this.coach?.unheardTargets() ?? []; }
  repetitionOnlyTargets() { return this.coach?.repetitionOnlyTargets() ?? []; }
  knownAssistedOnlyTargets() { return this.coach?.knownAssistedOnlyTargets() ?? []; }
  knownImitationOnlyTargets() { return this.coach?.knownImitationOnlyTargets() ?? []; }

  submitToolResult(call: ToolCall, saved: boolean, result?: Message) {
    if (call.id) this.toolReplies.get(call.id)?.(result ?? { saved });
  }

  close(reason?: string) {
    if (this.closed) return;
    this.closureReason = reason;
    this.closed = true;
    this.lifetime.abort();
    this.generation?.abort();
    this.detachSoniox();
    this.events.end();
  }

  // A pending model request with no audio is not playback. Learners can
  // still add a word to their answer while the teacher is thinking.
  private schoolPlaying() {
    return !!this.vad && this.adaptive && !this.holdOutputForInterrupt &&
      this.setup.realtimeInputConfig?.activityHandling !== "NO_INTERRUPTION" &&
      (Date.now() < this.audioUntil || !this.tutorPlaybackDrained());
  }

  // Let a completed reply finish its last syllables while the next answer
  // starts generating. The session plays both in FIFO order, with no timer.
  private finishTail(text: string) {
    if (!this.vad || !this.adaptive || this.generation || this.holdOutputForInterrupt ||
        !this.playbackRemainingMs || this.audioUntil > Date.now() + 600) return false;
    const ms = this.playbackRemainingMs();
    return ms > 0 && ms <= 600 && shortLessonAnswer(text) && !teacherPacing(text) && !teacherVoiceChoice(text);
  }

  private interrupt(cause: Extract<GeminiEvent, {type:"interrupted"}>["cause"] = "prompt") {
    this.vad?.resetOverlap();
    this.coach?.tutorInterrupted();
    const pauseMs = this.pauseStarted === null ? undefined : Date.now() - this.pauseStarted;
    this.pauseStarted = null;
    this.candidateSuppressed = false;
    this.holdOutputForInterrupt = this.adaptive;
    this.generation?.abort();
    this.generation = null;
    this.audioUntil = 0;
    this.speechFrames = 0;
    this.events.discard((event) => event.type === "audio");
    this.events.push({ type: "interrupted", pause_ms: pauseMs, cause });
  }

  private incidental(text: string, final = true) {
    if (!this.barge) return false;
    const playing = this.adaptive ? this.schoolPlaying() : this.tutorBusy();
    if (this.barge.ignore(text, {playing, final})) return true;
    if (!playing || !this.adaptive || lessonCommand(text)) return false;
    // A short answer to a question or a repetition exercise is a full turn.
    // Other overlap needs sustained speech, not just an STT endpoint.
    if (final && this.barge.expectsAnswer()) return false;
    if (final && !this.bufferedTranscription) this.vad?.retain(text);
    return true;
  }

  private transcription(event: { error_code?: number; error_type?: string; tokens?: { text?: string; is_final?: boolean; end_ms?: number }[] }) {
    if (event.error_code || event.error_type) {
      const code = event.error_type || String(event.error_code);
      console.warn("Teacher pilot Soniox", /^[a-z0-9_]{1,64}$/.test(code) ? code : "provider_error");
      void this.recoverSoniox(this.fallback?.transcribe && /^[a-z0-9_]{1,64}$/.test(code) ? "soniox_" + code : "soniox_provider_error");
      return;
    }
    let partial = "";
    for (const token of event.tokens ?? []) {
      const text = token.text ?? "";
      const recognizedInterruption = this.speechFrames >= RECOGNIZED_SPEECH_SECONDS &&
        this.tutorBusy();
      if (!this.vad && this.adaptive && this.setup.realtimeInputConfig?.activityHandling !== "NO_INTERRUPTION" &&
          (this.pauseStarted !== null || recognizedInterruption) &&
          !ENDPOINTS.has(text) && !this.incidental(this.learnerText + partial + text, false) && /[\p{L}\p{N}]/u.test(text)) {
        this.interrupt("draft");
      }
      if (text && !ENDPOINTS.has(text) && !this.learnerActive) {
        this.learnerActive = true;
        this.events.push({ type: "voice_activity", activity: "start", offset_ms: null });
      }
      if (ENDPOINTS.has(text) && token.is_final) {
        const utterance = this.learnerText.trim();
        this.learnerText = "";
        this.learnerActive = false;
        if (this.learnerEndMs > 0) this.pruneAudioBackup(this.learnerEndMs);
        this.learnerEndMs = 0;
        if (!utterance || this.incidental(utterance)) continue;
        if (this.vad && this.adaptive && this.tutorBusy() && this.setup.realtimeInputConfig?.activityHandling !== "NO_INTERRUPTION" &&
            !this.finishTail(utterance)) this.interrupt("final");
        this.events.push({ type: "voice_activity", activity: "end", offset_ms: null });
        this.hear(utterance);
      } else if (token.is_final) {
        this.learnerText += text;
        if (text && Number.isFinite(token.end_ms)) this.learnerEndMs = Math.max(this.learnerEndMs, token.end_ms!);
      }
      else partial += text;
    }
    // Review the whole recognition update, not the first word of an aside.
    // A finalized endpoint above has already cleared learnerText.
    const draft = this.learnerText + partial;
    if (this.schoolPlaying() && lessonCommand(draft) && !this.incidental(draft, false)) this.interrupt("draft");
    if (partial && !this.incidental(draft, false)) this.events.push({ type: "interim_transcript", text: this.learnerText + partial });
  }

  private scopeRedirects = 0;
  private previousSchoolReply():string {
    for (let i=this.history.length-1;i>=0;i--) {
      const turn=this.history[i];
      if (turn.role==="assistant" && typeof turn.content==="string" && turn.content.trim()) return turn.content.trim();
    }
    return "";
  }
  private optionExpires = 0;
  private voiceQuestionExpires = 0;
  offerNoa() {
    const blue=this.config.blue;
    if(!blue || blue.failed || blue.chosen || blue.blueVoice!=="daniel" || this.closed ||
       this.tutorBusy() || this.learnerActive || this.waitingForLearner(Date.now()))return false;
    this.launch(OFFER_NOA,false,true);
    return true;
  }
  private waitUntil = 0;
  waitingForLearner(now:number){return now<this.waitUntil;}

  private syncTeacherVoice() {
    const blue = this.config.blue;
    const instruction = this.setup.systemInstruction;
    if (!blue || !instruction?.parts) return;
    const voice = blue.failed ? (["Amos", "Adrian"].includes(this.config.voice) ? "daniel" : "noa") : blue.blueVoice;
    this.setup.systemInstruction = { ...instruction, parts: instruction.parts.map(part =>
      part.text ? { ...part, text: teacherVoicePersona(part.text, voice) } : part) };
  }

  private launch(text: string, learner = false, offering = false, trialOpening = false) {
    if (!text.trim() || this.closed) return;
    if (this.tutorBusy()) {
      if (learner && this.finishTail(text)) {
        this.pauseStarted = null;
        this.speechFrames = 0;
      } else this.interrupt(learner ? "final" : "prompt");
    }
    this.vad?.resetOverlap();
    this.barge?.startReply();
    if (this.vad) this.candidateSuppressed = false;
    // The recognizer has finalized the turn, and the next LLM request has not begun.
    // No extra provider call or delay; the coach consumes only the previous complete turn.
    let decision: CoachDecision | undefined;
    const restricted = learner && this.schoolScope ? restrictedSchoolTopic(text) : undefined;
    // Honor a clear stop in a mixed request without passing the restricted
    // topic to any model. The original learner transcript remains in the meter.
    const mixedStop = restricted && schoolScopeEndRequest(text);
    if (mixedStop) text = "Please end the call now.";
    const scopeTopic = mixedStop ? undefined : restricted;
    const canRespond = learner && !scopeTopic && !mixedStop && !explicitLearnerStop(text);
    const consent=canRespond && Date.now()<this.optionExpires ? offerAnswer(text) : undefined;
    const answeringVoiceQuestion=canRespond && Date.now()<this.voiceQuestionExpires;
    this.voiceQuestionExpires=0;
    this.optionExpires=0;
    if(learner)this.waitUntil=0;
    const pacing=canRespond && this.config.schoolVad ? teacherPacing(text) : undefined;
    if(pacing==="wait"){
      this.waitUntil=Date.now()+15000;
      this.coach?.tutorInterrupted();
      return;
    }
    if(pacing && this.config.blue && !this.config.blue.failed)this.config.blue.slow=pacing==="slow";
    const voiceRequest = answeringVoiceQuestion && (namedBlueVoice(text) || /^(?:גבר|בן|בת|אישה|קול גברי|קול נשי)[.!?, ]*$/u.test(text.trim()))
      ? "אפשר "+text.trim() : answeringVoiceQuestion && offerAnswer(text)==="yes" ? "קול אחר" : text;
    const voiceReply = offering ? OFFER_NOA : consent==="yes" ? teacherVoiceReply("אפשר לדבר עם נועה?", this.config.blue)
      : consent==="no" ? "בסדר, נמשיך עם אותו קול." : canRespond && (this.config.blue || this.schoolScope || this.schoolFaq)
      ? teacherVoiceReply(voiceRequest, this.config.blue) : undefined;
    this.syncTeacherVoice();
    // For this rehearsal, help belongs to the scene controller. Keep the
    // ordinary stop, scope, voice and verified service handlers available.
    const restaurantTurn = this.restaurant && !scopeTopic && !mixedStop && !voiceReply &&
      (canRespond || (!learner && trialOpening));
    // The same local reply path as an FAQ: no grading, LLM, or tool action.
    const faq = voiceReply ?? (canRespond && this.schoolFaq ? schoolFaqReply(text, this.schoolFaq) : undefined)
      ?? (canRespond && this.schoolScope && !restaurantTurn ? schoolConversationHelp(text,this.previousSchoolReply()) : undefined);
    const scene = restaurantTurn && !faq ? this.restaurant : undefined;
    if (scopeTopic || faq) this.coach?.tutorInterrupted();
    if (learner) this.schoolScope?.trialInvite?.observe(text);
    if (learner && this.coach && !scopeTopic && !faq && !scene) {
      const started = performance.now();
      try {
        if (!this.tutorPlaybackDrained()) this.coach.tutorInterrupted();
        decision = this.coach.observeLearner(text);
        const { directive, ...details } = decision;
        this.events.push({ type: "lesson_coach", details: {
          ...details, applied: (decision.mode === "active" || decision.immediate_imitation === true) && !!directive, elapsed_ms: performance.now() - started,
          ...(directive ? { directive: directive.slice(0, 900) } : {}),
        } });
      } catch {
        // Observation must not prevent a lesson from continuing.
        console.warn("Lesson coach observation failed");
      }
    }
    const generation = new AbortController();
    this.generation = generation;
    // An optional, separately configured assessor gets only the ambiguous final turn.
    // Shadow never waits; active is bounded and must be separately validated.
    const semanticInput = faq || scene ? undefined : this.coach?.takeSemanticCandidate();
    const reply = scene
      ? this.answerRestaurant(learner ? scene.reply(text) : scene.opening(), generation.signal)
      : this.answerWithCoach(text, generation.signal, decision, semanticInput, scopeTopic, learner, faq, trialOpening);
    void reply.catch(error => {
      if (!generation.signal.aborted) {
        const message = error instanceof Error ? error.message : "";
        const cause = /^(?:restaurant_voice_unavailable|openrouter_(?:\d{3}|stream)|inworld_(?:\d{3}|stream)|google_tts_(?:\d{3}|empty|invalid_audio))$/.test(message) ? message : "cascade_response_failed";
        console.warn("Teacher pilot response failed", cause);
        this.close(cause);
      }
    }).finally(() => {
      if (this.generation === generation) this.generation = null;
    });
  }

  private async answerRestaurant(turn: RestaurantTurn, signal: AbortSignal) {
    const lines = turn.order
      ? [{ speaker: "waiter" as const, text: await this.restaurantConfirmation(turn.order, signal) }]
      : turn.lines;
    let previousSpeaker: "coach" | "waiter" | undefined;
    for (const { speaker, text } of lines) {
      if (signal.aborted) return;
      if (previousSpeaker && previousSpeaker !== speaker) {
        const pauseMs = 380;
        this.audioUntil = Math.max(Date.now(), this.audioUntil) + pauseMs;
        this.events.push({ type: "audio", pcm24k: new Uint8Array(48 * pauseMs) });
      }
      this.events.push({ type: "transcript", role: "tutor", text, rawText: text, sceneSpeaker: speaker });
      const piper = speaker === "waiter" && typeof this.config.restaurantWaiter === "object"
        ? this.config.restaurantWaiter : undefined;
      await this.speak(text, signal, false, this.restaurant?.voiceFor(speaker, this.config.blue?.blueVoice), piper);
      previousSpeaker = speaker;
    }
    if (!signal.aborted) {
      if (turn.order) this.restaurant?.markServed();
      this.events.push({ type: "transcript", role: "tutor", text: "", finished: true });
      this.events.push({ type: "turn_complete" });
    }
  }

  private async restaurantConfirmation(order: NonNullable<RestaurantTurn["order"]>, signal: AbortSignal) {
    const drink = order.drink + (order.withoutIce ? " without ice" : "");
    const choices = [`Here's your ${drink}.`, `Here you go. One ${drink}.`, `There you are. One ${drink}.`];
    try {
      const res = await this.request(LLM_URL, {
        method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        headers: { Authorization: "Bearer " + this.config.openrouterKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.config.model, max_tokens: 12,
          messages: [
            { role: "system", content: "You are a waiter. Pick the most natural line to say after receiving this order. Return just its number, 1, 2, or 3." },
            { role: "user", content: choices.map((line, index) => `${index + 1}. ${line}`).join("\n") },
          ],
          ...modelRoute(this.config, true),
        }),
      });
      if (res.ok) {
        const result = await res.json() as { choices?: { message?: { content?: string } }[] };
        const id = result.choices?.[0]?.message?.content?.trim() ?? "";
        if (/^[123]$/.test(id)) return choices[Number(id) - 1];
      }
    } catch {
      // A provider problem must not change the learner's order or role.
    }
    return choices[0];
  }

  private async answerWithCoach(text: string, signal: AbortSignal, decision?: CoachDecision, input?: SemanticInput, scopeTopic?: ReturnType<typeof restrictedSchoolTopic>, learner = false, faq?: string, trialOpening = false) {
    const toolNames = (this.setup.tools ?? []).flatMap(group => group.functionDeclarations ?? []).map(tool => tool.name);
    if (learner && toolNames.includes("record_lesson_summary") && toolNames.includes("end_session") && explicitLearnerStop(text) && !signal.aborted) {
      // Do not generate another exercise or a fabricated recap after a clear
      // request to stop. Use the existing end_session path and truthful meter
      // fallback; its already-saved learning evidence remains untouched.
      const reply = "בסדר, נסיים כאן. להתראות!";
      this.history.push({role:"user",content:text},{role:"assistant",content:reply});
      this.events.push({type:"transcript",role:"tutor",text:reply,rawText:reply});
      await this.speak(reply,signal);
      if (signal.aborted) return;
      this.coach?.tutorCompleted(reply);
      this.events.push({type:"transcript",role:"tutor",text:"",finished:true});
      await this.waitForTool({id:crypto.randomUUID(),name:"end_session",args:{reason:"caller_requested"}},signal);
      if (!signal.aborted) this.events.push({type:"turn_complete"});
      return;
    }
    if (scopeTopic && !signal.aborted) {
      // Do not give restricted requests to the conversation model or its later
      // history. No extra LLM round-trip, score, or account consequence here.
      const reply = schoolScopeQuestion(this.scopeRedirects++, this.schoolScope?.level);
      this.events.push({type:"school_scope_redirect", direction:"input", topic:scopeTopic});
      this.history.push({role:"user",content:"[Continue a neutral English exercise.]"});
      this.events.push({type:"transcript",role:"tutor",text:reply,rawText:reply});
      await this.speak(reply,signal);
      if (signal.aborted) return;
      this.history.push({role:"assistant",content:reply});
      this.coach?.tutorCompleted(reply);
      this.events.push({type:"transcript",role:"tutor",text:"",finished:true});
      this.events.push({type:"turn_complete"});
      return;
    }
    if (faq && !signal.aborted) {
      // A verified service FAQ must never trigger tools or count as practice.
      if(faq!==OFFER_NOA) this.history.push({role:"user",content:text});
      this.events.push({type:"transcript",role:"tutor",text:faq,rawText:faq});
      await this.speak(faq,signal);
      if (signal.aborted) return;
      if(faq!==OFFER_NOA) this.history.push({role:"assistant",content:faq});
      this.events.push({type:"transcript",role:"tutor",text:"",finished:true});
      this.events.push({type:"turn_complete"});
      return;
    }
    if (decision?.mode === "active" && decision.recovery_reply && !this.coach?.deliveryFluent() && !signal.aborted) {
      // Narrow local recovery; no repeat/LLM delay, no invented assessment. The
      // same normal TTS, transcript, history and interruption pipeline is used.
      const reply = spokenHebrewText(decision.recovery_reply);
      this.history.push({ role: "user", content: text });
      this.events.push({ type: "transcript", role: "tutor", text: reply, rawText: reply });
      await this.speak(reply, signal);
      if (signal.aborted) return;
      this.history.push({ role: "assistant", content: reply });
      this.coach?.tutorCompleted(reply);
      this.events.push({ type: "transcript", role: "tutor", text: "", finished: true });
      this.events.push({ type: "turn_complete" });
      return;
    }
    let guidance = decision?.mode === "active" || decision?.immediate_imitation ? decision.directive : undefined;
    if (this.semantic && input && decision?.outcome === "unknown") {
      const settings = this.semantic;
      const observe = async () => {
        const started = Date.now();
        const result = await assessSemantic(input, settings.model, this.config.openrouterKey, signal, this.request);
        const directive = semanticDirective(result, input);
        if (!signal.aborted) this.events.push({ type: "lesson_coach_semantic", details: {
          version: "semantic-v1", turn: decision.turn, mode: settings.mode,
          outcome: result?.outcome ?? "unavailable", confidence: result?.confidence ?? "low",
          applied: settings.mode === "active" && decision.mode === "active" && !!directive,
          elapsed_ms: Date.now() - started, ...(directive ? { directive: directive.slice(0, 900) } : {}),
        } });
        return directive;
      };
      if (settings.mode === "active" && decision.mode === "active") guidance = [guidance, await observe()].filter(Boolean).join(" ") || undefined;
      else void observe().catch(() => {}); // no extra wait or teacher self-report in shadow
    }
    const invite = learner && !signal.aborted && !this.learnerActive && !confusedLearner(text) && !scopeTopic
      ? await this.schoolScope?.trialInvite?.take(decision,
        successfulTrialChoice(String(this.history.at(-1)?.content ?? ""), text)) : undefined;
    if (!signal.aborted) await this.answer(text, signal, [guidance, decision ? this.coach?.deliveryGuidance() : undefined].filter(Boolean).join(" ") || undefined, learner && confusedLearner(text), invite, trialOpening);
  }

  private async answer(text: string, signal: AbortSignal, guidance?: string, confusion = false, invite?: string, trialOpening = false) {
    const originalSystem = this.setup.systemInstruction?.parts?.map((part) => part.text ?? "").join("\n") ?? "";
    const scopedSystem = this.schoolScope ? originalSystem.replace(SCHOOL_SCOPE_FINAL, "") : originalSystem;
    const deliverySystem = (this.schoolScope || this.coach?.mode === "active") && this.coach?.deliveryFluent() ? fluentDeliverySystem(scopedSystem) : scopedSystem;
    const system = this.coach?.learnerLedThread() ? learnerLedTopicSystem(deliverySystem) : deliverySystem;
    const tools = (this.setup.tools ?? []).flatMap((group) => group.functionDeclarations ?? [])
      .map(({ name, description, parameters }) => ({
        type: "function", function: { name, description, parameters: parameters ?? { type: "object" } },
      }));
    // A scripted opening is not learner evidence. Keep the spoken-output
    // guards, but neither advertise nor dispatch tools during this turn.
    const lessonSpeech = tools.some(tool => tool.function.name === "record_lesson_summary");
    const chirpMixedLesson = lessonSpeech && this.config.speech === "google" && this.config.voice.startsWith("chirp-mix-");
    const completedReply = !!this.schoolScope && this.history.some(m=>m.role==="assistant" && typeof m.content==="string" && m.content.trim());
    const interruptedOpening = !!this.schoolScope && this.schoolAudioStarted && !completedReply;
    const repeatedIntroduction = (completedReply || interruptedOpening) &&
      !/(?:מי (?:אתה|את|מדבר|מדברת)|מה (?:השם|שמך)|איך קוראים|איזה (?:בית ספר|שירות)|who (?:are you|is this)|your name|what (?:school|service)|(?:is this|are you) speakcall|(?:זה|כאן) ספיקול)/i.test(text);
    if (this.coach?.deliveryFluent() && this.schoolScope) this.schoolScope.level = "fluent";
    if (interruptedOpening && repeatedIntroduction) {
      guidance = [guidance, "The opening was interrupted after audio started. Do not restart the welcome, introduce yourself or repeat the scene setup. Respond to the latest learner turn directly. If it only echoes a greeting, ask one short practice question. Do not assume they heard or completed the exercise."].filter(Boolean).join(" ");
    }
    const utterance = { role: "user", content: text };
    this.history.push(utterance);
    let spokenText = "";
    let attempt: "primary" | "fallback" = this.config.trialRoute && this.config.trialFallback && this.fallback?.reply ? "fallback" : "primary";
    let limitedSince: number | null = null;
    // A learning observation is bookkeeping, not an audible answer. Some
    // upstream routes reject a further request containing the tool envelope.
    // For production school only, once the observation was handled, ask for a
    // plain spoken continuation without another grading tool opportunity.
    let learningContinuation = false;
    let directSpeechRetry = false;
    let priorBookkeepingSpeech = "";
    for (let step = 0; step < 5;) {
      const continuationGuidance = directSpeechRetry
        ? "APPLICATION CONTINUATION: the application has already processed the last tool request. Follow the actual result, including any required confirmation. Respond only in brief spoken words. Do not repeat actions, call tools, disclose internal fields or claim an unconfirmed outcome."
        : learningContinuation
        ? "APPLICATION CONTINUATION: the background learning observation has been handled. Do not call any tools, repeat the assessment, mention scores or claim mastery. Answer the learner's latest actual request directly in a brief natural spoken response. Do not repeat spoken words already delivered: " + JSON.stringify(priorBookkeepingSpeech.slice(-500))
        : undefined;
      const input = {
        messages: [{ role: "system", content: [system, ...this.context, ...(guidance ? [guidance] : []), ...(lessonSpeech ? [LESSON_SPOKEN_CONTRACT, ...(confusion ? [CONFUSION_GUIDANCE] : [])] : []), ...(chirpMixedLesson ? [CHIRP_MIXED_PRONUNCIATION] : []),
          ...(trialOpening ? ["APPLICATION OPENING: Speak only the requested short greeting and one practice question. No learner has answered yet. Do not assess, summarize, invoke tools or end the call. Wait for their answer."] : []),
          ...(continuationGuidance ? [continuationGuidance] : []),
          ...(this.schoolScope ? [SCHOOL_SCOPE_FINAL] : [])].join("\n\n") }, ...(learningContinuation ? spokenHistory(this.history) : this.history)],
        ...(tools.length && !trialOpening && !learningContinuation ? { tools } : {}),
        temperature: this.config.temperature ?? this.setup.generationConfig?.temperature,
        max_tokens: 300,
      };
      const openRouter = () => this.request(LLM_URL, {
        method: "POST", signal, headers: {
          Authorization: "Bearer " + this.config.openrouterKey, "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...input,
          ...(attempt === "primary" && this.config.trialRoute && (trialOpening || learningContinuation) ? { tool_choice: "none" } : {}),
          model: attempt === "primary" ? this.config.model
            : this.config.model === "openai/gpt-4.1-mini" ? "google/gemini-2.5-flash" : "openai/gpt-4.1-mini",
          stream: true, stream_options: { include_usage: true }, ...modelRoute(this.config, attempt === "primary"),
        }),
      });
      const calls = new Map<number, GeneratedTool>();
      let fullText = "";
      let pending = "";
      let spoken = "";
      let speech = Promise.resolve();
      let filteredText = "";
      let scopeBlocked = false;
      let repairedRefusal = false;
      let strippedIdentity = false;
      let internalSpeechBlocked = false;
      let safeHistory = "";
      const queueSpeech = (chunk: string) => {
        if (signal.aborted || scopeBlocked || internalSpeechBlocked) return;
        if (this.schoolScope?.trial && unsolicitedTrialPitch(chunk, text)) return;
        if (lessonSpeech) {
          const guarded = lessonSpeechPrefix(chunk);
          internalSpeechBlocked = guarded.leaked;
          chunk = stripSpokenLessonScore(guarded.text);
          if (!chunk.trim()) return;
        }
        safeHistory += chunk;
        if (this.schoolScope) {
          if (repeatedIntroduction) {
            let clean = repeatedSchoolGreeting(chunk);
            if (interruptedOpening) {
              clean = clean.replace(/^(?:שלום|היי)[.! ,]*$/u,"")
                .replace(/^(?:(?:שלום|היי)[!, ]+)?אני י\p{M}*נקי(?:[.!]\s*|$)/u,"");
              // Suppress only a verbatim Hebrew scene announcement that has
              // already begun playing, never an exercise or a requested replay.
              if (this.openingScene && clean.startsWith(this.openingScene) &&
                  !/(?:שוב|פעם נוספת|חזור|תחזר|לא שמעתי|repeat|again)/i.test(text))
                clean = clean.slice(this.openingScene.length).trim();
            }
            if (clean !== chunk.trim()) strippedIdentity = true;
            chunk = clean;
            if (strippedIdentity) {
              chunk = chunk.replace(/^אני י\p{M}*נקי[.!]\s*/u,"").trim();
            }
            if (!chunk) return;
          }
          // Inspect complete speech chunks before either transcript or TTS.
          // The original streaming timing is unchanged for allowed sentences.
          const topic = restrictedSchoolTopic(chunk);
          if (topic) {
            scopeBlocked = true;
            this.events.push({type:"school_scope_redirect",direction:"output",topic});
            chunk = schoolScopeEndRequest(text) || /APPLICATION (?:CLOCK|NOTE):.*(?:ending|goodbye)/i.test(text)
              ? "להתראות!" : schoolScopeQuestion(this.scopeRedirects++,this.schoolScope.level);
          }
          if (!topic && stockSchoolRefusal(chunk)) {
            // Drop the rest of the stale redirect, including any exercise
            // it would repeat. Keep explicit end controls available.
            scopeBlocked = true;
            repairedRefusal = true;
            if (filteredText.trim()) return;
            chunk = schoolScopeEndRequest(text) || /APPLICATION (?:CLOCK|NOTE):.*(?:ending|goodbye)/i.test(text)
              ? "להתראות!" : refusalRecovery(text,this.previousSchoolReply())
                ?? schoolScopeQuestion(this.scopeRedirects++,this.schoolScope.level);
          }
          filteredText += (filteredText ? " " : "") + chunk.trim();
        }
        if (invite && !scopeBlocked && !internalSpeechBlocked && chunk.trim() && !this.learnerActive && !signal.aborted) {
          const message = invite;
          invite = undefined;
          // Fixed sentence and normal tutor response form one ordinary, interruptible
          // speaking turn. Keep the model's next exercise question at the end.
          this.events.push({type:"transcript",role:"tutor",text:message,rawText:message});
          filteredText = message + " " + filteredText;
          speech = speech.then(async () => {
            await this.speak(message, signal);
            if (!signal.aborted) spoken += (spoken ? " " : "") + message;
          });
          void speech.catch(() => {});
        }
        if (this.schoolScope) this.events.push({type:"transcript",role:"tutor",text:chunk,rawText:chunk});
        const speak = spokenHebrewText(chunk.trim());
        if (!speak) return;
        speech = speech.then(async () => {
          await this.speak(speak, signal);
          if (!signal.aborted) spoken += (spoken ? " " : "") + speak;
        });
        void speech.catch(() => {});
      };
      let providerError = false;
      const direct = this.fallback?.directReply;
      const fallbackWithoutTools = !!direct && attempt === "fallback" && step > 0;
      try {
        let response: Response;
        if (direct && attempt === "primary") response = await direct(directSpeechRetry ? { ...input, speechOnly: true } : input, signal);
        else if (attempt === "fallback" && this.fallback?.reply) {
          const fallbackInput = direct ? {
            ...input,
            ...(fallbackWithoutTools ? { tools: undefined } : {}),
            messages: input.messages.map((message: Message) => {
              if (!Array.isArray(message.tool_calls)) return message;
              return { ...message, tool_calls: message.tool_calls.map(({ id, type, function: fn }: GeneratedTool) =>
                ({ id, type, function: fn })) };
            }),
          } : input;
          response = await this.fallback.reply(fallbackInput, signal);
          if (this.config.trialRoute) this.events.push({ type:"usage", usage:{cascade_llm_usd:null, trial_backup:true} });
        } else response = await openRouter();
        providerError = true;
        if (!response.ok) {
          if (response.status === 429) {
            void this.reportRateLimit(response, attempt);
          } else void response.body?.cancel().catch(() => {});
          throw new Error("openrouter_" + response.status);
        }
        for await (const line of lines(response)) {
          if (!line.startsWith("data:") || line === "data: [DONE]") continue;
          const event = JSON.parse(line.slice(5).trim());
          if (event.error) {
            const rateLimited = event.error.code === 429 || event.error.metadata?.error_type === "rate_limit_exceeded";
            if (rateLimited) this.events.push({ type: "cascade_rate_limited", attempt, upstreamReported: !!(event.provider || event.error.metadata?.provider_name) });
            const streamFailure = Object.assign(new Error("openrouter_stream"), {
              providerCode: safeProviderCode(event.error.code) ?? safeProviderCode(event.error.metadata?.error_type),
            });
            throw streamFailure;
          }
          if (event.usage) this.events.push({ type: "usage", usage: {
            cascade_llm_usd: event.usage.cost ?? null, cascade_input_tokens: event.usage.prompt_tokens,
            cascade_output_tokens: event.usage.completion_tokens,
          } });
          const delta = event.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            fullText += delta.content;
            pending += delta.content;
            if (!this.schoolScope) this.events.push({ type: "transcript", role: "tutor", text: delta.content, rawText: delta.content });
            const boundary = pending.match(/^[\s\S]*?[.!?…](?:\s|$)/);
            if (boundary) {
              queueSpeech(boundary[0]);
              pending = pending.slice(boundary[0].length);
            }
          }
          for (const part of delta.tool_calls ?? []) {
            const current = calls.get(part.index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
            current.id += part.id ?? "";
            current.function.name += part.function?.name ?? "";
            current.function.arguments += part.function?.arguments ?? "";
            if (direct && attempt === "primary" && part.geminiPart) current.geminiPart = part.geminiPart;
            calls.set(part.index, current);
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        // Log only a categorical provider/HTTP outcome, never prompt, tool
        // values, caller data, provider response body or credentials.
        if (this.schoolScope) {
          this.events.push({ type: "cascade_llm_diagnostic", attempt, ...llmFailureDetails(error), step, learningContinuation });
        }
        const failedAt = Date.now();
        // One paid, budgeted retry after a completed action. Retain Google's
        // signed result for confirmation but never dispatch another tool.
        if (attempt === "primary" && direct && this.schoolScope && step > 0 &&
            !spokenText.trim() && !learningContinuation && !directSpeechRetry &&
            error instanceof Error && error.message === "gemini_direct_empty") {
          directSpeechRetry = true;
          continue;
        }
        if (attempt === "primary") {
          if (!providerError && !this.fallback?.reply) throw error;
          if (!fullText && (!direct || (!!this.fallback?.reply && !spokenText.trim()))) {
            if (this.config.trialRoute && this.fallback?.reply) this.config.trialFallback = true;
            limitedSince = failedAt;
            attempt = "fallback";
            continue;
          }
        }
        if (!this.fallback?.reply || direct) await speech;
        if (signal.aborted) return;
        if (spoken) this.history.push({ role: "assistant", content: spoken });
        else if (step === 0 && this.history.at(-1) === utterance) this.history.pop();
        this.finishLlmUnavailable(fullText ? failedAt : limitedSince ?? failedAt, signal);
        return;
      }
      if (pending) queueSpeech(pending);
      if (strippedIdentity && !filteredText && !calls.size && !internalSpeechBlocked && !signal.aborted)
        queueSpeech("נמשיך מאיפה שעצרנו?");
      await speech;
      if (signal.aborted) return;
      const receivedText = !!fullText.trim();
      if (this.schoolScope) fullText = filteredText;
      else if (lessonSpeech) fullText = safeHistory;
      if (scopeBlocked && !repairedRefusal) utterance.content = "[Continue a neutral English exercise.]";
      // Recover an assessment serialized as text once, without allowing
      // tool execution or sending protocol fields to the voice provider.
      if (this.config.trialRoute && this.schoolScope && !trialOpening && !learningContinuation &&
          !fullText.trim() && internalSpeechBlocked && !calls.size && step < 4) {
        this.events.push({type:"cascade_llm_diagnostic", attempt, kind:"protocol_as_text", step, learningContinuation});
        learningContinuation = true;
        step++;
        continue;
      }
      if ((trialOpening || learningContinuation || directSpeechRetry || (this.config.trialRoute && step === 0 && !calls.size)) && !fullText.trim()) {
        // A successful HTTP response containing only protocol text or no
        // audible answer is not a successful learner turn. Give the existing
        // bounded fallback one opportunity to answer without tools.
        const kind = !this.config.trialRoute ? "empty_spoken_continuation"
          : (trialOpening ? "opening_" : learningContinuation ? "continuation_" : "reply_") +
            (receivedText ? "filtered" : calls.size ? "tool_only" : "empty");
        this.events.push({ type: "cascade_llm_diagnostic", attempt, kind, step, learningContinuation });
        if (attempt === "primary" && (!direct || (!!this.fallback?.reply && !spokenText.trim()))) {
          attempt = "fallback";
          if (this.config.trialRoute && this.fallback?.reply) this.config.trialFallback = true;
          limitedSince = Date.now();
          continue;
        }
        this.finishLlmUnavailable(limitedSince ?? Date.now(), signal);
        return;
      }
      spokenText += " " + fullText;
      // Preserve explicit ending control; do not persist tool results from a
      // response whose spoken content was rejected.
      const toolCalls = trialOpening || learningContinuation || directSpeechRetry || fallbackWithoutTools ? [] : [...calls.values()].filter((call) =>
        call.id && tools.some((tool) => tool.function.name === call.function.name) &&
        (!scopeBlocked || call.function.name === "end_session"));
      const finishDeliveredTurn = () => {
        this.history.push({ role: "assistant", content: [priorBookkeepingSpeech, fullText].filter(Boolean).join(" ") });
        this.coach?.tutorCompleted(spokenText);
        this.events.push({ type: "transcript", role: "tutor", text: "", finished: true });
        this.events.push({ type: "turn_complete" });
      };
      if (!toolCalls.length) return finishDeliveredTurn();
      const toolExchange: Message[] = [{ role: "assistant", content: fullText || null, tool_calls: toolCalls }];
      for (const call of toolCalls) {
        let args: Message;
        try { args = JSON.parse(call.function.arguments); } catch { args = {}; }
        const result = await this.waitForTool({ id: call.id, name: call.function.name, args }, signal);
        if (signal.aborted) return;
        toolExchange.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
      }
      if (this.schoolScope && toolCalls.every(call => call.function.name === "report_learning_batch")) {
        // Scope narrowly: the observation is already processed exactly once.
        // A plain continuation must never invoke account, email, billing or
        // other side-effect tools, and may not repeat the grading action.
        // Luna can return a complete spoken question AND the assessment.
        // Once played, the next turn belongs to the learner. A second request
        // here can legitimately return nothing and used to demote the call.
        if (this.config.trialRoute && /[?？]["'”’»)]*$/u.test(spoken.trim())) {
          return finishDeliveredTurn();
        }
        priorBookkeepingSpeech = [priorBookkeepingSpeech, fullText].filter(Boolean).join(" ");
        learningContinuation = true;
        this.events.push({ type: "cascade_learning_continuation" });
      } else {
        this.history.push(...toolExchange);
      }
      limitedSince = null;
      step++;
    }
    this.events.push({ type: "turn_complete" });
  }

  private finishLlmUnavailable(since: number, signal: AbortSignal) {
    if (signal.aborted) return;
    if (this.fallback?.reply) {
      this.events.push({ type: "cascade_llm_unavailable", since });
      return;
    }
    // Preserve the existing no-fallback pilot/notice behavior instead of
    // emitting the production-only terminal event.
    this.events.push({ type: "cascade_unavailable", since });
    const pcm8k = new Int16Array(noticePcm("overload").buffer);
    const pcm24k = new Int16Array(pcm8k.length * 3);
    for (let i = 0; i < pcm8k.length; i++) pcm24k.fill(pcm8k[i], i * 3, i * 3 + 3);
    this.audioUntil = Math.max(Date.now(), this.audioUntil) + pcm8k.length / 8;
    this.events.push({ type: "audio", pcm24k: new Uint8Array(pcm24k.buffer), notice: true });
    if (!signal.aborted) this.events.push({ type: "turn_complete" });
  }

  private async reportRateLimit(response: Response, attempt: "primary" | "fallback") {
    let upstreamReported = false;
    const reader = response.body?.getReader();
    if (reader) {
      const timer = setTimeout(() => { void reader.cancel().catch(() => {}); }, 250);
      try {
        const decoder = new TextDecoder();
        let json = "";
        let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            const body = JSON.parse(json + decoder.decode());
            upstreamReported = !!body?.error?.metadata?.provider_name;
            break;
          }
          bytes += value.byteLength;
          if (bytes > 8192) break;
          json += decoder.decode(value, { stream: true });
        }
      } catch {
      } finally {
        clearTimeout(timer);
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    this.events.push({ type: "cascade_rate_limited", attempt, upstreamReported });
  }

  private waitForTool(call: ToolCall, signal: AbortSignal): Promise<Message> {
    return new Promise((resolve) => {
      const id = call.id!;
      const finish = (result: Message) => {
        this.toolReplies.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () => finish({ saved: false });
      // Only this QA tool can conduct a bounded private multi-turn collection.
      const timer = setTimeout(abort, call.name === "direct_payment_test" ? 120000 : 8000);
      this.toolReplies.set(id, finish);
      signal.addEventListener("abort", abort, { once: true });
      this.events.push({ type: "tool_call", calls: [call] });
    });
  }

  private async speak(text: string, signal: AbortSignal, notice = false, sceneVoice?: BlueVoice, piper?: PiperWaiter) {
    // A queued sentence may reach the synthesis chain after a barge-in.
    if (signal.aborted) return;
    let noted = false;
    const utterance = text;
    const emitAudio = (pcm24k: Uint8Array) => {
      if (!noted && pcm24k.byteLength && utterance===VOICE_CLARIFICATION) this.voiceQuestionExpires=Date.now()+20000;
      if (!noted && pcm24k.byteLength && utterance===OFFER_NOA) this.optionExpires=Date.now()+14000;
      if (!noted && pcm24k.byteLength) {
        if (this.schoolScope && !notice && !signal.aborted) {
          this.schoolAudioStarted = true;
          if (!this.openingScene)
            this.openingScene = repeatedSchoolGreeting(text).match(/^היום (?:נזמין|נתרגל|נלמד) [א-ת ״׳]{1,65}[.!]/u)?.[0] ?? "";
        }
        this.barge?.spoken(utterance, Date.now(), Math.max(Date.now(), this.audioUntil));
        noted = true;
      }
      this.audioUntil = Math.max(Date.now(), this.audioUntil) + pcm24k.byteLength / 48;
      this.events.push({ type: "audio", pcm24k, ...(notice ? { notice: true } : {}) });
    };
    if (this.schoolScope || this.config.blue)
      text = addressSpeech(utterance, this.config.blue?.address);
    if (piper) {
      const audio = await piper.synthesize(text, signal);
      if (signal.aborted) return;
      if (!audio.byteLength || audio.byteLength % 2) throw Error("restaurant_voice_unavailable");
      emitAudio(audio);
      return;
    }
    const blue = this.config.blue;
    if (sceneVoice && (!blue || blue.failed || this.speechFallbackIndex !== null)) {
      throw Error("restaurant_voice_unavailable");
    }
    if (blue && !blue.failed && this.speechFallbackIndex === null) {
      let sent = false;
      try {
        const requested = sceneVoice ?? blue.blueVoice;
        const delivery = sceneVoice ? { ...blue, blueVoice: sceneVoice } : blue;
        await streamSchoolBlue(this.request, delivery, text, signal, pcm => {
          if (signal.aborted) return;
          if (!sceneVoice && !sent && blue.pendingChoice === requested && requested === blue.blueVoice) {
            blue.pendingChoice = undefined;
            blue.onChoice?.(requested);
          }
          sent = true;
          emitAudio(pcm);
        });
        return;
      } catch {
        if (signal.aborted) return;
        if (sceneVoice) throw Error("restaurant_voice_unavailable");
        blue.failed = true;
        this.syncTeacherVoice();
        text = failedVoiceReply(text);
        this.fallback?.report("blue", sent ? "blue_partial" : "blue_to_inworld");
        // Never replay an audible prefix. Resume on Inworld next turn.
        if (sent) return;
      }
    }
    const configured = this.config.fallbackVoices;
    const voices = configured?.filter(v => (this.config.speech==="soniox"?v.provider!=="soniox"||v.voice!==this.config.voice:!this.config.googleKey||v.provider!=="google"||v.voice!==this.config.voice));
    const legacy = configured === undefined && !this.config.googleKey ? this.fallback?.speak : undefined;
    const canFallback = !!(voices?.length || legacy);
    if(this.speechFallbackIndex===null&&this.config.speech==="soniox"){
      try{
        const pcm24k=await synthesizeSonioxMixed(this.request,this.config.sonioxKey,this.config.voice,text,
          AbortSignal.any([signal,AbortSignal.timeout(12000)]),this.config.speed);
        if(signal.aborted)return;
        this.events.push({type:"usage",usage:{cascade_tts_usd:estimateSonioxSpeechUsd(pcm24k.byteLength)}});
        emitAudio(pcm24k);return;
      }catch(error){
        if(signal.aborted)return;
        if(!canFallback)throw error;
        this.speechFallbackIndex=-1;
        this.fallback?.report("soniox","soniox_tts_primary_failed");
      }
    }
    if (this.speechFallbackIndex === null && this.config.googleKey) {
      try {
        const pcm24k = await synthesizeGoogleStandard(
          this.request, this.config.googleKey, this.config.voice, text,
          AbortSignal.any([signal, AbortSignal.timeout(12000)]), this.config.speed,
        );
        if (signal.aborted) return;
        this.events.push({ type: "usage", usage: { cascade_tts_usd: estimateGoogleSpeechUsd(this.config.voice, text) } });
        emitAudio(pcm24k);
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (!canFallback) throw error;
        this.speechFallbackIndex = -1;
        this.fallback?.report("google", "google_tts_primary_failed");
      }
    }
    if (this.speechFallbackIndex === null) {
      for (let attempt = 0; ; attempt++) {
        let played = false;
        let retryDelay = 350;
        const firstAudio = new AbortController();
        const timeout = canFallback ? setTimeout(() => firstAudio.abort(), 4000) : undefined;
        try {
          const requestSignal = canFallback ? AbortSignal.any([signal, firstAudio.signal]) : signal;
          const response = await this.request(SPEECH_URL, {
            method: "POST", signal: requestSignal, headers: { Authorization: "Basic " + this.config.inworldKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              text:inworldSpeechText(text,this.config.inworldModel??"inworld-tts-2-flash",this.config.speechLanguage), voiceId: this.config.voice, modelId: this.config.inworldModel??"inworld-tts-2-flash",
              ...(this.config.speechLanguage==="he"||this.config.speechLanguage==="en"?{language:this.config.speechLanguage}:{}),
              audioConfig: { audioEncoding: "PCM", sampleRateHertz: 24000, speakingRate: this.config.speed },
            }),
          });
          if (!response.ok) {
            const retryAfter = response.headers.get("Retry-After");
            if (retryAfter) retryDelay = Math.max(retryDelay,
              /^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now() || 0);
            void response.body?.cancel().catch(() => {});
            throw new Error("inworld_" + response.status);
          }
          this.events.push({ type: "usage", usage: { cascade_tts_usd: text.length * (this.config.inworldModel==="inworld-tts-2"?25:15) / 1_000_000 } });
          for await (const line of lines(response)) {
            if (signal.aborted) return;
            if (!line) continue;
            const event = JSON.parse(line);
            if (event.error || event.result?.error) throw new Error("inworld_stream");
            if (!event.result?.audioContent) continue;
            const pcm24k = b64decode(event.result.audioContent);
            if (!pcm24k.length || pcm24k.length % 2) throw new Error("inworld_stream");
            clearTimeout(timeout);
            played = true;
            emitAudio(pcm24k);
          }
          if (!played && canFallback) throw new Error("inworld_empty");
          return;
        } catch (error) {
          clearTimeout(timeout);
          if (signal.aborted) return;
          if (!canFallback) throw error;
          const reason = error instanceof Error && /^inworld_(?:\d{3}|stream|empty)$/.test(error.message) ? error.message : "inworld_request_failed";
          this.fallback?.report("inworld", reason);
          if (!played && attempt === 0 && retryDelay <= 500) {
            await sleep(retryDelay, signal);
            continue;
          }
          this.speechFallbackIndex = -1;
          if (legacy) this.fallback?.report("inworld", "inworld_switched_to_google");
          if (played) return;
          break;
        } finally {
          clearTimeout(timeout);
        }
      }
    }
    const chain = voices ?? (legacy ? [{ provider: "google" as const, voice: undefined }] : []);
    for (let index = Math.max(0, this.speechFallbackIndex ?? 0); index < chain.length; index++) {
      const { provider, voice } = chain[index];
      try {
        const deadline = legacy ? signal : AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        const pcm24k = provider === "soniox"
          ? await synthesizeSoniox(this.request, this.config.sonioxKey, voice!, text, deadline, this.config.speed)
          : voice && (this.config.fallbackGoogleKey || this.config.googleKey)
            ? await synthesizeGoogleStandard(this.request, (this.config.fallbackGoogleKey || this.config.googleKey)!, voice, text, deadline, this.config.speed)
            : await this.fallback?.speak?.(text, deadline, voice);
        if (signal.aborted) return;
        if (!pcm24k?.length) throw new Error("tts_empty");
        if (!legacy && this.speechFallbackIndex !== index) this.fallback?.report(provider, "tts_fallback_selected");
        this.speechFallbackIndex = index;
        const cost = provider === "soniox" ? estimateSonioxSpeechUsd(pcm24k.byteLength) : estimateGoogleSpeechUsd(voice, text);
        this.events.push({ type: "usage", usage: { cascade_tts_usd: cost } });
        emitAudio(pcm24k);
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (legacy) throw error;
        this.fallback?.report(provider, "tts_fallback_failed");
      }
    }
    throw new Error("tts_fallback_exhausted");
  }
}
