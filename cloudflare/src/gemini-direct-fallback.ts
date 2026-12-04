import type { Env } from "./env";
import { acquireGeminiBudget, GeminiBudgetError } from "./gemini-budget";
import { geminiKeyForCall } from "./gemini-key";

type Json = Record<string, any>;
export const SCHOOL_DIRECT_MODEL = "gemini-2.5-flash-lite";
export const SCHOOL_DIRECT_BACKUP_MODEL = "gemini-2.5-flash";
// Official Gemini Developer API text-token published standard-rate estimates.
const modelPrices: Record<string, readonly [number, number]> = {
  [SCHOOL_DIRECT_MODEL]: [0.1, 0.4],
  [SCHOOL_DIRECT_BACKUP_MODEL]: [0.3, 2.5],
};
export type DirectGeminiCredential = { key: string; tier: "default" | "paid" };

function object(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function resultObject(value: unknown): Json {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return object(parsed) ? parsed : { result: parsed };
  } catch { return { result: "Recorded application response unavailable" }; }
}

/** Cross-provider function envelopes cannot carry invented Google signatures.
 * Keep the genuine native parts exactly as returned by Google. Completed
 * foreign tool actions become application context, never new calls. */
export function directGeminiInput(input: Json, model: string): Json {
  const system: Json[] = [];
  const contents: { role: "user" | "model"; parts: Json[] }[] = [];
  const previousCalls = new Map<string, { name: string; native?: Json }>();
  const completed: Json[] = [];
  let currentForeignTool = false;
  const append = (role: "user" | "model", parts: Json[]) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const message of Array.isArray(input.messages) ? input.messages : []) {
    const text = typeof message.content === "string" ? message.content : "";
    if (message.role === "system") { if (text) system.push({ text }); continue; }
    if (message.role === "user") { if (text) { append("user", [{ text }]); currentForeignTool = false; } continue; }
    if (message.role === "assistant") {
      const parts: Json[] = text ? [{ text }] : [];
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      // Gemini 3 requires the real signature on the first call of each step.
      // A parallel group may have it on the first call only.
      const native = calls.length && calls.every((call: Json) =>
        call.directGeminiModel === model && object(call.directGeminiPart?.functionCall));
      for (const call of calls) {
        const name = String(call.function?.name ?? "");
        const part = native ? call.directGeminiPart as Json : undefined;
        if (typeof call.id === "string" && name) previousCalls.set(call.id, { name, native: part });
        if (part) parts.push(part);
      }
      append("model", parts);
      continue;
    }
    if (message.role === "tool") {
      const call = previousCalls.get(String(message.tool_call_id ?? ""));
      if (!call) continue;
      const response = resultObject(message.content);
      if (call.native) {
        const id = call.native.functionCall.id;
        append("user", [{ functionResponse: { name: call.name, response, ...(id ? { id } : {}) } }]);
      } else {
        completed.push({ tool: call.name, result: response });
        currentForeignTool = true;
      }
    }
  }
  if (completed.length) system.push({ text: "APPLICATION HISTORY: the following tool actions were already processed. Do not repeat them or claim a different result. Continue the current learner request: " + JSON.stringify(completed.slice(-12)).slice(0, 6000) });
  // A backup model must not replay actions already completed by another model
  // in the current learner turn. It gets only a plain spoken continuation.
  if (currentForeignTool) system.push({ text: "Finish the current spoken response without invoking another tool. The completed application action above is authoritative." });
  const declarations = !currentForeignTool && Array.isArray(input.tools) ? input.tools.filter((x: Json) => x.type === "function" && object(x.function)).map((x: Json) => x.function) : [];
  return {
    ...(system.length ? { systemInstruction: { parts: system } } : {}), contents,
    ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
    generationConfig: {
      maxOutputTokens: Math.max(1, Math.min(512, Number.isFinite(input.max_tokens) ? Math.floor(input.max_tokens) : 300)),
      ...(typeof input.temperature === "number" ? { temperature: input.temperature } : {}),
      thinkingConfig: { thinkingBudget: 0 },
      ...(!declarations.length && input.response_format?.type === "json_object" ? { responseMimeType: "application/json" } : {}),
    },
  };
}

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/** Native Google generateContent, same configured model/teacher prompt and
 * tools. Only text/function results are returned to the existing cascade;
 * Soniox recognition and the selected speech provider remain untouched. */
