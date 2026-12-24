import { b64decode, b64encode } from "./audio";
import type { CoachEvent } from "./lesson-coach";
import type { SchoolScopeTopic } from "./school-scope";

export type GeminiEvent =
  | { type: "audio"; pcm24k: Uint8Array; notice?: true }
  | { type: "interrupted"; pause_ms?: number; cause?: "acoustic" | "draft" | "final" | "prompt" | "stt_failure" }
  | { type: "pilot_interruption"; phase: "candidate" | "resumed"; elapsed_ms: number }
  | { type: "transcript"; role: "learner" | "tutor"; text: string; rawText?: string; finished?: boolean; sceneSpeaker?: "coach" | "waiter" }
  | { type: "interim_transcript"; text: string }
  | { type: "voice_activity"; activity: "start" | "end"; offset_ms: number | null }
  | { type: "lesson_coach"; details: CoachEvent }
  | { type: "school_scope_redirect"; direction:"input"|"output"; topic:SchoolScopeTopic }
  | { type: "lesson_coach_semantic"; details: { version: string; turn: number; mode: string; outcome: string; confidence: string; applied: boolean; elapsed_ms: number } }
  | { type: "turn_complete" }
  | { type: "tool_call"; calls: ToolCall[] }
  | { type: "usage"; usage: Record<string, unknown> }
  | { type: "microsoft_transcription"; elapsed_ms: number; has_speech: boolean }
  | { type: "go_away"; detail: unknown }
  | { type: "cascade_rate_limited"; attempt: "primary" | "fallback"; upstreamReported: boolean }
  | { type: "cascade_unavailable"; since: number }
  | { type: "cascade_llm_unavailable"; since: number }
  | { type: "cascade_llm_diagnostic"; attempt: "primary" | "fallback"; kind: string; httpStatus?: number; providerCode?: string|number; step: number; learningContinuation: boolean }
  | { type: "cascade_learning_continuation" }
  | { type: "closed"; reason?: string };

export interface ToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/** Server-to-server Gemini Live client; events are delivered in arrival order. */
export class GeminiLive {
  private socket: WebSocket | null = null;
  private queue: GeminiEvent[] = [];
  private waiters: ((e: GeminiEvent) => void)[] = [];
  private closed = false;
  private generation = 0;
  private abort: AbortController | null = null;
  resumeHandle: string | null = null;

  constructor(private url: string, private key: string, private setup: unknown) {}

  async connect(timeoutMs = 20000): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Gemini connect timeout")), timeoutMs);
    });
    try {
      await Promise.race([this.open(), timer]);
    } catch (error) {
      this.close();
      if (error instanceof Error && error.message.startsWith("Gemini")) throw error;
      throw new Error("Gemini connect failed: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    this.abort = new AbortController();
    const response = await fetch(this.url.replace(/^wss:/, "https:") + "?key=" + encodeURIComponent(this.key), {
      headers: { Upgrade: "websocket" },
      signal: this.abort.signal,
    });
    const socket = response.webSocket;
    if (!socket) throw new Error(`Gemini upgrade failed: ${response.status}`);
    socket.accept();
    if (this.closed || generation !== this.generation) {
      socket.close(1000, "cancelled");
      throw new Error("Gemini connection cancelled");
    }
    this.socket = socket;
    const ack = new Promise<void>((resolve, reject) => {
      let acknowledged = false;
      let incoming: Promise<void> = Promise.resolve();
      socket.addEventListener("message", (message) => {
        incoming = incoming.then(async () => {
          if (this.closed || generation !== this.generation) return;
          const data = message.data as string | ArrayBuffer | Blob;
          const text = typeof data === "string" ? data : data instanceof Blob ? await data.text() : new TextDecoder().decode(data);
          let event: Record<string, any>;
          try {
            event = JSON.parse(text);
          } catch {
            return;
          }
          if (!acknowledged) {
            if ("setupComplete" in event) {
              acknowledged = true;
              resolve();
            } else {
              const detail = event.error?.message;
              reject(new Error("Gemini setup was not acknowledged" + (detail ? ": " + String(detail).slice(0, 200) : "")));
            }
            return;
          }
          this.dispatch(event);
        }).catch((error) => {
          reject(error);
          this.close();
        });
      });
      socket.addEventListener("close", (event) => {
        if (!acknowledged) reject(new Error(`Gemini closed during setup (${event.code}): ${event.reason.slice(0, 200)}`));
        this.finish();
      });
      socket.addEventListener("error", (event) => {
        const detail = event.error instanceof Error ? event.error.message : event.message;
        if (!acknowledged) reject(new Error("Gemini socket error" + (detail ? ": " + detail.slice(0, 200) : "")));
        this.finish();
      });
    });
    this.send(this.setup);
    await ack;
  }

  private dispatch(event: Record<string, any>) {
    if (event.error) { this.close(); return; }
    if (event.sessionResumptionUpdate) {
      const update = event.sessionResumptionUpdate;
      this.resumeHandle = update.resumable && update.newHandle ? String(update.newHandle) : null;
    }
    const usage = event.usageMetadata;
    if (usage) this.push({ type: "usage", usage });
    const server = event.serverContent ?? {};
    if (event.voiceActivity?.type) {
      const v = event.voiceActivity, seconds = Number(String(v.audioOffset ?? "").replace(/s$/, ""));
      this.push({ type: "voice_activity", activity: v.type === "ACTIVITY_START" ? "start" : "end", offset_ms: Number.isFinite(seconds) ? Math.round(seconds * 1000) : null });
    }
    if (server.interrupted) this.push({ type: "interrupted" });
    if (server.interimInputTranscription?.text) this.push({ type: "interim_transcript", text: String(server.interimInputTranscription.text) });
    for (const [key, role] of [["inputTranscription", "learner"], ["outputTranscription", "tutor"]] as const) {
      const text = String(server[key]?.text ?? "");
      if (text.trim() || text || server[key]?.finished) this.push({ type: "transcript", role, text: text.trim(), rawText: text, finished: server[key]?.finished === true });
    }
    for (const part of server.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) this.push({ type: "audio", pcm24k: b64decode(part.inlineData.data) });
    }
    const calls = event.toolCall?.functionCalls;
    if (calls?.length) this.push({ type: "tool_call", calls });
    if (server.turnComplete) this.push({ type: "turn_complete" });
    if ("goAway" in event) this.push({ type: "go_away", detail: event.goAway });
  }

  private push(event: GeminiEvent) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(event);
    else this.queue.push(event);
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.push({ type: "closed" });
  }

  next(): Promise<GeminiEvent> {
    const event = this.queue.shift();
    if (event) return Promise.resolve(event);
    if (this.closed) return Promise.resolve({ type: "closed" });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  send(payload: unknown) {
    if (!this.socket || this.closed) throw new Error("Gemini Live socket is not connected");
    this.socket.send(JSON.stringify(payload));
  }

  sendAudio(pcm16k: Uint8Array) {
    this.send({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: b64encode(pcm16k) } } });
  }

  startGreeting(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  }

  prompt(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  }

  addContext(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: false } });
  }

  submitToolResult(call: ToolCall, saved: boolean, result?: Record<string, unknown>) {
    this.send({
      toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: result ?? { saved } }] },
    });
  }

  close() {
    ++this.generation;
    this.abort?.abort();
    this.abort = null;
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close(1000, "done");
    } catch {
      /* already closed */
    }
    this.finish();
  }
}
