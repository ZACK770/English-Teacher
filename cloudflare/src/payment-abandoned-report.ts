import { BusinessStore } from "./business";
import { type Env, nowIso, randomHex } from "./env";
import { manageKeva } from "./nedarim";
import { PaymentStore, PREFIX } from "./payments";

const REPORT_KIND = "payment-abandoned-report";
const LOCK_KIND = "payment-abandoned-report-lock";
const PAGE_SIZE = 2000;
const MAX_PAGES = 5;
const MAX_ORDERS = 500;
const ORDER_AGE_MS = 15 * 60_000;
const REPORT_INTERVAL_MS = 24 * 60 * 60_000;
const MANUAL_INTERVAL_MS = 5 * 60_000;
const LOCK_TIMEOUT_MS = 15 * 60_000;

type Source = "history" | "errors" | "keva";
type SourceState = "complete" | "ambiguous" | "error";
type Outcome = "found" | "absent-complete" | "ambiguous" | "error";
type Candidate = { id: string; state: string; updated_at: string };
type SourceProof = {
  state: SourceState; pages: number; rows: number; last_id: number;
  validated_pages: Array<{ rows: number; last_id: number }>;
  reason: "short_final_page" | "page_limit" | "invalid_page" | "invalid_row" | "invalid_cursor" | "provider_error" | "no_candidates";
};
type SourceResult = { proof: SourceProof; matches: Map<string, number> };

const candidateSQL = `SELECT p.id,p.state,p.updated_at FROM payment_orders p
  WHERE p.channel='phone' AND p.state='issued' AND json_extract(p.snapshot,'$.billing')='monthly'
    AND julianday(p.updated_at)<=julianday(?)
    AND NOT EXISTS(SELECT 1 FROM subscriptions s WHERE s.customer_id=p.customer_id AND s.status IN ('active','paused','past_due'))
  ORDER BY p.created_at,p.id LIMIT ${MAX_ORDERS + 1}`;

// Disputed failures are never evidence for releasing an abandoned order.
const failedSQL = `SELECT p.id,p.state,p.updated_at FROM payment_orders p
  WHERE p.channel='phone' AND p.state='failed' AND json_extract(p.snapshot,'$.billing')='monthly'
    AND julianday(p.updated_at) BETWEEN julianday(?1,'-2 days') AND julianday(?1)
    AND EXISTS(SELECT 1 FROM payment_issues i WHERE i.order_id=p.id AND i.kind='pbx_failure' AND i.status='open')
  ORDER BY p.updated_at DESC,p.id LIMIT ${MAX_ORDERS + 1}`;

const sourceSpec = {
  history: { action: "GetHistoryJson", field: "TransactionId" },
  errors: { action: "GetErrorLogsJson", field: "ID" },
  keva: { action: "GetKevaJson", field: "KevaId" },
} as const;

type Report = {
  run_id: string; started_at: string; completed_at: string; cutoff: string;
  candidate_limit: number; candidates_truncated: boolean; page_size: number; max_pages: number;
  source_proof: Record<Source, SourceProof>;
  failed_pbx?: { truncated: boolean; reviews: Report["orders"] };
  orders: Array<{ order_id: string; state_at_start: string; state_updated_at: string; state_unchanged: boolean; result: Outcome; matches: Record<Source, number> }>;
};

