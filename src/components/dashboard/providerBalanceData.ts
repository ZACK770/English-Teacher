export type BalanceStatus = 'account-balance' | 'invoiced' | 'key-limit' | 'no-key-limit' | 'no-api' | 'permission-required' | 'unavailable';
export type UsageKind = 'provider-usd' | 'estimated-usd' | 'openrouter-week-usd' | 'characters' | 'campaign-units' | 'collections-ils';
export type ProviderId = 'openrouter' | 'gemini' | 'gemini-paid' | 'gemini-unclassified' | 'google-tts' | 'inworld' | 'soniox' | 'workers-ai' | 'technoline' | 'nedarim';
export type ProviderBalance = {
  id: ProviderId;
  account?: 'billing' | 'worker' | 'school-voice' | 'shared' | 'yiddish';
  status: BalanceStatus;
  balance: number | null;
  manualBalance?: { balance: number | null; topups: number; updatedAt: string };
  daysLeft: number | null;
  forecastExcludesByok?: boolean;
  usage?: { kind: UsageKind; amount: number };
  keyLimit?: number | null;
  keyUsage?: number;
  keyReset?: string;
};
export type ProviderBalanceReport = {
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  items: ProviderBalance[];
};

export const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

export function openRouterKeyBalance(data: Record<string, unknown> | undefined, account: ProviderBalance['account'], now: number): ProviderBalance {
  const row: ProviderBalance = { id: 'openrouter', account, status: 'unavailable', balance: null, daysLeft: null };
  if (!data || (data.limit !== null && nonnegative(data.limit) === undefined)) return row;
  row.keyLimit = nonnegative(data.limit) ?? null;
  row.keyUsage = nonnegative(data.usage);
  const weekly = nonnegative(data.usage_weekly);
  if (weekly !== undefined) row.usage = { kind: 'openrouter-week-usd', amount: weekly };
  if (row.keyLimit === null) return { ...row, status: 'no-key-limit' };
  if (typeof data.limit_remaining !== 'number' || !Number.isFinite(data.limit_remaining)) return row;
  row.status = 'key-limit';
  row.balance = Math.max(0, data.limit_remaining);
  const reset = data.limit_reset;
  if (reset === 'daily' || reset === 'weekly' || reset === 'monthly') row.keyReset = reset;
  if (row.balance === 0) return { ...row, daysLeft: 0 };
  if (weekly === undefined || (reset !== null && !row.keyReset)) return row;

  const byok = nonnegative(data.byok_usage_weekly);
  const publicUsageOnly = account === 'yiddish' && byok === undefined && data.include_byok_in_limit === undefined;
  const spend = data.include_byok_in_limit === false || byok === 0 ? weekly :
    data.include_byok_in_limit === true && byok !== undefined ? weekly + byok : publicUsageOnly ? weekly : undefined;
  const day = 86_400_000;
  const date = new Date(now);
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const monday = midnight - ((date.getUTCDay() + 6) % 7) * day;
  const elapsedDays = (now - monday) / day;
  if (spend === undefined || spend <= 0 || elapsedDays < 1) return row;
  const resetAt = reset === 'daily' ? midnight + day : reset === 'weekly' ? monday + 7 * day :
    reset === 'monthly' ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) : null;
  const forecast = row.balance * elapsedDays / spend;
  if (Number.isFinite(forecast) && (!resetAt || forecast < (resetAt - now) / day)) {
    row.daysLeft = forecast;
    if (publicUsageOnly) row.forecastExcludesByok = true;
  }
  return row;
}
