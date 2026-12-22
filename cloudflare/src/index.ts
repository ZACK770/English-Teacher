import { localChat } from "./admin-local-ai";
import {verifiedFixedDownload} from "./verified-fixed-google";
import {googleOnlyIvr,fixedGoogleDownload} from "./speakcall-google-ivr";
import { buyerQuoteAudioAdmin, processBuyerQuoteAudioWarmQueue } from "./buyer-quote-audio-admin";
import { salesGoogleAudioDownload } from "./sales-menu-audio";
import { menuNarrationPreview, processMenuPreviewQueue } from "./ivr-menu-preview";
import { directLab } from "./nedarim-direct-lab";
import { type Env, bearer, secureEqual, settings, HttpError } from "./env";
import { ingestEvent } from "./analytics";
import { dispatchPracticeReminders } from "./practice-reminders";
import { handleCallback } from "./pbx";
import { auditIvrRoutes, checkOwnerEntrance } from "./ivr-route-audit";
import { handleAdmin, handlePortal, handleStatic, publicNarration } from "./api";
import { handleWebhook } from "./payments";
import { listKevas, syncKevas } from "./keva-sync";
import { PaymentStore } from "./payments";
import { webTurn } from "./learn";
import { syncCrm } from "./crm";
import { cleanupCallbackQuota, dispatchCallbacks, submitCallback } from "./callbacks";
import { selectSalesOffers } from "./sales-offer";
import { isPhonePromotionPackage } from "./sales-offer-product";
import { startIntroAvailability, START_PACKAGE, START_INTRO_PRICE, START_RENEWAL_PRICE, START_MINUTES } from "./start-intro";
import { learnerVoice } from "./learner";
import { cleanupPortalAuth, phoneAuthStatus, portalAuth } from "./portal-auth";
import { legalBasePath, legalPageForPath } from "../../src/legalRoutes";
import { blogHtml, blogRoute, isBlogPath } from "../../src/blog/routes";
import { geminiBudgetStatus } from "./gemini-budget";
import { abandonedPaymentReportResponse, maybeRunAbandonedPaymentReport } from "./payment-abandoned-report";
import { releaseAbandonedPaymentOrders } from "./payment-abandoned-release";
import { dispatchVoicemails } from "./voicemails";
import { cleanupRecordings } from "./recordings";
import { adminAuth, adminIdentity, adminOwners, audit, requireOrigin } from "./admin-auth";
import { SubscriptionStore } from "./subscriptions";
import { BusinessStore } from "./business";
import { crmPeople } from "./crm-people";
import { callCostReport, callReviewReport, runCallReviews, syncCallReviewPhone } from "./call-review";
import { adminContentSafety, cleanupContentSafety } from "./content-safety";
import { providerBalances } from "./provider-balances";
import { dispatchProviderBalanceAlerts, PROVIDER_BALANCE_CRON } from "./provider-balance-alerts";
import { handleOps } from "./ops";
import { withRuntimeSettings } from "./runtime-settings";
export { CallSession } from "./call";
export { GeminiBudget } from "./gemini-budget";

