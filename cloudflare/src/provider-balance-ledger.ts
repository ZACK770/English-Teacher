import { z } from "zod";
import { nowIso } from "./env";

export const LedgerEntrySchema = z.object({
  provider: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9-]{1,39}$/),
  kind: z.enum(["topup", "set"]),
  amount_usd: z.number().finite().nonnegative().max(1_000_000)
    .refine(value => value === Math.round(value * 100) / 100),
  note: z.string().trim().max(500).optional(),
}).strict().refine(entry => entry.kind === "set" || entry.amount_usd > 0);

export async function addBalanceEntry(db: D1Database, entry: z.output<typeof LedgerEntrySchema>) {
  const created_at = nowIso();
  const row = await db.prepare(`INSERT INTO provider_balance_ledger (provider, kind, amount_cents, note, created_at)
    VALUES (?,?,?,?,?) RETURNING id`)
    .bind(entry.provider, entry.kind, Math.round(entry.amount_usd * 100), entry.note ?? null, created_at)
    .first<{ id: number }>();
  return { id: row!.id, ...entry, created_at };
}

export async function listRecordedBalances(db: D1Database) {
  const { results } = await db.prepare(`WITH latest AS (
    SELECT provider, MAX(CASE WHEN kind = 'set' THEN id END) AS baseline, MAX(id) AS last_id
    FROM provider_balance_ledger GROUP BY provider
  )
  SELECT latest.provider, latest.baseline, entry.created_at AS updated_at,
    SUM(ledger.amount_cents) AS total, SUM(CASE WHEN ledger.kind = 'topup' THEN ledger.amount_cents ELSE 0 END) AS topups
  FROM latest JOIN provider_balance_ledger entry ON entry.id = latest.last_id
  JOIN provider_balance_ledger ledger ON ledger.provider = latest.provider AND ledger.id >= COALESCE(latest.baseline, 0)
  GROUP BY latest.provider ORDER BY latest.provider`).all<{
    provider: string; baseline: number | null; updated_at: string; total: number; topups: number;
  }>();
  return results.map(row => ({
    provider: row.provider,
    balance_usd: row.baseline === null ? null : row.total / 100,
    topups_usd: row.topups / 100,
    updated_at: row.updated_at,
  }));
}
