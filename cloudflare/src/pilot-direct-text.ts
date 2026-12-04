import type { Env } from "./env";

export const PILOT_DIRECT_MODEL = "google/gemini-2.5-flash-lite";

export function pilotDirectEnabled(env: Env): boolean {
  return env.PBX_CASCADE_PILOT === "1" && env.SPEAKCALL_DIRECT_TEXT === "on";
}

/** No API key crosses the binding. The named primary entrypoint owns the
 * fixed provider/model allowlist, default-tier budget and cost accounting. */
export async function pilotDirectReply(env: Env, input: Record<string, unknown>, signal: AbortSignal, backup = false): Promise<Response> {
  if (!env.DIRECT_GEMINI_TEXT) throw new Error("gemini_direct_unconfigured");
  const response = await env.DIRECT_GEMINI_TEXT.fetch(new Request("https://internal.invalid/reply", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: backup ? "gemini-2.5-flash" : "gemini-2.5-flash-lite", input }),
  }));
  if (response.ok) return response;
  let kind = "gemini_direct_unavailable";
  try {
    const body = await response.json<{ kind?: string }>();
    if (body.kind && /^gemini_direct_(?:http|empty|unconfigured|budget_denied|unavailable)$/.test(body.kind)) kind = body.kind;
  } catch { /* never forward provider bodies or secrets */ }
  throw Object.assign(new Error(kind), { status: response.status });
}

export function nonretryablePilotDirect(error: unknown): boolean {
  const e = error as { status?: number; message?: string };
  return [400, 401, 402, 403, 429].includes(e?.status ?? 0) ||
    ["gemini_direct_unconfigured", "gemini_direct_budget_denied"].includes(e?.message ?? "");
}
