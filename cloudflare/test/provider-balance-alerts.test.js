import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { dispatchProviderBalanceAlerts } from "../src/provider-balance-alerts";
import { refreshProviderFunding } from "../src/provider-balances";

const scheduledAt = Date.parse("2026-12-01T08:00:00Z");
const keys = { OPENROUTER_MANAGEMENT_API_KEY: "router", SONIOX_ORG_API_KEY: "soniox" };

afterEach(() => vi.unstubAllGlobals());

function mockProviders({ credits = 5, sonioxBalance = "10", invoice = false, activityStatus = 200 } = {}) {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    switch (pathname) {
      case "/api/v1/credits":
        expect(init.headers.Authorization).toBe("Bearer router");
        return Response.json({ data: { total_credits: 10, total_usage: 10 - credits } });
      case "/api/v1/activity": return Response.json({ data: [
        { date: "2026-11-23", usage: 100 }, { date: "2026-11-24", usage: 7 }, { date: "2026-12-01", usage: 100 },
      ] }, { status: activityStatus });
      case "/v1/organization/balance":
        expect(init.headers.Authorization).toBe("Bearer soniox");
        return sonioxBalance === null ? new Response(null, { status: 503 }) :
          Response.json({ available_balance_usd: sonioxBalance, invoice_billing_enabled: invoice });
      case "/v1/organization/usage/summary":
        expect(searchParams.get("start_time")).toBe("2026-11-24T00:00:00.000Z");
        expect(searchParams.get("end_time")).toBe("2026-12-01T00:00:00.000Z");
        return Response.json({ total: { total_cost_usd: "7.0000" } });
      case "/campaignApi.php":
        calls.push(JSON.parse(init.body));
        return Response.json({ status: "OK", errorCode: 0 });
      default: throw new Error("Unexpected request");
    }
  }));
  return calls;
}

it("forecasts from completed UTC days and distinguishes invoicing from a prepaid balance", async () => {
  mockProviders({ credits: 3, invoice: true });
  await expect(refreshProviderFunding(keys, scheduledAt)).resolves.toMatchObject([
    { id: "openrouter", account: "billing", status: "account-balance", balance: 3, daysLeft: 3, usage: { kind: "provider-usd", amount: 7 } },
    { id: "soniox", status: "invoiced", balance: null, daysLeft: null },
  ]);
});

it("calls once per provider and UTC day for low or stale data, but not at exactly three days", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(readFileSync(new URL("../migrations/0036_provider_balance_alerts.sql", import.meta.url), "utf8"));
    const env = {
      ...keys, PROVIDER_BALANCE_ALERT_TO: "052-7180504", TLIVR_SYSTEM_API_KEY: "test",
      DB: { prepare: query => ({ bind: (...args) => ({ first: async column => sql.prepare(query).get(...args)?.[column] }) }) },
    };
    const healthyCalls = mockProviders({ credits: 3 });
    await dispatchProviderBalanceAlerts(env, scheduledAt);
    expect(healthyCalls).toEqual([]);

    const calls = mockProviders({ credits: 2, sonioxBalance: null });
    await Promise.all([dispatchProviderBalanceAlerts(env, scheduledAt), dispatchProviderBalanceAlerts(env, scheduledAt)]);
    expect(calls).toHaveLength(2);
    expect(calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ phones: ["0527180504"], dialRetries: 1, audioText: "ספיקול, אופן ראוטר. נותרו כ-2 ימי שימוש." }),
      expect.objectContaining({ phones: ["0527180504"], dialRetries: 1, audioText: "ספיקול, סוניוקס. נתוני היתרה או השימוש לא התעדכנו. אין צפי זמין." }),
    ]));
    expect(sql.prepare("SELECT provider, utc_day FROM provider_balance_alerts ORDER BY provider").all()).toEqual([
      { provider: "openrouter", utc_day: "2026-12-01" }, { provider: "soniox", utc_day: "2026-12-01" },
    ]);
  } finally {
    sql.close();
  }
});

it("does not guess days left when usage is unavailable, but still detects an exhausted balance", async () => {
  mockProviders({ credits: 0, activityStatus: 503, sonioxBalance: "1.25" });
  await expect(refreshProviderFunding(keys, scheduledAt)).resolves.toMatchObject([
    { id: "openrouter", balance: 0, daysLeft: 0 },
    { id: "soniox", balance: 1.25, daysLeft: 1.25 },
  ]);
});
