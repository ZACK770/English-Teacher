import type { BusinessStore } from "./business";
import { extensionPath } from "./env";
import type { IVRResponse } from "./pbx";

type Guard = { customerId: string; path: string; name: string; misses: number; expires: number };

/** Log only recognized parameter *names* and unmatched counts, never values,
 * auth fields, arbitrary unknown key strings, URLs or raw request bodies. */
export function callbackKeyProfile(query: URLSearchParams, form: URLSearchParams) {
  const summarize = (params: URLSearchParams) => {
    const keys = [...new Set(params.keys())];
    const known = keys.filter(k => /^(?:PBX[A-Za-z]{1,32}|(?:FILEID_|DURATION_|STATUS_)?isaac[A-Za-z0-9]{1,40})$/i.test(k)).sort();
    return { known, other_count: keys.length - known.length };
  };
  return { query: summarize(query), form: summarize(form) };
}

function guardedName(path: string, base: string, name: string): boolean {
  if (path === extensionPath(base, "/2")) return name === "isaacOptions";
  if (["/2/2", "/2/2/1", "/2/2/2", "/2/2/3"].some(x => path===extensionPath(base,x))) return ["isaacLearningPref", "isaacLearningLevel", "isaacLearningTopic"].includes(name);
  if (path === extensionPath(base, "/88")) return name === "isaacQuota";
  if (path === extensionPath(base, "/4")) return name === "isaacServiceMode";
  if ([extensionPath(base, "/3"),extensionPath(base,"/3/8")].includes(path)) return name==="isaacPayExit"||name==="isaacCancelSubscription"||/^isaacBuyer(?:Package|Accounting|Faq|FaqBack|Quote[a-f0-9]{16})$/.test(name);
  return false;
}

/** Initial display is not a miss. At most one replay of an already offered,
 * unchanged menu on a missing field; a second missing callback routes to an
 * independent support extension. Explicit ERROR, hangup and actual selected
 * keys retain the normal handler behavior. No payment/order state is touched. */
export async function boundMissingMenuKey(
  b: BusinessStore, customerId: string, callId: string, path: string, base: string,
  p: Record<string, string>, result: IVRResponse, navigationRemovals: string[],
): Promise<IVRResponse> {
  const context = await b.loadContext(callId);
  const prev = context.missing_menu_key as Guard | undefined;
  const name = result.name;
  if (result.type !== "simpleMenu" || typeof name !== "string" || !guardedName(path, base, name)) {
    if (prev) await b.saveContext(callId, { missing_menu_key: null });
    return result;
  }
  const now = Date.now();
  const same = prev?.customerId === customerId && prev.path === path && prev.name === name && prev.expires > now;
  // A stale, explicitly returned parameter may identify a delayed callback from
  // an earlier screen, not a missing-input provider failure. The normal
  // per-stage validation handles it and fresh quote consent remains possible.
  // After checkout the provider can repeat the payment status without the exit key.
  const payExit = name === "isaacPayExit";
  const blank = payExit ? !p.isaacPayExit : !Object.keys(p).some(k => k.startsWith("isaac") && p[k] !== "");
  const misses = same && blank ? prev.misses + 1 : 0;
  if (misses >= 2) {
    const service = path === extensionPath(base, "/4");
    await b.saveContext(callId, { missing_menu_key: null, ...(["/2/2", "/2/2/1", "/2/2/2", "/2/2/3"].some(x=>path===extensionPath(base,x)) ? { personal_learning_menu: null } : {}) });
    return { type: "goTo", goTo: extensionPath(base, service ? "/4/1" : "/4"),
      removeParams: [...new Set([...navigationRemovals, name, ...(payExit ? ["isaacPayStatus", "CONFIRM_isaacPayStatus"] : [])])] };
  }
  await b.saveContext(callId, { missing_menu_key: { customerId, path, name, misses, expires: now + 120_000 } });
  return result;
}