async function sourceScan(env: Env, source: Source, categories: Set<string>): Promise<SourceResult> {
  const { action, field } = sourceSpec[source];
  const store = new PaymentStore(new BusinessStore(env.DB));
  const matches = new Map<string, number>();
  let pages = 0, rows = 0, cursor = 0;
  const validatedPages: SourceProof["validated_pages"] = [];
  const finish = (state: SourceState, reason: SourceProof["reason"]): SourceResult => ({ proof: { state, reason, pages, rows, last_id: cursor, validated_pages: validatedPages }, matches });
  for (let page = 0; page < MAX_PAGES; page++) {
    let data: unknown;
    try {
      // Use only the same authenticated, existing Manage3 report endpoints as
      // syncKevas and PaymentStore.reconcile. No gateway/charge/update action.
      data = source === "keva"
        ? JSON.parse(await manageKeva(env, { Action: action, MaxId: String(PAGE_SIZE), ...(cursor ? { LastId: String(cursor) } : {}) }))
        : await store.providerRows(env, action, cursor);
    } catch { return finish("error", "provider_error"); }
    pages++;
    if (!Array.isArray(data) || data.length > PAGE_SIZE) return finish("ambiguous", "invalid_page");
    let previous = cursor;
    const pageMatches = new Map<string, number>();
    for (const raw of data) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return finish("ambiguous", "invalid_row");
      const row = raw as Record<string, unknown>;
      // Missing category/ID makes absence unprovable. An empty category is
      // valid, but only the exact generated category counts as a match.
      if (typeof row.Groupe !== "string" || !/^\d+$/.test(String(row[field] ?? ""))) return finish("ambiguous", "invalid_row");
      const id = Number(row[field]);
      if (!Number.isSafeInteger(id) || id <= previous) return finish("ambiguous", "invalid_cursor");
      previous = id;
      if (categories.has(row.Groupe)) pageMatches.set(row.Groupe, (pageMatches.get(row.Groupe) ?? 0) + 1);
    }
    // Commit only fully validated page counts/cursor. Never persist raw rows,
    // provider messages, contact information or card data.
    for (const [key, count] of pageMatches) matches.set(key, (matches.get(key) ?? 0) + count);
    rows += data.length;
    cursor = previous;
    validatedPages.push({ rows: data.length, last_id: cursor });
    if (data.length < PAGE_SIZE) return finish("complete", "short_final_page");
  }
  return finish("ambiguous", "page_limit");
}

const noStore = { "Cache-Control": "no-store" };

export async function latestAbandonedPaymentReport(env: Env): Promise<Report | null> {
  const row = await env.DB.prepare("SELECT body FROM console_records WHERE kind=? ORDER BY created_at DESC,id DESC LIMIT 1").bind(REPORT_KIND).first<{ body: string }>();
  return row ? JSON.parse(row.body) as Report : null;
}

async function readCandidates(env: Env, cutoff: string, sql = candidateSQL): Promise<Candidate[]> {
  const result = await env.DB.prepare(sql).bind(cutoff).all<Candidate>();
  return result.results;
}

