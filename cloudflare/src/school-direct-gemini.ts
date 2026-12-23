import type { Env } from "./env";
import { acquireGeminiBudget } from "./gemini-budget";

export const SCHOOL_DIRECT_MODEL = "gemini-3.5-flash";
const MAX_OUTPUT = 300;

export type GeminiPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
};
type GeminiTool = { id: string; function: { name: string }; geminiPart?: GeminiPart };
type Turn = { role: string; content?: string | null; tool_calls?: GeminiTool[]; tool_call_id?: string };
export type SchoolDirectInput = {
  messages: Record<string, unknown>[];
  tools?: { function: { name: string; description?: string; parameters: Record<string, unknown> } }[];
  temperature?: number;
  speechOnly?: boolean;
};

function functionResult(content: string) {
  const parsed: unknown = JSON.parse(content);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown> : { result: parsed };
}

function nativeInput(input: SchoolDirectInput) {
  const system: GeminiPart[] = [];
  const contents: { role: "user" | "model"; parts: GeminiPart[] }[] = [];
  const priorTools = new Map<string, GeminiTool>();
  const append = (role: "user" | "model", parts: GeminiPart[]) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const message of input.messages as Turn[]) {
    const parts = message.content ? [{ text: message.content }] : [];
    if (message.role === "system") system.push(...parts);
    else if (message.role === "user") append("user", parts);
    else if (message.role === "assistant") {
      const native: GeminiPart[] = [];
      for (const call of message.tool_calls ?? []) {
        priorTools.set(call.id, call);
        if (call.geminiPart) native.push(call.geminiPart);
      }
      append("model", [...parts, ...native]);
    } else if (message.role === "tool" && message.tool_call_id) {
      const tool = priorTools.get(message.tool_call_id);
      if (!tool) continue;
      const response = functionResult(message.content ?? "null");
      const call = tool.geminiPart?.functionCall;
      if (call) append("user", [{ functionResponse: { name: call.name, response, ...(call.id ? { id: call.id } : {}) } }]);
      else system.push({ text: "Completed application action (do not repeat): " + JSON.stringify({ name: tool.function.name, response }) });
    }
  }
  return {
    systemInstruction: { parts: system },
    contents,
    ...(input.tools?.length ? { tools: [{ functionDeclarations: input.tools.map(({ function: { parameters, ...tool } }) =>
      ({ ...tool, parametersJsonSchema: parameters })) }] } : {}),
    ...(input.speechOnly && input.tools?.length ? { toolConfig: { functionCallingConfig: { mode: "NONE" } } } : {}),
    generationConfig: { maxOutputTokens: MAX_OUTPUT, temperature: input.temperature, thinkingConfig: { thinkingLevel: "MINIMAL" } },
  };
}

function estimatedUsd(inputTokens: number, outputTokens: number) {
  return (1.50 * inputTokens + 9 * outputTokens) / 1_000_000;
}

export async function schoolDirectGeminiReply(env: Env, key: string, input: SchoolDirectInput, signal: AbortSignal, request: typeof fetch) {
  signal.throwIfAborted();
  const body = JSON.stringify(nativeInput(input));
  const stop = new AbortController();
  let cost = 0;
  const release = await acquireGeminiBudget(env, () => cost, reason => stop.abort(new Error(reason)), { paid: true });
  try {
    const deadline = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(5000)]);
    deadline.throwIfAborted();
    const inputEstimate = Math.ceil(new TextEncoder().encode(body).byteLength / 3);
    cost = estimatedUsd(inputEstimate, MAX_OUTPUT);
    const response = await request(`https://generativelanguage.googleapis.com/v1beta/models/${SCHOOL_DIRECT_MODEL}:generateContent`, {
      method: "POST", signal: deadline, headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("gemini_direct_" + response.status);
    }
    const result = await response.json<{
      candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    }>();
    const usage = result.usageMetadata;
    const prompt_tokens = usage?.promptTokenCount ?? inputEstimate;
    const completion_tokens = (usage?.candidatesTokenCount ?? MAX_OUTPUT) + (usage?.thoughtsTokenCount ?? 0);
    cost = estimatedUsd(prompt_tokens, completion_tokens);
    const chunks = (result.candidates?.[0]?.content?.parts ?? []).flatMap<object>((part, index) => {
      if (part.functionCall?.name) return [{ choices: [{ delta: { tool_calls: [{
        index, id: crypto.randomUUID(), function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) },
        geminiPart: part,
      }] } }] }];
      if (!part.thought && part.text?.trim()) return [{ choices: [{ delta: { content: part.text } }] }];
      return [];
    });
    if (!chunks.length) {
      const reason = result.candidates?.[0]?.finishReason;
      const blocked = result.promptFeedback?.blockReason || (reason && !["STOP","MAX_TOKENS","MALFORMED_FUNCTION_CALL","UNEXPECTED_TOOL_CALL"].includes(reason));
      throw new Error(blocked ? "gemini_direct_blocked" : "gemini_direct_empty");
    }
    return new Response([...chunks, { usage: { cost, prompt_tokens, completion_tokens } }]
      .map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join(""));
  } finally {
    await release();
  }
}
