import { crmPayments } from "./crm-payments";
import { BLUE_VOICES, isBlueVoice } from "./blue-voices";
import { crmBehavior } from "./crm-behavior";
﻿import { ACTIVE_SCHOOL_PACKAGE_ID_SQL, ACTIVE_SCHOOL_START_MINUTES_SQL, BusinessStore } from "./business";
import { practiceInternal } from "./practice";
import { type Env, HttpError } from "./env";
import { visiblePhone } from "./phone";
import { resetCustomer, resetTrial } from "./crm-reset";
import { resetTestCaller, TEST_RESET_PHONE } from "./test-caller-reset";
import { practiceMetrics } from "./crm-practice";
import { qaCustomerIds } from "./qa-customers";
import { saveCare, type CareItem } from "./crm-care";
import { customerContactSuppressed, suppressCustomerContact } from "./contact-suppression";
import { campaignPreflight } from "./campaign-preflight";

export const SHORT_SESSION_SECONDS = 60;
export const INACTIVE_DAYS = 3;
export const DEFAULT_USD_ILS = 3.7;
export const ROUTE_LABELS: Record<string, string> = { main: "תפריט ראשי", options: "אפשרויות", school: "בית הספר", translator: "תרגום", "start-translation": "תחילת תרגום", languages: "בחירת שפה", sales: "חבילות ותשלום", quota: "מכסת שימוש", mode: "בחירת מצב לימוד", teachers: "בחירת מורה", bots: "בחירת בוט", service: "שירות לקוחות", ad: "כניסה מפרסומת", basic: "מסלול בסיסי", advanced: "מסלול מתקדם" };
export const STATUS_LABELS = { new: "חדש", trial: "בניסיון", callback_pending: "מחכה לשיחה חוזרת", offer_no_buy: "הגיע להצעה ולא קנה", dropped: "נפל בדרך", paying: "משלם" };
type Row = Record<string, any>;
export function deriveStatus(v: { paid: boolean; callback: boolean; offered: boolean; activity: boolean; longest: number; last: string; sessions: number }, now = Date.now()): keyof typeof STATUS_LABELS {
  if (v.paid) return "paying";
  if (v.callback) return "callback_pending";
  if (v.offered) return "offer_no_buy";
  if (v.activity && (v.longest <= SHORT_SESSION_SECONDS || now - Date.parse(v.last) > INACTIVE_DAYS * 86400000)) return "dropped";
  return v.sessions ? "trial" : "new";
}
const parse = (value: unknown, fallback: any = {}) => { try { return typeof value === "string" ? JSON.parse(value) : value ?? fallback; } catch { return fallback; } };
const n = (value: unknown) => Number(value) || 0;
const stamp = (r: Row) => r.at || r.created_at || r.started_at || "";
const phoneKey = (value: string) => visiblePhone(value || "") || value;
const safe = (value: number) => Math.round(value * 10000) / 10000;

const blueVoices = Object.keys(BLUE_VOICES).filter(isBlueVoice);
function voiceFacts(prefs?: Row) {
  const estimate = prefs?.voice_estimate;
  const byProfile = prefs?.teacher_voices;
  const selected = byProfile && typeof byProfile === "object" && !Array.isArray(byProfile) ? Object.values(byProfile) : [];
  return {
    voice_estimate: estimate === "male" || estimate === "female" ? estimate : null,
    teacher_voices: blueVoices.filter(voice => selected.includes(voice)),
  };
}

