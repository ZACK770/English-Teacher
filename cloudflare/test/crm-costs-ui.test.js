import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CrmCostsPanel } from "../../src/components/dashboard/CrmCostsPanel";

const view = vi.hoisted(() => ({ report: null, sort: "total_cost_ils", ascending: false }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal(),
  useEffect: () => {},
  useState: initial => {
    if (initial === null) return [view.report];
    if (initial === true) return [false];
    if (initial === "total_cost_ils") return [view.sort, value => { view.sort = value; }];
    if (initial === false) return [view.ascending, value => { view.ascending = value; }];
    return [typeof initial === "function" ? initial() : initial];
  },
}));

function findAiSort(node) {
  if (Array.isArray(node)) return node.map(findAiSort).find(Boolean);
  if (node?.type === "button" && node.props.children[0] === "עלות בינה מלאכותית") return node;
  return node?.props && findAiSort(node.props.children);
}

it("sorts by unrounded USD when the displayed shekel costs tie", () => {
  const row = { customer_id: "1", teacher: "Teacher", started_at: "2026-11-29", duration_seconds: 30,
    ai_cost_ils: 0.01, total_cost_ils: 0.01, telephony_cost_ils: 0 };
  view.report = {
    items: [
      { ...row, call_id: "low", customer_name: "Lower cost", ai_cost_usd: 0.00270 },
      { ...row, call_id: "high", customer_name: "Higher cost", ai_cost_usd: 0.00271 },
    ],
    totals: { calls: 2, minutes: 1, ai_cost_ils: 0.02, telephony_cost_ils: 0, total_cost_ils: 0.02 },
    insights: { cost_per_minute: 0.02, short_call_share: 1, top_customers: [], by_teacher: [] },
  };
  const render = () => CrmCostsPanel({ request: vi.fn(), base: "/dashboard/crm" });
  findAiSort(render()).props.onClick();
  const descending = renderToStaticMarkup(render());
  expect(descending).toContain('<table class="crm-call-costs-table">');
  expect(descending.indexOf("Higher cost")).toBeLessThan(descending.indexOf("Lower cost"));
  findAiSort(render()).props.onClick();
  const ascending = renderToStaticMarkup(render());
  expect(ascending.indexOf("Lower cost")).toBeLessThan(ascending.indexOf("Higher cost"));
});
