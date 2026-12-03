import type { BusinessStore } from "./business";
import { extensionPath } from "./env";
import { schoolFaqMonthlyDetails, type SchoolFaq } from "./school-faq";

export const FAQ_SALES_KEY = "7";
export const FAQ_SALES_PROMPT = "לפרטים נוספים על החבילות והתנאים הקישו שבע.";
export const FAQ_MENU = "למידע על המסלולים ותכולתם הקישו אחת. על התשלום והחידוש הקישו שתיים. לבירור וביטול מנוי, או לשירות לקוחות, הקישו שלוש. לחזרה לתפריט החבילות הקישו אפס.";
export const FAQ_RETURN = "לחזרה לתפריט המידע הקישו אפס. לשירות לקוחות הקישו תשע.";
const FAQ_NAME = "isaacSalesFaq";
const BACK_NAME = "isaacSalesFaqBack";
const FULL = "isaacPackage";
const SINGLE = "isaacSinglePackage";
const CLEAR_FAQ = [FAQ_NAME, BACK_NAME];
const CLEAR_ALL = [...CLEAR_FAQ, FULL, SINGLE, "isaacSalesService", "isaacSales"];
type Response = Record<string, any>;
type FaqState = { customer: string; menu: typeof FULL | typeof SINGLE; fullFromSingle: boolean; open: boolean };

// Same authenticated /3 callback; never expose a new native PBX extension or
// treat informational keys as purchase consent. State binds the entry to the
// menu that actually offered the unused key, not an arbitrary caller parameter.
function faqMenu(): Response {
  return { type: "simpleMenu", name: FAQ_NAME, enabledKeys: "0,1,2,3", timeout: 7, times: 2, post: true,
    errorReturn: "ERROR", files: [{ text: FAQ_MENU }], removeParams: CLEAR_FAQ };
}

function infoMenu(text: string): Response {
  return { type: "simpleMenu", name: BACK_NAME, enabledKeys: "0,9", timeout: 7, times: 2, post: true,
    errorReturn: "ERROR", files: [{ text }, { text: FAQ_RETURN }], removeParams: CLEAR_FAQ };
}

export async function salesFaqResponse(
  b: BusinessStore, base: string, p: Record<string, string>, customerId: string,
  loadFaq: () => Promise<SchoolFaq>, hasOrder: () => Promise<boolean>,
  ordinary: (params: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  const key = "payments:" + p.PBXcallId;
  const existing = (await b.loadContext(key)).sales_faq as FaqState | undefined;
  const save = (value: FaqState | null) => b.saveContext(key, { sales_faq: value });
  const render = async (params: Record<string, string>): Promise<Response> => {
    const result = await ordinary(params);
    const enabled = typeof result.enabledKeys === "string" ? result.enabledKeys.split(",") : [];
    if (result.type === "simpleMenu" && [FULL, SINGLE].includes(result.name) && enabled.length &&
        !enabled.includes(FAQ_SALES_KEY) && Array.isArray(result.files)) {
      await save({ customer: customerId, menu: result.name, fullFromSingle: result.name === FULL && params[SINGLE] === "9", open: false });
      return { ...result, enabledKeys: [...enabled, FAQ_SALES_KEY].join(","), files: [...result.files, { text: FAQ_SALES_PROMPT }] };
    }
    if (existing) await save(null);
    return result;
  };
  if (p.PBXcallStatus === "HANGUP" || p.isaacPayStatus || p.isaacPayConfirm || p.isaacPayExit) return render(p);
  const state = existing?.customer === customerId ? existing : undefined;
  const entry = state && !state.open && p[state.menu] === FAQ_SALES_KEY;
  if (!state || (!entry && !state.open)) return render(p);
  // If an order appeared, payment lifecycle remains authoritative and a stale
  // FAQ callback must not intercept settlement/confirmation.
  if (await hasOrder()) return render(p);
  const select = p[FAQ_NAME];
  const back = p[BACK_NAME];
  const backToSales = async (): Promise<Response> => {
    const clean = { ...p };
    for (const name of CLEAR_ALL) delete clean[name];
    if (state.fullFromSingle) clean[SINGLE] = "9";
    await save(null);
    const result = await render(clean);
    const remove = CLEAR_ALL.filter(name => !(state.fullFromSingle && name === SINGLE));
    return { ...result, removeParams: [...new Set([...(result.removeParams ?? []), ...remove])] };
  };
  const toService = async (): Promise<Response> => {
    await save(null);
    return { type: "goTo", goTo: extensionPath(base, "/4"), removeParams: CLEAR_ALL };
  };
  if (entry) {
    await save({ ...state, open: true });
    return { ...faqMenu(), removeParams: [...CLEAR_FAQ, state.menu] };
  }
  if (back === "9") return toService();
  if (back === "0" || back === "ERROR") return faqMenu();
  if (select === "0" || select === "ERROR") return backToSales();
  if (select === "1") return infoMenu(schoolFaqMonthlyDetails(await loadFaq()));
  if (select === "2") return infoMenu("מנוי חודשי מתחדש אוטומטית בכל חודש באשראי, וניתן לבטל בכל עת. מסלול שמשולם מראש אינו מנוי חודשי מתחדש. בעת ההצטרפות יושמעו המחיר המדויק והתנאים לאישורכם לפני תשלום מאובטח.");
  if (select === "3") return infoMenu("לבירור או לבקשת ביטול מנוי אפשר לפנות לשירות הלקוחות. " + (state.menu === SINGLE || state.fullFromSingle ? "בתפריט החבילות הראשוני ניתן גם להקיש שמונה, ואז שלוש לביטול, ולשמוע את פרטי הביטול לפני אישור מפורש. " : "") + "שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.");
  return faqMenu();
}