async function handle(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const s = settings(env);
  const path = url.pathname.replace(/^\/english(\/|$)/, "/") || "/";
  if (path === "/v1/ops" || path.startsWith("/v1/ops/")) return handleOps(request, env, s, path);
  if (path === "/healthz") return Response.json({ status: "ok", service: "english-engine" });
  if (path === "/v1/public/analytics-config" && request.method === "GET") return Response.json({
    ga_measurement_id: /^G-[A-Z0-9]+$/.test(env.GA_MEASUREMENT_ID || "") ? env.GA_MEASUREMENT_ID : "",
    cf_beacon_token: /^[a-f0-9]{32}$/.test(env.CF_BEACON_TOKEN || "") ? env.CF_BEACON_TOKEN : "",
  }, { headers: { "Cache-Control": "no-store" } });
  if (path === "/v1/public/events" && request.method === "POST") return ingestEvent(request, env);
  if (path === "/status" || path === "/api/status") return Response.json({ service: "English school voice engine", health: "/healthz", websocket: "/v1/technoline/stream", status: "production" });
  if (path === "/readyz") {
    const configured = !!env.GEMINI_API_KEY && !!env.ADMIN_BEARER_SECRET;
    const db = await env.DB.prepare("SELECT COUNT(*) AS n FROM bots").first<{ n: number }>();
    return Response.json({ status: configured && db?.n ? "ready" : "not_ready", profiles: db?.n ?? 0 }, { status: configured && db?.n ? 200 : 503 });
  }
  if (path === "/v1/portal/voice") return learnerVoice(request, env);
  const auth = await portalAuth(request, env, path);
  if (auth) return auth;
  const streaming = path === "/v1/technoline/stream" || path.startsWith("/v1/technoline/stream/") || path === "/v1/technoline/router";
  if (streaming) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    if (s.enforceBearer && !secureEqual(bearer(request.headers.get("Authorization")), s.bearerSecret)) throw new HttpError(401, "Unauthorized");
    let profile: string | null = null;
    if (path.startsWith("/v1/technoline/stream/")) {
      profile = decodeURIComponent(path.slice("/v1/technoline/stream/".length).replace(/^bots\//, ""));
      if (!/^[a-z][a-z0-9-]{1,62}$/.test(profile)) throw new HttpError(404, "Unknown profile");
    }
    if (path === "/v1/technoline/router" && (!s.projectEnabled || !s.routerChannel)) throw new HttpError(503, "Router unavailable");
    const headers = new Headers(request.headers);
    headers.delete("X-Profile"); headers.delete("X-Shared-Router");
    headers.delete("X-Portal-Customer"); headers.delete("X-Portal-Teacher");
    if (profile) headers.set("X-Profile", profile);
    if (path === "/v1/technoline/router") headers.set("X-Shared-Router", "1");
    const stub = env.CALLS.get(env.CALLS.newUniqueId(), { locationHint: "weur" });
    return stub.fetch(new Request(request, { headers }));
  }
  if (path.startsWith("/v1/technoline/ivr/")) {
    return Response.json(await handleCallback(request, await withRuntimeSettings(env), s, path.slice("/v1/technoline/ivr/".length), ctx, googleOnlyIvr));
  }
  const verifiedAudio=path.match(/^\/v1\/technoline\/verified-google\/([a-z0-9-]+)\/([a-f0-9]{64})\.wav$/);
  if(verifiedAudio && ["GET","HEAD"].includes(request.method))return verifiedFixedDownload(request,env,verifiedAudio[1],verifiedAudio[2]);
  const fixedAudio=path.match(/^\/v1\/technoline\/fixed-google\/([a-f0-9]{64})\/([a-f0-9]{64})\.wav$/);
  if(fixedAudio && ["GET","HEAD"].includes(request.method))return fixedGoogleDownload(request,env,fixedAudio[1],fixedAudio[2]);
  const generalSalesAudio=path.match(/^\/v1\/technoline\/sales-audio\/(sales-google-[a-f0-9]{64})\/([a-f0-9]{64})\/(\d{1,12})\/([a-f0-9]{64})\.wav$/);
  if(generalSalesAudio&&["GET","HEAD"].includes(request.method))return salesGoogleAudioDownload(request,env,generalSalesAudio[1],generalSalesAudio[2],generalSalesAudio[3],generalSalesAudio[4]);
  const narration = path.match(/^\/v1\/technoline\/narrations\/([^/]+)\/([a-f0-9]{64})\.wav$/);
  if (narration && request.method === "GET") return publicNarration(env, decodeURIComponent(narration[1]), narration[2]);
  if (path === "/v1/payments/nedarim/webhook" && request.method === "POST") return Response.json(await handleWebhook(request, env));
  if (path.startsWith("/v1/admin/") || path.startsWith("/v1/progress/")) {
    if (path.startsWith("/v1/admin/auth/")) return adminAuth(request, env, path);
    const identity = await adminIdentity(request, env);
    if (!identity) throw new HttpError(401, "Unauthorized");
    if (!identity.bearer && request.method !== "GET") requireOrigin(request);
    if(path==="/v1/admin/local-ai"){
      if(identity.role!=="owner")throw new HttpError(403,"Owner required");
      return localChat(request,env);
    }
    if(path==="/v1/admin/buyer-quote-audio"){
      if(identity.role!=="owner")throw new HttpError(403,"Owner required");
      return buyerQuoteAudioAdmin(request,env,s,ctx);
    }
    if (path === "/v1/admin/ivr-menu-previews" || path.startsWith("/v1/admin/ivr-menu-previews/")) {
      if (identity.role !== "owner") throw new HttpError(403, "Owner required");
      return menuNarrationPreview(request, env, s, path);
    }
    const labResponse = await directLab(request,env,path,identity.role === "owner");
    if (labResponse) return labResponse;
    const safetyResponse = await adminContentSafety(request, env, path, identity);
    if (safetyResponse) return safetyResponse;
    const crmResponse = await crmPeople(request, env, path, identity);
    if (crmResponse) return crmResponse;
    const ownerResponse = await adminOwners(request, env, path, identity);
    if (ownerResponse) return ownerResponse;
    if (path === "/v1/admin/gemini-budget" && request.method === "GET") return geminiBudgetStatus(env);
    if (path === "/v1/admin/crm/provider-balances" && request.method === "GET") {
      if (identity.role !== "owner") throw new HttpError(403, "Forbidden");
      return providerBalances(env);
    }
    if (request.method === "GET" && ["/v1/admin/call-reviews", "/v1/admin/call-reviews/cost"].includes(path)) {
      if (identity.role !== "owner") throw new HttpError(403, "Forbidden");
      const report = path.endsWith("/cost") ? await callCostReport(env, url.searchParams.get("call_id") ?? "") : await callReviewReport(env);
      return Response.json(report, { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "/v1/admin/payments/abandoned-report") {
      if (identity.role !== "owner") throw new HttpError(403, "Forbidden");
      return abandonedPaymentReportResponse(request, env);
    }
    if (path === "/v1/admin/payments/abandoned-release" && request.method === "POST") {
      if (identity.role !== "owner") throw new HttpError(403, "Forbidden");
      let input: unknown;
      try { input = await request.json(); } catch { throw new HttpError(422, "Invalid JSON"); }
      return Response.json(await releaseAbandonedPaymentOrders(env, input), { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "/v1/admin/nedarim/kevas" && request.method === "GET") return listKevas(env);
    if (path === "/v1/admin/nedarim/kevas/sync" && request.method === "POST") return Response.json({ synced: await syncKevas(env, true) });
    if (path === "/v1/admin/portal-login/status" && request.method === "GET") return Response.json(await phoneAuthStatus(env));
    const response = await handleAdmin(request, env, s, path);
    if (response) return response;
  }
  if (path === "/v1/public/callback" && request.method === "POST") return submitCallback(request, env);
  if (path === "/v1/public/packages" && request.method === "GET") {
    // A public visitor is not individually eligible. Expose only the terms
    // of an actually available cohort, never a guessed remaining count.
    const intro = await startIntroAvailability(env.DB, "anonymous-public").catch(() => null);
    const items = (await new BusinessStore(env.DB).list("packages")).filter(p => !isPhonePromotionPackage(p.id) && p.active && p.product === "school").map(p => ({
      id: p.id, name: p.name, price_ils: p.price_ils, billing: p.billing, duration_months: p.duration_months,
      sessions_per_week: p.sessions_per_week ?? 7, tagline: p.tagline, recommended: p.recommended,
      max_payments: p.max_payments ?? 1, phone_enabled: p.phone_enabled,
      minutes: p.minutes, monthly_minutes: p.monthly_minutes, validity_days: p.validity_days,
      annual_price_ils: p.annual_price_ils, anchor_price_ils: p.anchor_price_ils, automated_purchase: p.automated_purchase,
      ...(intro && intro.remaining > 0 && p.id === START_PACKAGE && p.billing === "monthly" && p.price_ils === START_RENEWAL_PRICE &&
        p.minutes === START_MINUTES && p.monthly_minutes === START_MINUTES && p.first_month_price_ils === START_INTRO_PRICE
        ? {first_month_price_ils: START_INTRO_PRICE} : {}),
    }));
    return Response.json({ items }, {headers:{"Cache-Control":"no-store"}});
  }
  const turn = path.match(/^\/v1\/bots\/([a-z][a-z0-9-]{1,62})\/turn$/);
  if (turn && request.method === "POST") return webTurn(request, env, s, turn[1]);
  const portal = await handlePortal(request, env, path);
  if (portal) return portal;
  if (path.startsWith("/v1/")) return Response.json({ detail: "Not found" }, { status: 404 });
  if (env.ASSETS) {
    if (path.startsWith("/brand/")) {
      const brandUrl = new URL(request.url);
      brandUrl.pathname = path;
      return env.ASSETS.fetch(new Request(brandUrl, request));
    }
    const rawPath = url.pathname;
    const isAsset = rawPath.includes("/assets/") || /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|map)$/i.test(rawPath);

    if (isAsset) {
      const assetPath = rawPath.includes("/assets/")
        ? rawPath.slice(rawPath.indexOf("/assets/"))
        : "/" + rawPath.split("/").pop();
      const assetUrl = new URL(assetPath, request.url);
      const resp = await env.ASSETS.fetch(new Request(assetUrl));
      if (resp.status < 400) {
        const headers = new Headers(resp.headers);
        if (assetPath.endsWith(".js")) {
          headers.set("Content-Type", "application/javascript; charset=utf-8");
        } else if (assetPath.endsWith(".css")) {
          headers.set("Content-Type", "text/css; charset=utf-8");
        }
        return new Response(resp.body, { status: resp.status, headers });
      }
      return new Response("/* asset not found */", {
        status: 404,
        headers: { "Content-Type": assetPath.endsWith(".js") ? "application/javascript" : "text/plain" }
      });
    }

    const legalPage = request.method === "GET" ? legalPageForPath(rawPath) : undefined;
    const blogPage = request.method === "GET" ? blogRoute(rawPath) : undefined;
    if (request.method === "GET" && isBlogPath(rawPath) && !blogPage) {
      return Response.redirect(new URL(`${legalBasePath(rawPath)}/blog`, request.url).toString(), 302);
    }
    if (!legalPage && !blogPage) {
      const exactResp = await env.ASSETS.fetch(request);
      if (exactResp.status < 400) return exactResp;
    }

    if (request.method === "GET" && !path.startsWith("/v1/")) {
      const indexResp = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
      if (indexResp.ok) {
        let html = await indexResp.text();
        if (blogPage) html = blogHtml(html, blogPage);
        if (legalPage) {
          html = html.replace('<link rel="canonical" href="https://speakool.net/"', `<link rel="canonical" href="https://speakool.net/${legalPage}"`)
            .replace('<meta property="og:url" content="https://speakool.net/"', `<meta property="og:url" content="https://speakool.net/${legalPage}"`);
        }
        if (legalBasePath(rawPath)) html = html.replaceAll('"/assets/', '"/english/assets/');
        return new Response(html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0"
          },
        });
      }
    }
  }
  const asset = await handleStatic(request, env, path);
  if (asset) return asset;
  return Response.json({ detail: "Not found" }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const sitePath = url.pathname.replace(/^\/english(\/|$)/, "/");
    const isPageRequest = (request.method === "GET" || request.method === "HEAD") && !request.headers.get("Upgrade")
      && !/^\/(v1|api)(\/|$)/.test(sitePath) && !["/healthz", "/status", "/readyz"].includes(sitePath);
    const portalAlias = isPageRequest && (sitePath === "/portal" || sitePath === "/portal/");
    if (portalAlias) url.pathname = url.pathname.replace(/\/portal\/?$/, "/learn");
    if (portalAlias) return Response.redirect(url.toString(), 302);
    const path = url.pathname.replace(/^\/english(\/|$)/, "/");
    const log = request.method !== "GET" && (path.startsWith("/v1/admin/") || path.startsWith("/v1/progress/"));
    let actor = "anonymous";
    if (log) {
      if (path === "/v1/admin/auth/login") {
        try { const data = await request.clone().json() as { username?: unknown }; actor = typeof data.username === "string" ? data.username.trim().toLowerCase().slice(0, 64) : "anonymous"; } catch { /* invalid login */ }
      } else {
        try { actor = (await adminIdentity(request, env))?.username || actor; } catch { /* authentication will fail closed */ }
      }
    }
    let response: Response;
    try { response = await handle(request, env, ctx); }
    catch (error) {
      response = error instanceof HttpError ? Response.json({ detail: error.detail }, { status: error.status }) : Response.json({ detail: "Request failed" }, { status: 500 });
    }
    if (/^\/dashboard(?:\/(?:crm|local-ai)(?:\/|$)|\/?$)/.test(path) && response.headers.get("Content-Type")?.includes("text/html")) {
      const html = (await response.text()).replace(/<link\b[^>]*href=["']https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>/g, "");
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      response = new Response(html, { status: response.status, headers });
    }
    if (log) await audit(env, request, path, actor, response.status).catch(() => undefined);
    return response;
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === PROVIDER_BALANCE_CRON) {
      ctx.waitUntil(dispatchProviderBalanceAlerts(env, controller.scheduledTime).catch(() => console.warn("Provider balance check failed")));
      return;
    }
    if (controller.cron === "*/5 * * * *") {
      ctx.waitUntil(auditIvrRoutes(env).catch(() => undefined));
      ctx.waitUntil(checkOwnerEntrance(env).catch(()=>undefined));
      ctx.waitUntil(dispatchPracticeReminders(env).catch(() => console.warn("Practice reminders failed")));
      return;
    }
    if (controller.cron !== "*/10 * * * *") return;
    ctx.waitUntil(new SubscriptionStore(env.DB, env).tick().catch(() => undefined));
    ctx.waitUntil(processMenuPreviewQueue(env).catch(() => console.warn("Menu narration preview job failed")));
    ctx.waitUntil(processBuyerQuoteAudioWarmQueue(env).catch(() => console.warn("Buyer quote audio warm job failed")));
    ctx.waitUntil(syncCrm(env).catch(() => undefined));
    ctx.waitUntil((async () => {
      await syncKevas(env).catch(error => console.error("Keva sync failed", error));
      if (env.NEDARIM_API_KEY) await new PaymentStore(new BusinessStore(env.DB)).reconcile(env);
      // Do the bounded audit after ordinary reconciliation, avoiding an
      // overlapping scheduled report scan and a stale candidate snapshot.
      await maybeRunAbandonedPaymentReport(env).catch(() => console.warn("Abandoned payment report failed"));
    })().catch(() => console.error("Nedarim reconciliation failed")));
    ctx.waitUntil(withRuntimeSettings(env).then(async effective => {
      await selectSalesOffers(effective);
      await dispatchCallbacks(effective);
    }).catch(() => undefined));
    ctx.waitUntil(dispatchVoicemails(env).catch(() => undefined));
    ctx.waitUntil(cleanupRecordings(env).catch(() => console.warn("Recording retention failed")));
    if (env.CONTENT_SAFETY_MODE === "on") ctx.waitUntil(cleanupContentSafety(env).catch(() => console.warn("Content safety maintenance failed")));
    ctx.waitUntil(cleanupCallbackQuota(env));
    ctx.waitUntil(cleanupPortalAuth(env));
    ctx.waitUntil(geminiBudgetStatus(env).catch(() => undefined));
    ctx.waitUntil(runCallReviews(env).catch(() => console.error("Call review job failed")));
    ctx.waitUntil(syncCallReviewPhone(env).catch(() => console.error("Call review phone history sync failed")));
    ctx.waitUntil(new BusinessStore(env.DB).releaseStaleReservations());
  },
};
