import type { Env } from "./env";
import { budgetedDirectGeminiReply, SCHOOL_DIRECT_MODEL, SCHOOL_DIRECT_BACKUP_MODEL } from "./gemini-direct-fallback";

/** Reached only via the private named Worker service binding, never public
 * index.fetch. The caller cannot submit a key or arbitrary model/endpoint. */
export async function handleSchoolTextGateway(request: Request, env: Env, provider: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/ready" && request.method === "GET") {
    return Response.json({ ready: !!env.GEMINI_API_KEY && !!env.GEMINI_BUDGET });
  }
  if (url.pathname !== "/reply" || request.method !== "POST") return new Response(null, { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > 128_000) return new Response(null, { status: 413 });
  const raw = await request.text();
  if (raw.length > 128_000) return new Response(null, { status: 413 });
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  if (!body || Object.keys(body).some(key => !["model", "input"].includes(key)) ||
      ![SCHOOL_DIRECT_MODEL, SCHOOL_DIRECT_BACKUP_MODEL].includes(body.model) ||
      !body.input || typeof body.input !== "object" || Array.isArray(body.input) ||
      !Array.isArray(body.input.messages) || body.input.messages.length > 160 ||
      body.input.messages.some((message: any) => !message || !["system", "user", "assistant", "tool"].includes(message.role)) ||
      (body.input.tools !== undefined && (!Array.isArray(body.input.tools) || body.input.tools.length > 40))) {
    return new Response(null, { status: 400 });
  }
  // Pilot is a private test, never a fabricated paid school reservation. Use
  // the existing default direct key and the same account spending guard.
  try {
    return await budgetedDirectGeminiReply(env, "private-pilot", true, body.model, body.input, request.signal, provider,
      { key: env.GEMINI_API_KEY, tier: "default" });
  } catch (error) {
    const e = error as { status?: unknown; message?: unknown };
    const kind = typeof e.message === "string" && /^gemini_direct_(?:http|empty|unconfigured|budget_denied)$/.test(e.message)
      ? e.message : "gemini_direct_unavailable";
    const status = typeof e.status === "number" && Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 503;
    return Response.json({ kind }, { status });
  }
}
