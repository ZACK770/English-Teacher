import { normalizePhone } from "./callbacks";
import { eligibleMarketingPhones } from "./contact-suppression";
import { type Env, HttpError, nowIso } from "./env";

const MAX_TEXT = 250_000;
const MAX_ROWS = 10_000;

/** Only input candidates are tested; the caller never receives the suppression
 * registry or identities. No storage, logging, campaign send, or provider API. */
export async function campaignPreflight(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "פעולה לא נתמכת");
  if (Number(request.headers.get("Content-Length")) > MAX_TEXT * 4 + 100)
    throw new HttpError(413, "רשימת הטלפונים ארוכה מדי");
  const body = await request.json().catch(() => null) as {text?: unknown} | null;
  if (typeof body?.text !== "string" || body.text.length > MAX_TEXT)
    throw new HttpError(400, "יש להדביק רשימת מספרי טלפון תקינה (עד 250,000 תווים)");
  const entries = body.text.split(/[\r\n,;\t]+/).map(row => row.trim()).filter(Boolean);
  if (!entries.length || entries.length > MAX_ROWS)
    throw new HttpError(400, "יש להזין בין 1 ל־10,000 מספרים בכל בדיקה");
  let invalid = 0, duplicates = 0;
  const unique = new Set<string>();
  for (const entry of entries) {
    const phone = normalizePhone(entry);
    if (!phone) { invalid++; continue; }
    if (unique.has(phone)) { duplicates++; continue; }
    unique.add(phone);
  }
  // Query failure must return an error, never an unfiltered list.
  const eligible = await eligibleMarketingPhones(env.DB, [...unique]);
  return Response.json({ checked_at: nowIso(), input: entries.length, invalid, duplicates,
    suppressed: unique.size - eligible.length, eligible: eligible.length, phones: eligible },
    { headers: { "Cache-Control": "no-store" } });
}
