import { nonnegative, openRouterKeyBalance, type BalanceStatus, type ProviderBalance, type ProviderBalanceReport, type ProviderId, type UsageKind } from "../../src/components/dashboard/providerBalanceData";
import type { CascadeConfig } from "./cascade";
import type { Env } from "./env";

const DAY = 86_400_000;
const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 3500;
const cache = new WeakMap<Env, { expires: number; report: ProviderBalanceReport }>();

const decimal = (value: unknown) => typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? nonnegative(Number(value)) : nonnegative(value);
const item = (id: ProviderId, status: BalanceStatus, amount?: number, kind: UsageKind = "estimated-usd"): ProviderBalance => ({
  id, status, balance: null, daysLeft: null, ...(amount === undefined ? {} : { usage: { kind, amount } }),
});

async function providerJson<T>(url: string, init: RequestInit): Promise<T | undefined> {
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    return await response.json<T>();
  } catch {
    return;
  }
}

async function schoolVoice(env: Env): Promise<CascadeConfig | null> {
  try {
    const response = await env.SCHOOL_VOICE_SETTINGS?.fetch("https://internal.invalid/settings", { signal: AbortSignal.timeout(1500) });
    return response?.ok ? await response.json<CascadeConfig | null>() : null;
  } catch {
    return null;
  }
}

async function openRouter(key: string, account: ProviderBalance["account"], now: number): Promise<ProviderBalance> {
  const reply = await providerJson<{ data?: Record<string, unknown> }>("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + key } });
  return openRouterKeyBalance(reply?.data, account, now);
}

type MeterTotals = { gemini: number | null; paid: number | null; unclassified: number | null; google: number | null; inworld: number | null; soniox: number | null };
async function meteredSpend(env: Env, start: string, end: string) {
  return env.DB.prepare(`
    WITH recent AS (
      SELECT s.cost_basis, s.estimated_cost_usd,
        (SELECT CASE WHEN json_valid(e.details_json) THEN json_extract(e.details_json,'$.tier') END
         FROM latency_events e WHERE s.cost_basis='gemini_usage_metadata' AND e.call_id=s.call_id
          AND e.event_name IN ('gemini_connect_started','session_started')
          AND CASE WHEN json_valid(e.details_json) THEN json_extract(e.details_json,'$.tier') END IN ('default','paid')
          ORDER BY e.id DESC LIMIT 1) AS tier,
        (SELECT CASE WHEN json_valid(e.details_json) THEN e.details_json END
         FROM latency_events e WHERE s.cost_basis='cascade_llm_reported_audio_estimated' AND e.call_id=s.call_id
          AND e.event_name='cascade_usage' ORDER BY e.id DESC LIMIT 1) AS cascade,
        (SELECT CASE WHEN json_valid(e.details_json) THEN json_extract(e.details_json,'$.speech') END
         FROM latency_events e WHERE s.cost_basis='cascade_llm_reported_audio_estimated' AND e.call_id=s.call_id
          AND e.event_name IN ('school_voice_selected','session_started') ORDER BY e.id DESC LIMIT 1) AS speech,
        EXISTS(SELECT 1 FROM latency_events e WHERE s.cost_basis='cascade_llm_reported_audio_estimated' AND e.call_id=s.call_id
          AND e.event_name='cascade_speech_recovery'
          AND CASE WHEN json_valid(e.details_json) THEN json_extract(e.details_json,'$.reason') END='soniox_switched_to_whisper') AS stt_fallback,
        EXISTS(SELECT 1 FROM latency_events e WHERE s.cost_basis='cascade_llm_reported_audio_estimated' AND e.call_id=s.call_id
          AND e.event_name='cascade_speech_recovery'
          AND CASE WHEN json_valid(e.details_json) THEN json_extract(e.details_json,'$.reason') END
            IN ('tts_fallback_selected','inworld_switched_to_google')) AS tts_fallback
      FROM sessions s WHERE s.ended_at>=? AND s.ended_at<? AND s.cost_basis IN ('gemini_usage_metadata','cascade_llm_reported_audio_estimated')
    )
    SELECT SUM(CASE WHEN tier='default' THEN estimated_cost_usd END) AS gemini,
      SUM(CASE WHEN tier='paid' THEN estimated_cost_usd END) AS paid,
      SUM(CASE WHEN cost_basis='gemini_usage_metadata' AND COALESCE(tier,'') NOT IN ('default','paid') THEN estimated_cost_usd END) AS unclassified,
      SUM(CASE WHEN speech='Google Standard' AND NOT tts_fallback THEN json_extract(cascade,'$.tts_estimated_usd') END) AS google,
      SUM(CASE WHEN speech='Inworld' AND NOT tts_fallback THEN json_extract(cascade,'$.tts_estimated_usd') END) AS inworld,
      SUM(CASE WHEN NOT stt_fallback THEN json_extract(cascade,'$.stt_estimated_usd') END) AS soniox
    FROM recent
  `).bind(start.slice(0, 19), end.slice(0, 19)).first<MeterTotals>().catch(() => null);
}

async function inworldUsage(key: string | undefined, start: string, end: string) {
  if (!key) return;
  const params = new URLSearchParams({ startTime: start, endTime: end, services: "tts", metrics: "characters", pageSize: "50" });
  const data = await providerJson<{ usageRecords?: { metrics?: { characters?: { value?: string } } }[]; nextPageToken?: string }>(
    "https://api.inworld.ai/usage/v1/records?" + params, { headers: { Authorization: "Basic " + key } },
  );
  if (!Array.isArray(data?.usageRecords) || data.nextPageToken) return;
  const counts = data.usageRecords.map(row => decimal(row?.metrics?.characters?.value));
  if (counts.some(value => value === undefined)) return;
  return counts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

async function campaignUsage(env: Env, start: string, end: string) {
  if (!env.TLIVR_SYSTEM_API_KEY) return;
  const data = await providerJson<{ billing?: unknown }[]>("https://api.tlivr.com/campaignApi.php", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "campaignsHistory", apiKey: env.TLIVR_SYSTEM_API_KEY, fromDate: start.slice(0, 10), toDate: new Date(Date.parse(end) - DAY).toISOString().slice(0, 10) }),
  });
  if (!Array.isArray(data)) return;
  const charges = data.map(row => decimal(typeof row?.billing === "string" ? row.billing.replace(/,/g, "") : row?.billing));
  if (charges.some(value => value === undefined)) return;
  return charges.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

