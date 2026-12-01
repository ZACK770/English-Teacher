import { createHash, timingSafeEqual } from "node:crypto";
import { handleAdmin } from "./api";
import { bearer, HttpError, type Env, type Settings } from "./env";
import { addBalanceEntry, LedgerEntrySchema, listRecordedBalances } from "./provider-balance-ledger";
import { isRuntimeSetting, parseRuntimeValue, runtimeSettings, writeRuntimeSetting } from "./runtime-settings";

const headers = { "Cache-Control": "no-store" };
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function handleOps(request: Request, env: Env, s: Settings, path: string): Promise<Response> {
  const token = bearer(request.headers.get("Authorization"));
  if (!token || !env.OPS_API_TOKEN || !timingSafeEqual(digest(token), digest(env.OPS_API_TOKEN))) {
    return Response.json({ detail: "נדרש מפתח API תקין" }, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  }

  const method = request.method;
  if (path === "/v1/ops/provider-balances") {
    if (method === "GET") return Response.json({ balances: await listRecordedBalances(env.DB) }, { headers });
    if (method === "POST") {
      const parsed = LedgerEntrySchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) throw new HttpError(422, "רישום יתרה לא תקין");
      return Response.json(await addBalanceEntry(env.DB, parsed.data), { status: 201, headers });
    }
  }
  if (path === "/v1/ops/settings" && method === "GET") {
    return Response.json({ settings: await runtimeSettings(env) }, { headers });
  }
  const setting = path.match(/^\/v1\/ops\/settings\/([A-Z_]+)$/)?.[1];
  if (setting && isRuntimeSetting(setting) && (method === "PUT" || method === "DELETE")) {
    if (method === "PUT") {
      const body = await request.json<{ value?: unknown }>().catch(() => null);
      const parsed = parseRuntimeValue(setting, body?.value);
      if (!parsed.success) throw new HttpError(422, "ערך הגדרה לא תקין");
      await writeRuntimeSetting(env.DB, setting, parsed.data);
    } else {
      await writeRuntimeSetting(env.DB, setting);
    }
    return Response.json((await runtimeSettings(env)).find(row => row.key === setting), { headers });
  }

  let adminPath: string | undefined;
  const bot = path.match(/^\/v1\/ops\/bots\/([a-z][a-z0-9-]*)(?:\/(versions|restore\/[1-9]\d*))?$/);
  if (path === "/v1/ops/bots" && method === "GET") adminPath = "/v1/admin/bots";
  else if (bot) {
    const [, id, action] = bot;
    if (!action && ["GET", "PUT", "PATCH"].includes(method)) adminPath = "/v1/admin/config/" + id;
    else if ((action === "versions" && method === "GET") || (action?.startsWith("restore/") && method === "POST")) {
      adminPath = `/v1/admin/bots/${id}/${action}`;
    }
  }
  if (adminPath) {
    const response = await handleAdmin(request, env, s, adminPath, true);
    if (response) {
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
  }
  return Response.json({ detail: "הנתיב לא נמצא" }, { status: 404, headers });
}