export async function directGeminiReply(key: string, model: string, input: Json, signal: AbortSignal,
  onCost: (cost: number) => void, request: typeof fetch = fetch): Promise<Response> {
  if (!key || !Object.hasOwn(modelPrices, model)) throw new Error("gemini_direct_unconfigured");
  const body = directGeminiInput(input, model);
  const response = await request(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error("gemini_direct_http"), { status: response.status });
  }
  const data: Json = await response.json();
  const usage = data.usageMetadata ?? {};
  const prompt = tokenCount(usage.promptTokenCount);
  const completion = tokenCount(usage.candidatesTokenCount) + tokenCount(usage.thoughtsTokenCount);
  const [inputPrice, outputPrice] = modelPrices[model];
  // Conservative fallback estimate if provider usage metadata is missing.
  const cost = (prompt || Math.ceil(JSON.stringify(body).length / 3)) * inputPrice / 1_000_000 +
    (completion || body.generationConfig.maxOutputTokens) * outputPrice / 1_000_000;
  onCost(cost);
  const parts: Json[] = Array.isArray(data.candidates?.[0]?.content?.parts) ? data.candidates[0].content.parts : [];
  const content = parts.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join("");
  const calls = parts.filter(part => object(part.functionCall) && typeof part.functionCall.name === "string")
    .map((part, index) => ({ index, id: `direct-${crypto.randomUUID()}`, type: "function", function: {
      name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}),
    }, directGeminiPart: part, directGeminiModel: model }));
  if (!content.trim() && !calls.length) throw new Error("gemini_direct_empty");
  const delta = { content, ...(calls.length ? { tool_calls: calls } : {}) };
  return new Response("data: " + JSON.stringify({ choices: [{ delta }], usage: { cost, prompt_tokens: prompt, completion_tokens: completion, cost_basis: prompt && completion ? "gemini_usage_metadata_estimate" : "estimated_token_budget" } }) + "\n\ndata: [DONE]\n");
}

/** Use the existing verified key tier and spending/concurrency guard for each
 * fully buffered fallback request, report its actual/estimated cost once. */
export async function budgetedDirectGeminiReply(env: Env, callId: string, adCall: boolean, model: string,
  input: Json, signal: AbortSignal, request: typeof fetch = fetch, credential?: DirectGeminiCredential): Promise<Response> {
  const selected = credential ?? await geminiKeyForCall(env, callId, adCall);
  if (!selected.key) throw new Error("gemini_direct_unconfigured");
  signal.throwIfAborted();
  const stop = new AbortController();
  let cost = 0;
  let release: () => Promise<void>;
  try {
    release = await acquireGeminiBudget(env, () => cost, reason => stop.abort(new Error(reason)), { paid: selected.tier === "paid" });
  } catch (error) {
    if (error instanceof GeminiBudgetError) throw Object.assign(new Error("gemini_direct_budget_denied"), { status: error.status, code: error.reason });
    throw new Error("gemini_direct_budget_denied");
  }
  try {
    const deadline = AbortSignal.any([signal, stop.signal]);
    deadline.throwIfAborted();
    // Count a conservative token estimate if an already-started provider
    // request never returns its usage metadata (timeout / ambiguous outcome).
    const [inputPrice, outputPrice] = modelPrices[model] ?? [0, 0];
    const outputLimit = Math.max(1, Math.min(512, Number.isFinite(input.max_tokens) ? Math.floor(input.max_tokens) : 300));
    cost = Math.ceil(JSON.stringify(input).length / 3) * inputPrice / 1_000_000 + outputLimit * outputPrice / 1_000_000;
    return await directGeminiReply(selected.key, model, input, deadline, amount => { cost = amount; }, request);
  } finally { await release(); }
}
