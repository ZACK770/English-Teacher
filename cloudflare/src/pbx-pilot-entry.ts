import { adminSessionIdentity } from "./admin-auth";
import { type Env } from "./env";
import { pilotSettingsPage } from "./pbx-pilot-settings-page";
import { pilotLab } from "./pbx-pilot-lab";
import { pilotLog } from "./pbx-pilot-log";
export { CallSession } from "./call";

export default {
  async fetch(request: Request, env: Env & { ADMIN_DB?: D1Database }, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const transportConfigured = env.PBX_CASCADE_PILOT === "1" && !!env.TEST_TEACHER_CHANNEL_ID &&
      !!env.PBX_PILOT_SONIOX_KEY && !!env.PBX_PILOT_OPENROUTER_KEY;
    if (path === "/healthz") {
      if (!transportConfigured) return Response.json({ ok: true, configured: false });
      const call = env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" });
      return call.fetch(new Request(new URL("/v1/internal/pilot-ready", url)));
    }
    const dashboardPath = "/dashboard/pilot-888";
    if (path === "/pilot-settings" && request.method === "GET") {
      return Response.redirect("https://speakcall.app" + dashboardPath, 302);
    }
    if ((path === dashboardPath || path.startsWith(dashboardPath + "/")) &&
        (url.hostname === "speakcall.app" || url.hostname === "speakool.net")) {
      if (path === dashboardPath && request.method === "GET") {
        if (url.searchParams.get("embedded") !== "1") return Response.redirect(url.origin + "/dashboard/crm?view=voice-lab", 302);
        return pilotSettingsPage();
      }
      const trial = path === dashboardPath + "/trial";
      if ((trial || request.method !== "GET") && request.headers.get("Origin") !== url.origin) {
        return new Response("Forbidden", { status: 403 });
      }
      if (!env.ADMIN_DB) return new Response("Pilot settings unavailable", { status: 503 });
      const identity = await adminSessionIdentity(request, env.ADMIN_DB);
      if (!identity) return new Response("Unauthorized", { status: 401 });
      if (identity.role !== "owner") return new Response("Forbidden", { status: 403 });
      if (trial) {
        if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
        if (env.PBX_CASCADE_PILOT !== "1" || !env.PBX_PILOT_ADMIN_TOKEN) return new Response("Pilot trial unavailable", { status: 503 });
        return env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" }).fetch(
          new Request(new URL("/v1/internal/voice-trial", url), {
            headers: { Upgrade: "websocket", Authorization: "Bearer " + env.PBX_PILOT_ADMIN_TOKEN },
          }),
        );
      }
      if (path === dashboardPath + "/preview" && request.method === "POST") {
        if (env.PBX_CASCADE_PILOT !== "1" || !env.PBX_PILOT_ADMIN_TOKEN) return new Response("Pilot preview unavailable", { status: 503 });
        return env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" }).fetch(
          new Request(new URL("/v1/internal/voice-preview", url), {
            method: request.method, body: request.body, headers: { Authorization: "Bearer " + env.PBX_PILOT_ADMIN_TOKEN },
          }),
        );
      }
      if (path !== dashboardPath + "/settings") return pilotLab(request, env, path.slice(dashboardPath.length + 1));
      if (!["GET", "PUT"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
      if (!env.PBX_PILOT_ADMIN_TOKEN) return new Response("Pilot settings unavailable", { status: 503 });
      const headers = new Headers();
      headers.set("Authorization", "Bearer " + env.PBX_PILOT_ADMIN_TOKEN);
      const settingsUrl = new URL("/v1/admin/pilot/settings", url);
      if (request.method === "GET" && url.searchParams.get("export") === "1") settingsUrl.searchParams.set("export", "1");
      const settingsRequest = new Request(settingsUrl, {
        method: request.method,
        headers,
        body: request.method === "PUT" ? await request.arrayBuffer() : undefined,
      });
      return env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" }).fetch(settingsRequest);
    }
    if (path === "/v1/admin/pilot/settings") {
      const call = env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" });
      return call.fetch(request);
    }
    if (path !== "/v1/technoline/pilot") return new Response("Not found", { status: 404 });
    const trace = (...args: Parameters<typeof pilotLog>) => { if (ctx) ctx.waitUntil(pilotLog(...args)); };
    if (!transportConfigured) {
      trace(env, "not_configured");
      return new Response("Pilot not configured", { status: 503 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      trace(env, "missing_upgrade");
      return new Response("Expected WebSocket", { status: 426 });
    }
    trace(env, "upgrade_arrived");
    const headers = new Headers(request.headers);
    headers.delete("Authorization");
    headers.delete("X-Shared-Router");
    headers.delete("X-Portal-Customer");
    headers.delete("X-Portal-Teacher");
    headers.set("X-Profile", "isaac-basic");
    const call = env.CALLS.get(env.CALLS.idFromName("extension-888"), { locationHint: "weur" });
    try {
      const response = await call.fetch(new Request(request, { headers }));
      if (response.status !== 101) trace(env, "durable_rejected", { status: response.status });
      return response;
    } catch (error) {
      trace(env, "durable_failed");
      throw error;
    }
  },
};