export async function abandonedPaymentReport(env: Env): Promise<Report | null> {
  const started = nowIso(), runId = randomHex(16);
  const cutoff = new Date(Date.parse(started) - ORDER_AGE_MS).toISOString();
  const lockCutoff = new Date(Date.parse(started) - LOCK_TIMEOUT_MS).toISOString();
  const lock = await env.DB.prepare(`INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES (?,'current',?,?,?)
    ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at
    WHERE julianday(console_records.updated_at)<=julianday(?)`)
    .bind(LOCK_KIND, JSON.stringify({ run_id: runId }), started, started, lockCutoff).run();
  if (!lock.meta.changes) return null;
  try {
    const queried = await readCandidates(env, cutoff);
    const candidates = queried.slice(0, MAX_ORDERS);
    const failed = await readCandidates(env, cutoff, failedSQL);
    const reviewed = [...candidates, ...failed.slice(0, MAX_ORDERS)];
    const categories = new Set(reviewed.filter(c => /^[0-9a-f]{32}$/.test(c.id)).map(c => PREFIX + c.id));
    // If there is no candidate, avoid any provider call.
    const empty = (): SourceResult => ({ proof: { state: "ambiguous", reason: "no_candidates", pages: 0, rows: 0, last_id: 0, validated_pages: [] }, matches: new Map() });
    const [history, errors, keva] = categories.size
      ? await Promise.all([sourceScan(env, "history", categories), sourceScan(env, "errors", categories), sourceScan(env, "keva", categories)])
      : [empty(), empty(), empty()];
    const source = { history, errors, keva };
    const sourceProof = { history: history.proof, errors: errors.proof, keva: keva.proof };
    const proofs = Object.values(sourceProof);
    const unchangedRows = new Map((await readCandidates(env, cutoff)).map(row => [row.id, row]));
    if (failed.length) {
      for (const row of await readCandidates(env, cutoff, failedSQL)) unchangedRows.set(row.id, row);
    }
    const checked: Report["orders"] = reviewed.map(candidate => {
      const category = PREFIX + candidate.id;
      const unchanged = unchangedRows.get(candidate.id);
      const stateUnchanged = unchanged?.state === candidate.state && unchanged.updated_at === candidate.updated_at;
      const matches = { history: source.history.matches.get(category) ?? 0, errors: source.errors.matches.get(category) ?? 0, keva: source.keva.matches.get(category) ?? 0 };
      let result: Outcome;
      if (Object.values(matches).some(count => count > 0)) result = "found";
      else if (proofs.some(proof => proof.state === "error")) result = "error";
      else if (!stateUnchanged || !categories.has(category) || proofs.some(proof => proof.state !== "complete")) result = "ambiguous";
      else result = "absent-complete";
      return { order_id: candidate.id, state_at_start: candidate.state, state_updated_at: candidate.updated_at, state_unchanged: stateUnchanged, result, matches };
    });
    const completed = nowIso();
    const report: Report = {
      run_id: runId, started_at: started, completed_at: completed, cutoff, candidate_limit: MAX_ORDERS,
      candidates_truncated: queried.length > MAX_ORDERS, page_size: PAGE_SIZE, max_pages: MAX_PAGES,
      source_proof: sourceProof, orders: checked.slice(0, candidates.length),
      failed_pbx: { truncated: failed.length > MAX_ORDERS, reviews: checked.slice(candidates.length) },
    };
    // Only these review/audit records are written. No payment order, lease,
    // standing order, subscription or receipt is updated or released.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES (?,?,?,?,?)").bind(REPORT_KIND, runId, JSON.stringify(report), completed, completed),
      env.DB.prepare("INSERT INTO console_audit(action,entity_id,created_at) VALUES (?,?,?)").bind("payment:abandoned_report", runId, completed),
    ]);
    return report;
  } finally {
    await env.DB.prepare("DELETE FROM console_records WHERE kind=? AND id='current' AND json_extract(body,'$.run_id')=?").bind(LOCK_KIND, runId).run();
  }
}

export async function maybeRunAbandonedPaymentReport(env: Env) {
  if (!env.NEDARIM_MOSAD_ID || !env.NEDARIM_API_KEY) return;
  const last = await env.DB.prepare("SELECT created_at,json_type(body,'$.failed_pbx') AS coverage FROM console_records WHERE kind=? ORDER BY created_at DESC,id DESC LIMIT 1").bind(REPORT_KIND).first<{ created_at: string; coverage: string | null }>();
  const cutoff = new Date(Date.now() - ORDER_AGE_MS).toISOString();
  if (last && Date.now() - Date.parse(last.created_at) < REPORT_INTERVAL_MS) {
    // Backfill an older-format report once, only if a disputed failure exists.
    if (last.coverage || !(await readCandidates(env, cutoff, failedSQL)).length) return;
  } else if (!(await readCandidates(env, cutoff)).length && !(await readCandidates(env, cutoff, failedSQL)).length) return;
  await abandonedPaymentReport(env);
}

export async function abandonedPaymentReportResponse(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") return Response.json({ report: await latestAbandonedPaymentReport(env) }, { headers: noStore });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: noStore });
  if (!env.NEDARIM_MOSAD_ID || !env.NEDARIM_API_KEY) return Response.json({ error: "Nedarim reporting not configured" }, { status: 409, headers: noStore });
  const recent = await latestAbandonedPaymentReport(env);
  if (recent && Date.now() - Date.parse(recent.completed_at) < MANUAL_INTERVAL_MS) return Response.json({ report: recent }, { headers: noStore });
  const report = await abandonedPaymentReport(env);
  return report ? Response.json({ report }, { headers: noStore }) : Response.json({ error: "Report already in progress" }, { status: 409, headers: noStore });
}