async function verifiedCollections(env: Env, start: string, end: string) {
  const row = await env.DB.prepare(`
    SELECT SUM(r.amount_ils) AS total FROM sales_receipts r
    WHERE r.product='school' AND r.created_at>=? AND r.created_at<? AND r.payment_reversed_at IS NULL
      AND (EXISTS(SELECT 1 FROM payment_orders o WHERE o.receipt_id=r.id AND o.state='paid' AND trim(COALESCE(o.transaction_id,''))<>'')
        OR EXISTS (SELECT 1 FROM subscription_renewals n WHERE n.subscription_id=r.subscription_id
          AND r.reference='subscription:'||n.subscription_id||':'||n.period_start AND n.reference GLOB 'nedarim-keva:*:*'))
  `).bind(start.slice(0, 19), end.slice(0, 19)).first<{ total: number | null }>().catch(() => null);
  return row ? row.total ?? 0 : undefined;
}

async function buildReport(env: Env, now: number): Promise<ProviderBalanceReport> {
  const generatedAt = new Date(now).toISOString();
  const dayEnd = Date.parse(generatedAt.slice(0, 10));
  const windowStart = new Date(dayEnd - 7 * DAY).toISOString();
  const windowEnd = new Date(dayEnd).toISOString();
  const voice = schoolVoice(env);
  const openRouterRows = voice.then(async config => {
    const workerKey = env.PBX_PILOT_OPENROUTER_KEY;
    const schoolKey = config?.openrouterKey;
    const keys = new Map<string, ProviderBalance["account"]>();
    if (workerKey) keys.set(workerKey, "worker");
    if (schoolKey) keys.set(schoolKey, keys.has(schoolKey) ? "shared" : "school-voice");
    return keys.size ? Promise.all([...keys].map(([key, account]) => openRouter(key, account, now))) : [item("openrouter", "unavailable")];
  });
  const [meters, router, inworld, campaigns, collections] = await Promise.all([
    meteredSpend(env, windowStart, windowEnd), openRouterRows,
    voice.then(config => inworldUsage(config?.inworldKey || env.PBX_PILOT_INWORLD_KEY, windowStart, windowEnd)),
    campaignUsage(env, windowStart, windowEnd), verifiedCollections(env, windowStart, windowEnd),
  ]);
  return { generatedAt, windowStart, windowEnd, items: [
    ...router,
    { ...item("openrouter", "unavailable"), account: "yiddish" },
    item("gemini", "no-api", nonnegative(meters?.gemini)),
    ...(env.GEMINI_PAID_TEACHER_API_KEY || meters?.paid != null ? [item("gemini-paid", "no-api", nonnegative(meters?.paid))] : []),
    ...(meters?.unclassified == null ? [] : [item("gemini-unclassified", "unavailable", nonnegative(meters.unclassified))]),
    item("google-tts", "no-api", nonnegative(meters?.google)),
    inworld === undefined ? item("inworld", "no-api", nonnegative(meters?.inworld)) : item("inworld", "no-api", inworld, "characters"),
    item("soniox", "permission-required", nonnegative(meters?.soniox)),
    item("workers-ai", "no-api"),
    item("technoline", "no-api", campaigns, "campaign-units"),
    item("nedarim", "no-api", collections, "collections-ils"),
  ] };
}

export async function providerBalances(env: Env): Promise<Response> {
  const now = Date.now();
  const cached = cache.get(env);
  const report = cached && cached.expires > now ? cached.report : await buildReport(env, now);
  if (report !== cached?.report) cache.set(env, { expires: now + CACHE_MS, report });
  return Response.json(report, { headers: { "Cache-Control": "no-store" } });
}