async function load(env: Env, cardId?: string) {
  // Fixed-size set of batched reads; transcripts are deliberately excluded.
  const queries = [
    "SELECT * FROM customers",
    "SELECT * FROM console_records WHERE kind IN ('customers','ivr-events','ad-entries','sales-followups','sales-offers','learner-phone-links')",
    `SELECT s.call_id,s.student_id,s.started_at,s.ended_at,s.duration_seconds,s.summary_he,s.success_he,s.next_step_he,
      s.input_text_tokens,s.input_audio_tokens,s.output_text_tokens,s.output_audio_tokens,s.thoughts_tokens,
      s.estimated_cost_usd,s.cost_basis,s.model,
      (s.transcript_json IS NOT NULL AND s.transcript_json <> 'null' AND s.transcript_json <> '[]') AS has_transcript,
      EXISTS(SELECT 1 FROM call_recordings r WHERE r.call_id=s.call_id) AS recording,
      c.bot_id,c.channel FROM sessions s LEFT JOIN call_customers c ON c.call_id=s.call_id`,
    `SELECT r.*, COALESCE(
      (SELECT o.channel FROM payment_orders o WHERE o.receipt_id=r.id AND o.state='paid' AND trim(COALESCE(o.transaction_id,''))<>'' LIMIT 1),
      (SELECT o.channel FROM standing_orders so JOIN payment_orders o ON o.id=so.first_order_id WHERE so.entitlement_id=r.subscription_id ORDER BY so.created_at LIMIT 1)
      ) AS channel, (r.payment_reversed_at IS NULL AND (EXISTS(SELECT 1 FROM payment_orders o WHERE o.receipt_id=r.id
      AND o.state='paid' AND trim(COALESCE(o.transaction_id,''))<>'') OR EXISTS (
        SELECT 1 FROM subscription_renewals n WHERE n.subscription_id=r.subscription_id
        AND r.reference='subscription:'||n.subscription_id||':'||n.period_start
        AND n.reference GLOB 'nedarim-keva:*:*'))) AS verified_payment
      FROM sales_receipts r WHERE r.product='school'`,
    "SELECT s.*,p.product,p.name AS plan_name FROM subscriptions s LEFT JOIN plans p ON p.id=s.plan_id WHERE p.product='school' OR p.product IS NULL ORDER BY s.created_at,s.id",
    `SELECT c.*, EXISTS(SELECT 1 FROM analytics_attribution a WHERE a.kind='generate_lead' AND a.reference=c.id) AS web_attribution FROM callback_requests c`,
    "SELECT * FROM ivr_voicemails",
    "SELECT id,label,role FROM bots",
    "SELECT id,customer_id,first_touch,ts,event,path FROM analytics_events WHERE customer_id IS NOT NULL ORDER BY ts",
    "SELECT * FROM customer_phones",
    `SELECT r.*,s.customer_id FROM subscription_renewals r JOIN subscriptions s ON s.id=r.subscription_id`,
    `SELECT m.*,s.customer_id AS owner_id FROM subscription_members m JOIN subscriptions s ON s.id=m.subscription_id`,
    "SELECT id,body FROM console_settings WHERE id LIKE 'ivr:preferences:%'",
    "SELECT id,customer_id,package_id,state,channel,amount_agorot,created_at,updated_at,transaction_id,receipt_id FROM payment_orders WHERE channel='web' ORDER BY created_at",
    "SELECT entitlement_id,state,monthly_agorot,last_refusal_at,keva_id FROM standing_orders ORDER BY created_at,id",
    "SELECT customer_id,day,seconds FROM practice_days",
    "SELECT customer_id,day,sent_at,responded_at,status FROM practice_reminder_events WHERE day >= date('now','-31 days')",
    "SELECT id,body FROM console_records WHERE kind='packages'",
    `SELECT candidate.customer_id, ${ACTIVE_SCHOOL_PACKAGE_ID_SQL} AS package_id, ${ACTIVE_SCHOOL_START_MINUTES_SQL} AS start_minutes FROM (SELECT id AS customer_id, ? AS at FROM customers) candidate`,
    "SELECT * FROM payment_orders ORDER BY created_at",
  ];
  const [results, economics] = await Promise.all([env.DB.batch<Row>(queries.map((q, i) => i === 18 ? env.DB.prepare(q).bind(new Date().toISOString()) : env.DB.prepare(q))), new BusinessStore(env.DB).economics()]);
  const [typed, records, allSessions, receipts, subscriptions, callbacks, voicemails, bots, analytics, phones, renewals, members, preferences, paymentOrders, standingOrders] = results.map(r => r.results);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const daysByCustomer = new Map<string, Row[]>(), remindersByCustomer = new Map<string, Row[]>();
  for (const [rows, map] of [[results[15].results, daysByCustomer], [results[16].results, remindersByCustomer]] as const) for (const row of rows) { const rows = map.get(row.customer_id) || []; rows.push(row); map.set(row.customer_id, rows); }
  const practice = new Map(typed.map(p => [p.id, practiceMetrics(daysByCustomer.get(p.id) as any || [], remindersByCustomer.get(p.id) as any || [], today)]));
  const packages = new Map<string, Row>(results[17].results.map(p => [p.id, { ...parse(p.body), id: p.id }]));
  const activePackages = new Map(results[18].results.map(r => {
    const pkg=packages.get(r.package_id);
    return [r.customer_id,pkg?.id==="school-step" && r.start_minutes!=null ? {...pkg,monthly_minutes:r.start_minutes} : pkg];
  }));
  for (const sub of subscriptions) sub.standing_orders = standingOrders.filter(o => o.entitlement_id === sub.id);
  const botRows = new Map(bots.map(b => [b.id, b]));
  // This CRM belongs to the English school. Unknown legacy sessions are retained,
  // but known translator/navigation activity is deliberately excluded.
  const sessions = allSessions.filter(s => {
    const bot = botRows.get(s.bot_id);
    return s.bot_id !== "voice-navigator-live" && bot?.role !== "translator" && bot?.role !== "navigation";
  });
  const people = new Map<string, Row>();
  for (const r of typed) people.set(r.id, { ...r, phone: r.primary_phone || "" });
  const events: Row[] = [], aliases = new Map<string, string>();
  for (const r of renewals) events.push({ ...r, id: r.reference, kind: "subscription-renewal", at: r.created_at });
  for (const m of members) {
    events.push({ id: m.subscription_id + ":" + m.customer_id, kind: "subscription-member", customer_id: m.owner_id, at: m.added_at });
    if (m.removed_at) events.push({ id: m.subscription_id + ":" + m.customer_id, kind: "subscription-member-removed", customer_id: m.owner_id, at: m.removed_at });
  }
  for (const r of records) {
    const body = parse(r.body);
    if (r.kind === "customers") people.set(r.id, { ...people.get(r.id), ...body, id: r.id, created_at: people.get(r.id)?.created_at || r.created_at });
    else if (r.kind === "learner-phone-links") aliases.set(phoneKey(body.phone), body.customer_id);
    else events.push({ ...body, id: r.id, kind: r.kind, at: r.kind === "sales-offers" ? r.created_at : body.at || r.created_at });
  }
  for (const p of phones) { aliases.set(phoneKey(p.phone), p.customer_id); const person = people.get(p.customer_id); if (person && !person.phone) person.phone = p.phone; }
  // Keep profile identifiers and raw preferences out of customer summaries and exports.
  const estimates = new Map<string, string | null>();
  let cardVoice = voiceFacts();
  for (const row of preferences) {
    const person = people.get(row.id.slice("ivr:preferences:".length));
    const prefs = parse(row.body);
    if (person) estimates.set(person.id, voiceFacts(prefs).voice_estimate);
    if (cardId && row.id === "ivr:preferences:" + cardId) cardVoice = voiceFacts(prefs);
    const email = prefs?.email;
    if (person && !person.email && typeof email === "string") person.email = email;
  }
  for (const p of people.values()) if (p.phone) aliases.set(phoneKey(p.phone), p.id);
  for (const c of callbacks) c.customer_id = aliases.get(phoneKey(c.phone));
  const group = (rows: Row[], key: string) => { const map = new Map<string, Row[]>(); for (const row of rows) { const id = row[key]; if (id) { if (!map.has(id)) map.set(id, []); map.get(id)!.push(row); } } return map; };
  const cardPaymentAvailable = /^[0-9]{1,7}$/.test(env.NEDARIM_IFRAME_MOSAD ?? env.NEDARIM_MOSAD_ID ?? "") && !!env.NEDARIM_API_VALID && !!env.NEDARIM_API_KEY && !!env.NEDARIM_WEBHOOK_SECRET && /^[0-9]{7}$/.test(env.NEDARIM_MOSAD_ID ?? "");
  const familySubscriptions = new Map<string, Row[]>();
  for (const member of members.filter(m => !m.removed_at)) {
    const sub = subscriptions.find(s => s.id === member.subscription_id);
    if (sub) familySubscriptions.set(member.customer_id, [...(familySubscriptions.get(member.customer_id) || []), sub]);
  }
  return { estimates, cardVoice, practice, activePackages, familySubscriptions, people, economics, bots: new Map(bots.map(b => [b.id, b.label])), sessions: group(sessions, "student_id"), receipts: group(receipts, "customer_id"), subscriptions: group(subscriptions, "customer_id"), callbacks: group(callbacks, "customer_id"), callbacksById: new Map(callbacks.map(c => [c.id, c])), voicemails: group(voicemails, "customer_id"), events: group(events, "customer_id"), analytics: group(analytics, "customer_id"), paymentOrders: group(paymentOrders, "customer_id"), allPaymentOrders: group(results[19].results, "customer_id"), cardPaymentAvailable };
}
type Data = Awaited<ReturnType<typeof load>>;
const schoolEvents = (data: Data, id: string) => (data.events.get(id) || []).filter(e => {
  if (e.kind === "sales-offers") return !e.test && Date.parse(e.at) >= Date.parse(data.people.get(id)?.created_at);
  return !(e.kind === "ivr-events" && ["translator", "start-translation", "languages"].includes(e.route));
});
function personDetails(data: Data, p: Row) {
  const sessions = (data.sessions.get(p.id) || []).sort((a, b) => a.started_at.localeCompare(b.started_at));
  const events = schoolEvents(data, p.id).sort((a, b) => stamp(a).localeCompare(stamp(b)));
  const receipts = data.receipts.get(p.id) || [], subscriptions = data.subscriptions.get(p.id) || [], callbacks = data.callbacks.get(p.id) || [], voicemails = data.voicemails.get(p.id) || [];
  const paymentOrders = data.paymentOrders.get(p.id) || [];
  const times = [...events.map(stamp), ...sessions.flatMap(s => [s.started_at, s.ended_at]), ...receipts.map(stamp), ...subscriptions.flatMap(s => [s.created_at, s.updated_at]), ...callbacks.flatMap(c => [c.created_at, c.updated_at]), ...voicemails.map(stamp), ...(data.analytics.get(p.id) || []).map(e => e.ts)].filter(Boolean).sort();
  const first_seen = [p.created_at, times[0]].filter(Boolean).sort()[0] || null;
  const last_activity = times.at(-1) || first_seen;
  const ad = events.find(e => e.kind === "ad-entries" && e.campaign)?.campaign;
  const touch = parse(data.analytics.get(p.id)?.[0]?.first_touch);
  const ad_source = ad || p.source || touch.utm_campaign || touch.campaign || touch.utm_source || "לא ידוע";
  const last = sessions.at(-1);
  const trackId = p.preferred_bot || last?.bot_id;
  const track = (trackId && (data.bots.get(trackId) || trackId)) || subscriptions.at(-1)?.plan_id || "לא ידוע";
  const calls = sessions.map(s => costCall(data, s));
  const pendingCallback = (c: Row) => ["pending", "scheduled", "queued", "dispatching", "dialing"].includes(c.status);
  const callback = callbacks.some(pendingCallback) || events.some(e => {
    if (e.kind !== "sales-followups" || e.type !== "lesson" || e.status !== "pending") return false;
    const request = data.callbacksById.get(e.callback_id || e.id);
    return request ? pendingCallback(request) : true;
  });
  const status = deriveStatus({ paid: receipts.length > 0 || subscriptions.some(s => s.status === "active"), callback, offered: events.some(e => e.kind === "sales-followups" || (e.kind === "ivr-events" && e.route === "sales")), activity: times.length > 0, longest: Math.max(0, ...sessions.map(s => n(s.duration_seconds))), last: last_activity || "", sessions: sessions.length });
  const lastPayment = paymentOrders.at(-1);
  const verifiedReceipts = receipts.filter(r => r.verified_payment);
  const latestReceipt = [...verifiedReceipts].sort((a, b) => stamp(b).localeCompare(stamp(a)))[0];
  const familySubscriptions = data.familySubscriptions.get(p.id) || [];
  const candidates = subscriptions.length ? subscriptions : familySubscriptions;
  const sub = candidates.filter(s => s.status === "active").at(-1) || candidates.at(-1);
  const orders: Row[] = sub?.standing_orders || [];
  const order = orders.find(o => o.state === "past_due" || o.last_refusal_at) || orders.at(-1);
  const access = !sub ? "none" : sub.access_suspended_at ? "suspended" : orders.some(o => o.state === "past_due" || o.last_refusal_at) ? "payment_hold" : sub.status === "active" && sub.started_at <= new Date().toISOString() && sub.current_period_end > new Date().toISOString() ? "open" : "inactive";
  const subscription = { id: sub?.id || null, plan_name: sub?.plan_name || null, status: sub?.status || null, current_period_end: sub?.current_period_end || null, access };
  const nedarim = { id: order?.id || null, state: order?.state || "none", amount: order ? n(order.monthly_agorot) / 100 : null, last_refusal_at: order?.last_refusal_at || null, keva_id_present: !!order?.keva_id };
  const summary = { id: p.id, name: p.name || "ללא שם", phone: p.phone || "", email: p.email || "", notes: p.notes || "", channels: [...new Set([...(p.phone ? ["phone"] : []), ...sessions.map(s => s.channel).filter(Boolean), ...(p.email ? ["web"] : [])])], first_seen, last_activity, ad_source, track, minutes_used: safe(sessions.reduce((a, s) => a + n(s.duration_seconds) / 60, 0)), calls_count: sessions.length, total_cost_ils: safe(calls.reduce((a, c) => a + c.total_cost_ils, 0)), revenue_ils: safe(receipts.reduce((a, r) => a + n(r.amount_ils), 0)), status, status_label: STATUS_LABELS[status], card_payment: { available: data.cardPaymentAvailable, orders: paymentOrders.length, paid: paymentOrders.filter(o => o.state === "paid").length, latest_state: lastPayment?.state || "none", latest_at: lastPayment?.updated_at || null } };
  return { summary: { ...summary, subscription, nedarim, verified_revenue_ils: safe(verifiedReceipts.reduce((sum, receipt) => sum + n(receipt.amount_ils), 0)), latest_payment: latestReceipt ? { id: latestReceipt.id, amount_ils: n(latestReceipt.amount_ils), at: stamp(latestReceipt) } : null, current_streak: data.practice.get(p.id)?.current_streak || 0, practice_days_30: data.practice.get(p.id)?.practice_days_30 || 0 }, times, callback };
}
function person(data: Data, p: Row) {
  return personDetails(data, p).summary;
}
function costCall(data: Data, s: Row) {
  const rate = s.channel === "phone" ? data.economics.forecast_cost_per_minute : 0;
  const ai_cost_usd = n(s.estimated_cost_usd), ai_cost_ils = ai_cost_usd * (data.economics.usd_ils || DEFAULT_USD_ILS);
  const telephony_cost_ils = n(s.duration_seconds) / 60 * rate;
  return { ...s, call_id: String(s.call_id), duration_seconds: n(s.duration_seconds), started_at: String(s.started_at), teacher: data.bots.get(s.bot_id) || s.bot_id || "לא ידוע", recording: s.recording ? true : null, has_transcript: !!s.has_transcript, ai_cost_usd, ai_cost_ils: safe(ai_cost_ils), telephony_cost_ils: safe(telephony_cost_ils), telephony_rate_ils: rate, telephony_estimated: true, total_cost_ils: safe(ai_cost_ils + telephony_cost_ils) };
}

