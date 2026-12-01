import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ProviderBalancesPanel } from "../../src/components/dashboard/ProviderBalancesPanel";
import { openRouterKeyBalance } from "../../src/components/dashboard/providerBalanceData";
import { Workspace } from "../../src/components/dashboard/Workspace";

const state = vi.hoisted(() => ({ report: null, loading: false, error: false }));
vi.mock("lucide-react", () => Object.fromEntries([
  "LayoutDashboard", "Users", "Phone", "Wallet", "AudioLines", "BookOpen", "BarChart3", "MessageSquare", "ListChecks", "Search", "Menu", "ChevronLeft",
].map(name => [name, () => null])));
vi.mock("react", async importOriginal => ({
  ...await importOriginal(),
  useEffect: () => {},
  useState: initial => [initial === null ? state.report : initial === true ? state.loading : initial === false ? state.error : initial],
}));

it("shows the Hebrew owner navigation, separates a key cap from account credit, and labels unknown forecasts", () => {
  state.report = {
    generatedAt: "2026-11-26T12:00:00.000Z", windowStart: "2026-11-19T00:00:00.000Z", windowEnd: "2026-11-26T00:00:00.000Z",
    items: [
      { id: "openrouter", account: "school-voice", status: "key-limit", balance: 0.15, keyLimit: 0.5, keyUsage: 0.35, daysLeft: 2 },
      { id: "openrouter", account: "yiddish", status: "key-limit", balance: 0.1, keyLimit: 0.5, daysLeft: 1, forecastExcludesByok: true },
      { id: "gemini", status: "no-api", balance: null, daysLeft: null },
      { id: "inworld", status: "no-api", balance: null, daysLeft: null, manualBalance: { balance: null, topups: 30, updatedAt: "2026-11-26T12:00:00.000Z" } },
      { id: "soniox", status: "account-balance", balance: 1, daysLeft: 2, usage: { kind: "provider-usd", amount: 3.5 } },
    ],
  };
  const base = "/dashboard/crm";
  expect(JSON.stringify(Workspace({ base, view: "provider-balances", owner: true }))).toContain('"href":"/dashboard/crm?view=provider-balances","aria-current":"page"');
  expect(JSON.stringify(Workspace({ base, view: "today", owner: false }))).not.toContain("?view=provider-balances");
  const html = renderToStaticMarkup(ProviderBalancesPanel({ request: vi.fn() }));
  for (const label of ["יתרות ספקים ותחזית", "מפתח מורה אנגלית", "0.50", "לא של החשבון", "כ־2 ימים", "אין API ליתרה", "אין צפי זמין", "שימוש ב־BYOK עשוי לקצר את הצפי"]) expect(html).toContain(label);
  expect(html).toContain("ליום בממוצע");
  expect(html).toContain("בהפקדות · יתרת פתיחה אינה ידועה");
  expect(html).toContain("רישום ידני");
});

it("interprets the pilot model-status shape without forecasting across a reset or dividing by zero", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  const pilot = { status: 200, limit: 0.5, limit_remaining: 0.3, limit_reset: "daily", usage: 1.4, usage_weekly: 0.7 };
  expect(openRouterKeyBalance(pilot, "yiddish", now)).toMatchObject({
    status: "key-limit", account: "yiddish", keyLimit: 0.5, balance: 0.3, keyUsage: 1.4, daysLeft: null,
  });
  expect(openRouterKeyBalance({ ...pilot, limit_remaining: -0.1 }, "yiddish", now)).toMatchObject({ balance: 0, daysLeft: 0 });
  expect(openRouterKeyBalance({ ...pilot, limit_reset: null, usage_weekly: 0 }, "yiddish", now).daysLeft).toBeNull();
  expect(openRouterKeyBalance({ ...pilot, limit_reset: null }, "yiddish", now)).toMatchObject({ daysLeft: expect.closeTo(1.5), forecastExcludesByok: true });
  expect(openRouterKeyBalance({ ...pilot, limit_reset: null }, "school-voice", now).daysLeft).toBeNull();
});