async function withCallMix<T extends Row & { call_id: string }>(db: Env["DB"], calls: T[]) {
  const cascadeBasis = "cascade_llm_reported_audio_estimated";
  const cascadeIds = calls.filter(call => call.cost_basis === cascadeBasis).map(call => call.call_id);
  const events = cascadeIds.length ? (await db.prepare(`
    SELECT ids.value AS call_id,
      (SELECT e.details_json FROM latency_events e WHERE e.call_id=ids.value
        AND e.event_name='cascade_usage' ORDER BY e.id DESC LIMIT 1) AS usage_json,
      (SELECT e.details_json FROM latency_events e WHERE e.call_id=ids.value
        AND e.event_name IN ('school_voice_selected','session_started') ORDER BY (e.event_name='school_voice_selected') DESC,e.id DESC LIMIT 1) AS voice_json,
      (SELECT e.details_json FROM latency_events e WHERE e.call_id=ids.value
        AND e.event_name='cascade_connect_started' ORDER BY e.id DESC LIMIT 1) AS connect_json,
      EXISTS(SELECT 1 FROM latency_events e WHERE e.call_id=ids.value
        AND e.event_name='cascade_speech_recovery' AND json_valid(e.details_json)
        AND json_extract(e.details_json,'$.reason') IN ('blue_partial','blue_to_inworld')) AS blue_failed
    FROM json_each(?) ids
  `).bind(JSON.stringify(cascadeIds)).all<{ call_id: string; usage_json: string | null; voice_json: string | null; connect_json: string | null; blue_failed: number }>()).results : [];
  const byCall = new Map(events.map(event => [event.call_id, event]));
  const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  return calls.map(call => {
    const event = byCall.get(call.call_id);
    const engine = call.cost_basis === cascadeBasis ? "cascade" : call.cost_basis === "gemini_usage_metadata" ||
      /^models\/gemini-.*(?:-live\b|-native-audio\b)/.test(call.model ?? "") ? "gemini_live" : "unknown";
    const voice = parse(event?.voice_json);
    const speech = voice?.speech;
    const connection = parse(event?.connect_json);
    const model = connection?.llm_model || voice?.model || call.model;
    const usage = parse(event?.usage_json, null);
    const llmCost = amount(usage?.llm_reported_usd);
    const hasLlmUsage = call.input_text_tokens > 0 || call.output_text_tokens > 0;
    return {
      ...call, engine,
      ...(usage?.stt_provider === "microsoft" ? { stt_provider: "microsoft" as const } : {}),
      llm_model: typeof model === "string" ? model : null,
      llm_provider: ["gemini_direct","openrouter"].includes(connection?.llm_provider) ? connection.llm_provider : null,
      llm_partial: !!usage?.llm_partial,
      trial_backup: !!usage?.trial_backup,
      tts_provider: speech === "BlueV3" ? (event?.blue_failed || amount(usage?.tts_estimated_usd) ? "blue_inworld" : "blue")
        : speech === "Soniox" ? "soniox" : speech === "Google Standard" ? "google_standard" : speech === "Inworld" ? "inworld" : null,
      ai_cost_breakdown_usd: usage ? {
        stt_estimated_usd: usage.stt_provider === "microsoft" ? null : amount(usage.stt_estimated_usd),
        ...(usage.stt_provider === "microsoft" ? { stt_reported_usd: amount(usage.stt_reported_usd) } : {}),
        llm_reported_usd: llmCost === 0 && (!hasLlmUsage || usage?.llm_partial) ? null : llmCost,
        tts_estimated_usd: amount(usage.tts_estimated_usd),
      } : null,
    };
  });
}

function journey(data: Data, id: string) {
  const rows: Row[] = [];
  const add = (kind: string, row: Row, label: string, at = stamp(row), details: Row = {}) => rows.push({ id: kind + ":" + (row.id || row.call_id), kind, at, call_id: row.call_id || null, label, ...details });
  const channel = (v: unknown) => v === "phone" || v === "web" ? v : "unknown";
  for (const e of schoolEvents(data, id)) {
    if (e.kind === "ivr-events") add(e.kind, e, ROUTE_LABELS[e.route] || "תפריט נוסף", stamp(e), { channel: "phone", route: e.route, input: e.input || {}, destination: e.output?.goTo || null });
    if (e.kind === "ad-entries") add(e.kind, e, "כניסה מפרסומת", stamp(e), { channel: "phone", campaign: e.campaign });
    if (e.kind === "sales-followups") add(e.kind, e, ({ lesson: "בקשה לשיעור חוזר", email: "שמירת דואר אלקטרוני", payment_link: "בקשה לקישור תשלום" } as Row)[e.type] || "פנייה להמשך טיפול", stamp(e), { channel: "phone", status: e.status, plan: e.plan_id, scheduled_at: e.scheduled_at });
    if (e.kind === "sales-offers") {
      if (e.answered_at) add("sales-offers-answer", e, "מענה לשיחת מכירה", e.answered_at, { channel: "phone" });
      if (e.accepted_at) add("sales-offers-accept", e, "הצעה התקבלה", e.accepted_at, { channel: "phone" });
    }
    if (e.kind === "subscription-renewal") add(e.kind, e, "חידוש מנוי");
    if (e.kind === "subscription-member") add(e.kind, e, "הוספת בן משפחה למנוי");
    if (e.kind === "subscription-member-removed") add(e.kind, e, "הסרת בן משפחה ממנוי");
  }
  for (const r of data.receipts.get(id) || []) add("receipt", r, n(r.amount_ils) === 0 ? "הענקה ללא חיוב" : r.verified_payment ? "תשלום התקבל" : "תקבול לא מאומת", stamp(r), { channel: channel(r.channel), amount_ils: r.amount_ils });
  for (const order of data.allPaymentOrders.get(id) || []) {
    const product = parse(order.snapshot).product;
    const legacyPending = !product && (order.state !== "paid" || !String(order.transaction_id || "").trim() || !order.receipt_id);
    if (product === "school" || legacyPending) add("order", order, "הזמנה נפתחה", stamp(order), { channel: channel(order.channel), status: order.state });
  }
  for (const s of data.subscriptions.get(id) || []) { add("subscription", s, "יצירת מנוי", s.created_at, { plan: s.plan_id, status: s.status }); if (s.updated_at !== s.created_at) add("subscription-update", s, "עדכון מנוי — מצב נוכחי", s.updated_at, { status: s.status }); }
  for (const c of data.callbacks.get(id) || []) {
    const details = { channel: c.web_attribution ? "web" : ["sales_offer", "lesson_followup", "lesson_summary"].includes(c.source) ? "phone" : "unknown", status: c.status };
    add("callback", c, "בקשה לשיחה חוזרת", c.created_at, { ...details, scheduled_at: c.next_attempt_at });
    if (c.updated_at !== c.created_at) add("callback-update", c, "עדכון בקשת שיחה", c.updated_at, details);
  }
  for (const v of data.voicemails.get(id) || []) add("voicemail", v, "הודעה קולית", stamp(v), { channel: "phone", transcript: v.transcript, status: v.status });
  const labels: Record<string, string> = { sign_up: "הרשמה באתר", page_view: "צפייה בדף באתר", phone_click: "לחיצה על קישור חיוג" };
  for (const e of data.analytics.get(id) || []) if (Object.hasOwn(labels, e.event)) {
    const touch = parse(e.first_touch);
    add("website", e, labels[e.event], e.ts, { channel: "web", campaign: touch.utm_campaign || touch.campaign });
  }
  for (const s of data.sessions.get(id) || []) { add("session-start", s, "תחילת שיחה", s.started_at, { channel: channel(s.channel) }); add("session-end", s, "סיום שיחה", s.ended_at, { channel: channel(s.channel), summary: s.summary_he }); }
  return rows.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
export async function crmPeople(request: Request, env: Env, path: string, actor?: { role: string; username: string }): Promise<Response | null> {
  if (path === "/v1/admin/crm/campaign-preflight") {
    if (actor?.role !== "owner") throw new HttpError(403, "בדיקת רשימת תפוצה זמינה לבעל החשבון בלבד");
    return campaignPreflight(request, env);
  }
  const paymentResponse = await crmPayments(request, env, path);
  if (paymentResponse) return paymentResponse;
  const contact = path.match(/^\/v1\/admin\/crm\/people\/([^/]+)\/contact-suppression$/);
  if (contact) {
    const customer = decodeURIComponent(contact[1]);
    const b = new BusinessStore(env.DB);
    if (!actor) throw new HttpError(403, "נדרשת הרשאת ניהול.");
    if (!await b.record("customers", customer) &&
        !await env.DB.prepare("SELECT 1 FROM customers WHERE id=?").bind(customer).first()) throw new HttpError(404, "הלקוח לא נמצא");
    const respond = (body: unknown) => Response.json(body, { headers: { "Cache-Control": "no-store" } });
    if (request.method === "GET") return respond({ suppressed: await customerContactSuppressed(env.DB, customer) });
    if (request.method !== "POST") throw new HttpError(405, "פעולה לא נתמכת");
    const body = await request.json().catch(() => null) as { confirm?: boolean } | null;
    if (body?.confirm !== true) throw new HttpError(400, "נדרש אישור בקשת ההסרה.");
    return respond(await suppressCustomerContact(env, customer, actor.username));
  }
  const care = path.match(/^\/v1\/admin\/crm\/care(?:\/([^/]+))?$/);
  if (care) {
    const customer = decodeURIComponent(care[1] || "");
    const data = await load(env);
    if (customer && !data.people.has(customer)) throw new HttpError(404, "הלקוח לא נמצא");
    const query = "SELECT body FROM console_records WHERE kind='crm-care'";
    const saved = customer ? await env.DB.prepare(query + " AND json_extract(body,'$.customer')=?").bind(customer).all<{body:string}>()
      : await env.DB.prepare(query).all<{body:string}>();
    const stored = saved.results.map(row => JSON.parse(row.body) as CareItem);
    const records = new Map(stored.filter(i => i.kind !== "callback" || i.closed || i.id.startsWith("service-intake-callback:")).map(i => [i.id,i]));
    const overrides = new Map(stored.filter(i => i.kind === "callback").map(i => [i.id,i]));
    const add = (id:string, person:string, at:string) => {
      const key = "callback:" + id;
      records.set(key, overrides.get(key) || {id:key, customer:person, due:at, kind:"callback", title:"בקשה לשיחה חוזרת"});
    };
    for (const person of customer ? [customer] : data.people.keys()) {
      // A transcription is not a resolved service case. Stable dynamic task
      // IDs backfill all existing messages without writing or duplicating tasks.
      for (const voicemail of data.voicemails.get(person) || []) {
        const key = "voicemail:" + voicemail.id;
        if (voicemail.status === "no_speech" || records.has(key)) continue;
        records.set(key, { id: key, customer: person, due: voicemail.created_at, kind: "task",
          title: "הודעה קולית משירות הלקוחות – נדרשת בדיקה וטיפול" });
      }
      for (const c of data.callbacks.get(person) || []) {
        if (["pending","scheduled","queued","dispatching","dialing"].includes(c.status)) add(c.id,person,c.next_attempt_at || c.created_at);
      }
      for (const e of schoolEvents(data,person)) {
        if (e.kind === "sales-followups" && e.type === "lesson" && e.status === "pending" && !data.callbacksById.has(e.callback_id || e.id)) add(e.callback_id || e.id,person,e.scheduled_at || stamp(e));
      }
    }
    const items = [...records.values()];
    const respond = (value:unknown) => Response.json(value,{headers:{"Cache-Control":"no-store"}});
    if (request.method === "POST" && customer && actor) return respond(await saveCare(request,env,customer,actor.username,items,actor.role));
    if (request.method !== "GET") throw new HttpError(405, "פעולה לא נתמכת");
    const day = (value:string) => value.length === 10 ? value : new Date(value).toLocaleDateString("en-CA",{timeZone:"Asia/Jerusalem"});
    const today = day(new Date().toISOString());
    const visible = customer ? items : items.filter(i => !i.closed && i.kind !== "note" && day(i.due) <= today);
    return respond(visible.sort((a,b) => a.due.localeCompare(b.due)).flatMap(i => {
      const p = data.people.get(i.customer);
      return p ? [{...i,name:p.name || p.phone || i.customer,last:personDetails(data,p).summary.last_activity}] : [];
    }));
  }
  const testReset = path.match(/^\/v1\/admin\/crm\/people\/([^/]+)\/reset-test-caller$/);
  if (testReset) {
    if (request.method !== "POST") throw new HttpError(405, "פעולה לא נתמכת");
    if (actor?.role !== "owner") throw new HttpError(403, "רק בעל החשבון רשאי לאפס את חשבון הבדיקה.");
    const body = await request.json().catch(() => null) as { confirm?: unknown } | null;
    if (body?.confirm !== TEST_RESET_PHONE) throw new HttpError(400, "האישור אינו תואם למספר הבדיקה.");
    return resetTestCaller(env, actor.username, { customerId: decodeURIComponent(testReset[1]) });
  }
  const trial = path.match(/^\/v1\/admin\/crm\/people\/([^/]+)\/reset-trial$/);
  if (trial) {
    if (request.method !== "POST") throw new HttpError(405, "פעולה לא נתמכת");
    return Response.json(await resetTrial(env.DB, decodeURIComponent(trial[1]), actor?.username || "admin"), { headers: { "Cache-Control": "no-store" } });
  }
  const access = path.match(/^\/v1\/admin\/crm\/subscriptions\/([^/]+)\/(suspend|restore)$/);
  if (access) {
    if (request.method !== "POST") throw new HttpError(405, "פעולה לא נתמכת");
    if (actor?.role !== "owner") throw new HttpError(403, "רק מנהל יכול לשנות את גישת המנוי");
    const suspended = access[2] === "suspend";
    const sub = await env.DB.prepare(`UPDATE subscriptions
      SET access_suspended_at=CASE WHEN ? THEN COALESCE(access_suspended_at,?) ELSE NULL END
      WHERE id=? AND EXISTS (SELECT 1 FROM plans WHERE id=subscriptions.plan_id AND product='school')
      RETURNING id,access_suspended_at`)
      .bind(Number(suspended), new Date().toISOString(), decodeURIComponent(access[1])).first();
    if (!sub) throw new HttpError(404, "המנוי לא נמצא");
    return Response.json(sub, { headers: { "Cache-Control": "no-store" } });
  }
  const live = path.match(/^\/v1\/admin\/crm\/active-calls(?:\/([^/]+))?$/);
  const detail = path.match(/^\/v1\/admin\/crm\/calls\/([^/]+)\/details$/);
  if (live || detail) {
    if (request.method !== "GET") throw new HttpError(405, "פעולה לא נתמכת");
    const ok = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
    if (live) {
      const customer = live[1] ? decodeURIComponent(live[1]) : null;
      const { results } = await env.DB.prepare(`
        SELECT c.call_id, c.customer_id, c.created_at AS started_at,
          COALESCE(b.label, c.bot_id) AS teacher, u.name,
          CASE WHEN json_valid(v.body) THEN CASE json_extract(v.body,'$.voice_estimate')
            WHEN 'male' THEN 'male' WHEN 'female' THEN 'female' END END AS voice_estimate
        FROM active_calls a
        JOIN call_customers c ON c.call_id=a.call_id OR
          (instr(c.call_id, a.call_id || '~')=1 AND c.created_at>=strftime('%Y-%m-%dT%H:%M:%fZ', a.acquired_at, 'unixepoch'))
        LEFT JOIN bots b ON b.id=c.bot_id LEFT JOIN customers u ON u.id=c.customer_id
        LEFT JOIN console_settings v ON v.id='ivr:preferences:' || c.customer_id
        WHERE a.lease_expires_at>? AND c.channel='phone' AND (? IS NULL OR c.customer_id=?)
          AND EXISTS (SELECT 1 FROM latency_events e WHERE e.call_id=c.call_id AND e.event_name='session_started'
            AND e.created_at>=strftime('%Y-%m-%dT%H:%M:%fZ', a.acquired_at, 'unixepoch'))
        ORDER BY c.created_at DESC LIMIT 100
      `).bind(Date.now() / 1000, customer, customer).all();
      return ok({ calls: results });
    }
    const id = decodeURIComponent(detail![1]);
    if (!await env.DB.prepare("SELECT 1 FROM call_customers WHERE call_id=? UNION ALL SELECT 1 FROM sessions WHERE call_id=? LIMIT 1").bind(id, id).first()) {
      throw new HttpError(404, "השיחה לא נמצאה");
    }
    const [turns, events, session] = await env.DB.batch<Row>([
      env.DB.prepare("SELECT direction,text FROM conversation_turns WHERE call_id=? ORDER BY id LIMIT 2000").bind(id),
      env.DB.prepare(`SELECT event_name,since_call_start_ms,details_json FROM latency_events WHERE call_id=?
        AND event_name IN ('session_started','school_voice_selected','gemini_connect_started','first_audio_sent_to_phone',
        'tutor_interrupted','pilot_interruption_candidate','pilot_interruption_resumed','pilot_turn_to_audio','pilot_tool',
        'pilot_usage','cascade_usage','session_saved','crm_usage') ORDER BY id LIMIT 1000`).bind(id),
      env.DB.prepare(`SELECT model,duration_seconds,transcript_json,input_text_tokens,output_text_tokens,input_audio_tokens,
        output_audio_tokens,thoughts_tokens,estimated_cost_usd,cost_basis FROM sessions WHERE call_id=?`).bind(id),
    ]);
    const stored = session.results[0];
    const { transcript_json, ...summary } = stored ?? {};
    return ok({
      turns: parse(transcript_json, null) ?? turns.results.map(turn => ({ role: turn.direction === "input" ? "learner" : "tutor", text: turn.text })),
      events: events.results.map(({ details_json, ...event }) => ({ ...event, details: parse(details_json, {}) })),
      summary: stored ? summary : null,
    });
  }
  const match = path.match(/^\/v1\/admin\/crm\/(people(?:\/([^/]+))?|calls\/([^/]+)\/transcript|analytics|returning|calls)$/);
  if (!match) return null;
  if (request.method !== "GET" && !(request.method === "DELETE" && match[2])) throw new HttpError(405, "פעולה לא נתמכת");
  const ok = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
  if (match[3]) {
    const row = await env.DB.prepare("SELECT transcript_json FROM sessions WHERE call_id=?").bind(decodeURIComponent(match[3])).first<Row>();
    if (!row) throw new HttpError(404, "השיחה לא נמצאה");
    return ok({ call_id: decodeURIComponent(match[3]), turns: parse(row.transcript_json, []), recording: null });
  }
  if (path === "/v1/admin/crm/analytics" && new URL(request.url).searchParams.get("report") === "behavior") {
    return ok(await crmBehavior(request, env.DB));
  }
  const data = await load(env, match[2] && request.method === "GET" ? decodeURIComponent(match[2]) : undefined);
  const excluded = await qaCustomerIds(env.DB);
  if (path === "/v1/admin/crm/returning") {
    const items = [...data.people.values()].flatMap(p => {
      if (excluded.has(p.id)) return [];
      const metrics = data.practice.get(p.id);
      if (!metrics || metrics.practice_days_total < 2) return [];
      const pkg = data.activePackages.get(p.id);
      return [{ id: p.id, name: p.name || "ללא שם", phone: p.phone || "", ...metrics, package: pkg ? { id: pkg.id, name: pkg.name } : null, monthly_minutes: pkg?.monthly_minutes ?? null }];
    });
    const sent = items.reduce((n, p) => n + p.reminders_sent, 0), responded = items.reduce((n, p) => n + p.reminders_responded, 0);
    return ok({ items, totals: { returning: items.length, today: items.filter(p => p.practiced_today).length, week: items.filter(p => p.practiced_week).length, streaks: items.filter(p => p.current_streak >= 3).length, reminder_rate: sent ? responded / sent * 100 : 0 } });
  }
  if (path === "/v1/admin/crm/calls") {
    const params = new URL(request.url).searchParams;
    const from = params.get("from") || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const to = params.get("to") || new Date().toISOString().slice(0, 10);
    const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
    if (!validDate(from) || !validDate(to) || from > to) throw new HttpError(422, "טווח תאריכים לא תקין");
    const all = [...data.sessions.entries()].filter(([id]) => !excluded.has(id)).flatMap(([id, sessions]) => sessions.map(s => ({ ...costCall(data, s), customer_id: id, voice_estimate: data.estimates.get(id) ?? null, customer_name: data.people.get(id)?.name || "ללא שם" })))
      .filter(s => s.started_at.slice(0, 10) >= from && s.started_at.slice(0, 10) <= to).sort((a, b) => b.started_at.localeCompare(a.started_at) || a.call_id.localeCompare(b.call_id));
    const totals = { calls: all.length, minutes: safe(all.reduce((v, s) => v + n(s.duration_seconds) / 60, 0)), ai_cost_ils: safe(all.reduce((v, s) => v + s.ai_cost_ils, 0)), telephony_cost_ils: safe(all.reduce((v, s) => v + s.telephony_cost_ils, 0)), total_cost_ils: safe(all.reduce((v, s) => v + s.total_cost_ils, 0)) };
    const aggregate = (key: "customer_id" | "teacher") => {
      const rows = new Map<string, { id: string; name: string; calls: number; total_cost_ils: number }>();
      for (const s of all) { const id = String(s[key]); const row = rows.get(id) || { id, name: key === "teacher" ? s.teacher : s.customer_name, calls: 0, total_cost_ils: 0 }; row.calls++; row.total_cost_ils = safe(row.total_cost_ils + s.total_cost_ils); rows.set(id, row); }
      return [...rows.values()].sort((a, b) => b.total_cost_ils - a.total_cost_ils);
    };
    const items = await withCallMix(env.DB, all.slice(0, 2000));
    return ok({ from, to, items, capped: all.length > 2000, totals, insights: { cost_per_minute: totals.minutes ? safe(totals.total_cost_ils / totals.minutes) : 0, short_call_share: all.length ? safe(all.filter(s => n(s.duration_seconds) < 60).length / all.length) : 0, top_customers: aggregate("customer_id").slice(0, 5), by_teacher: aggregate("teacher") } });
  }
  if (path === "/v1/admin/crm/analytics") {
    const details = [...data.people.values()].filter(p => !excluded.has(p.id)).map(p => personDetails(data, p));
    const people = details.map(p => p.summary);
    const statuses = Object.fromEntries(Object.keys(STATUS_LABELS).map(k => [k, people.filter(p => p.status === k).length]));
    const sources = new Map<string, { source: string; leads: number; trials: number; paying: number; revenue_ils: number; minutes: number }>();
    for (const p of people) {
      const row = sources.get(p.ad_source) || { source: p.ad_source, leads: 0, trials: 0, paying: 0, revenue_ils: 0, minutes: 0 };
      row.leads++; if (p.calls_count) row.trials++; if (p.status === "paying") row.paying++;
      row.revenue_ils += p.revenue_ils; row.minutes += p.minutes_used; sources.set(p.ad_source, row);
    }
    const days = new Map<string, { date: string; leads: number; active: number; calls: number }>();
    for (let i = 29; i >= 0; i--) { const date = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); days.set(date, { date, leads: 0, active: 0, calls: 0 }); }
    for (const { summary, times } of details) {
      const first = summary.first_seen?.slice(0, 10);
      if (first && days.has(first)) days.get(first)!.leads++;
      const activityDays = new Set(times.map(time => time.slice(0, 10)));
      if (first) activityDays.add(first);
      for (const date of activityDays) if (days.has(date)) days.get(date)!.active++;
    }
    for (const [id, rows] of data.sessions) if (!excluded.has(id)) for (const s of rows) { const date = String(s.started_at).slice(0, 10); if (days.has(date)) days.get(date)!.calls++; }
    const cardOrders = [...data.paymentOrders.entries()].filter(([id]) => !excluded.has(id)).flatMap(([, rows]) => rows);
    return ok({ generated_at: new Date().toISOString(), totals: { leads: people.length, customers_with_calls: people.filter(p => p.calls_count).length, calls: people.reduce((a, p) => a + p.calls_count, 0), minutes: safe(people.reduce((a, p) => a + p.minutes_used, 0)), revenue_ils: safe(people.reduce((a, p) => a + p.revenue_ils, 0)), estimated_cost_ils: safe(people.reduce((a, p) => a + p.total_cost_ils, 0)), callbacks_waiting: details.filter(p => p.callback).length, card_orders: cardOrders.length, card_paid: cardOrders.filter(o => o.state === "paid").length }, statuses, sources: [...sources.values()].map(s => ({ ...s, conversion_pct: s.leads ? safe(s.paying / s.leads * 100) : 0 })).sort((a, b) => b.leads - a.leads), days: [...days.values()] });
  }
  if (match[2]) {
    const id = decodeURIComponent(match[2]), p = data.people.get(id);
    if (!p) throw new HttpError(404, "הלקוח לא נמצא");
    if (request.method === "DELETE") return resetCustomer(request, env, person(data, p), actor);
    const [practice, calls, service] = await Promise.all([
      practiceInternal(env.DB, id),
      withCallMix(env.DB, (data.sessions.get(id) || []).map(s => costCall(data, s)).sort((a, b) => b.started_at.localeCompare(a.started_at))),
      // Service conversations are recordings only, never lessons or practice minutes.
      env.DB.prepare(`SELECT call_id, created_at, duration_ms FROM call_recordings
        WHERE customer_id=? AND profile_id='service-faq' ORDER BY created_at DESC, call_id DESC`).bind(id).all(),
    ]);
    return ok({ ...person(data, p), ...data.cardVoice, service_recordings: service.results, practice, journey: journey(data, id), calls, assumptions: { usd_ils: data.economics.usd_ils, telephony_rate_ils: data.economics.forecast_cost_per_minute, telephony_note: "אומדן לפי עלות הדקה החזויה בהנחות העסק; אינו חיוב ספק מאומת" } });
  }
  const params = new URL(request.url).searchParams;
  const subscriptionAccess = params.get("access") || "";
  if (subscriptionAccess && !["open", "suspended", "payment_hold", "inactive", "none"].includes(subscriptionAccess)) throw new HttpError(422, "מסנן מנוי לא תקין");
  const limit = Number(params.get("limit") || 50), cursor = params.get("cursor") || "", status = params.get("status") || "", q = (params.get("q") || "").trim().toLowerCase(), source = params.get("source") || "", sort = params.get("sort") || "last_activity", direction = params.get("direction") === "asc" ? "asc" : "desc";
  const sortable = new Set(["current_streak", "practice_days_30", "name", "status", "ad_source", "track", "first_seen", "last_activity", "calls_count", "minutes_used", "total_cost_ils", "revenue_ils", "verified_revenue_ils"]);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (status && !Object.hasOwn(STATUS_LABELS, status)) || !sortable.has(sort)) throw new HttpError(422, "מסנן לא תקין");
  const terms = q.split(/\s+/).filter(Boolean);
  let rows = [...data.people.values()].map(p => person(data, p)).filter(p => {
    const haystack = [p.name, p.phone, visiblePhone(p.phone), p.email, p.id, p.status, p.status_label, p.ad_source, p.track, p.notes].join(" ").toLowerCase();
    return terms.every(term => haystack.includes(term)) && (!source || p.ad_source === source) && (!subscriptionAccess || p.subscription.access === subscriptionAccess);
  }).sort((a: Row, b: Row) => {
    const av = a[sort] ?? "", bv = b[sort] ?? "";
    const compared = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), "he");
    return (direction === "asc" ? compared : -compared) || a.id.localeCompare(b.id);
  });
  const counts: Record<string, number> = Object.fromEntries(Object.keys(STATUS_LABELS).map(k => [k, 0]));
  for (const p of rows) counts[p.status]++;
  const total = rows.length;
  if (status) rows = rows.filter(p => p.status === status);
  const offset = cursor ? rows.findIndex(p => p.id === cursor) + 1 : 0;
  if (cursor && !offset) throw new HttpError(422, "סמן עמוד לא תקין");
  const items = rows.slice(offset, offset + limit).map(row => ({...row, voice_estimate: data.estimates.get(row.id) ?? null}));
  return ok({ items, counts, total, cursor: offset + limit < rows.length ? items.at(-1)?.id : null });
}
