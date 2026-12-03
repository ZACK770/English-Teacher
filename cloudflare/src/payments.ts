import { markPublicSalesMenu,carryPublicSalesMenu,publicPackageForSalesAudio } from "./sales-menu-audio";
import { START_PACKAGE, START_INTRO_CAP, START_INTRO_PRICE, START_RENEWAL_PRICE, START_MINUTES, claimStartQuote, releaseUnexposedStartQuote, isStartIntroOrder, startIntroAvailability, startIntroEnabled, cancelExpiredStartSelections } from "./start-intro";
import { BusinessStore, PackageSchema } from "./business";
import { purchaseAttribution } from "./analytics";
import { CheckoutStore } from "./checkout";
import { SubscriptionStore } from "./subscriptions";
import { providerTime } from "./nedarim";
import { reconcilePhoneKeva } from "./keva-sync";
import { recordReleasedProviderEvidence, releasedLateHoldSql, RELEASED_STATE, LATE_ISSUE } from "./payment-release-evidence";
import { claimPhoneKevaFirstCharge, completePhoneKevaFirstCharge, guardPhoneKevaCreation } from "./phone-keva-charge";
import { visiblePhone } from "./phone";
import { withFailureRecording } from "./phone-audio";
import { notifyPhonePaymentRefusal } from "./payment-refusal-voice";
import { boundSalesOffer, isSalesOfferPackage, isPhonePromotionPackage, phoneFirstPrice, recordedOfferMenu, salesOfferTerms } from "./sales-offer-product";
import { HANUKKAH_DETAILS, HANUKKAH_INSTALLMENTS, HANUKKAH_PACKAGE, HANUKKAH_PAYMENT_COUNT, HANUKKAH_TERM_MONTHS, HANUKKAH_TOTAL, MONTH_AD, MONTH_DETAILS, PROMOTION_SUCCESS } from "./phone-promotion-copy";
import { subscriptionCancellationResponse } from "./subscription-cancel";
import { canPurchaseAutomatically } from "../../src/pricing";
import { customerPackageName } from "../../src/paymentCopy";
import { type Env, HttpError, extensionPath, nowIso, paymentsConfigured, randomHex, secureEqual } from "./env";

export const PREFIX = "dibura-";
const PHONE_ORDER_TTL_MS = 30 * 60_000;
export const SCHOOL_SALES_PACKAGE_IDS = ["school-step", "school-pace", "school-fluent", "school-foundations", "school-mastery"];
export const SALES_MENU_TEXT = "למנוי סטארט, 3 אימונים בשבוע, צעד ראשון לדיבור, ב־59 שקלים לחודש, הקישו 1. למנוי סמול טוק, אימון בכל יום, מתחילים לדבר באמת, ב־119 שקלים לחודש, הקישו 2. למנוי פרו, הבחירה המומלצת, אימון יומי ארוך לקצב מהיר ותוצאות, ב־199 שקלים לחודש, הקישו 3. למסלול מקס לחצי שנה, אימון בכל יום לבניית בסיס חזק, ב־690 שקלים ועד 6 תשלומים, הקישו 4. ולמסלול מאסטר לשנה שלמה, אימון בכל יום עם אוצר מילים מתקדם ותחום לבחירה, עד שליטה וביטחון, ב־1,490 שקלים ועד 12 תשלומים, הקישו 5.";
export const TERMS_STEP_TEXT = "המשך התהליך מהווה הסכמה לתנאי השימוש ולתקנון. לאישור התקנון והמשך הקישו 1. לשמיעת התקנון הקישו 2.";
export const TERMS_TEXT = `תקנון המנוי, בקצרה.
המנויים החודשיים, סטארט, סמול טוק ופרו, מתחדשים מדי חודש בהוראת קבע באשראי, ואפשר לבטל בכל עת, בלי התחייבות.
מסלול מקס לחצי שנה ומסלול מאסטר לשנה משולמים מראש, בתשלום אחד או בתשלומים.
לכל מנוי יש היקף שיחה חודשי לפי המסלול שנבחר.
התשלום מאובטח ומתבצע דרך נדרים פלוס.
לשאלות, לעזרה או לביטול, צוות השירות שלנו תמיד כאן בשבילכם.
`;

export const SALES_SINGLE_TEXT = "רוצים לדעת אנגלית?! מומלץ להתחיל בסטארט: 3 אימונים בשבוע, ב־59 שקלים לחודש. להצטרפות הקישו 1. לכל החבילות הקישו 9. להנהלת חשבונות ושירות לקוחות הקישו 8. לחזרה הקישו 0.";
export const SALES_SERVICE_TEXT = "להנהלת חשבונות הקישו 1. לבירור חשבון הקישו 2. לביטול מנוי הקישו 3. לחזרה הקישו 0.";
export const SINGLE_TERMS_STEP_TEXT = "לאישור התקנון ולהמשך לתשלום הקישו 1. לשמיעת התקנון הקישו 2. לביטול הקישו 0.";
export const SINGLE_TERMS_TEXT = "מנוי חודשי מתחדש באשראי וניתן לביטול בכל עת, ללא התחייבות. מקס לחצי שנה ומאסטר לשנה משולמים מראש, בתשלום אחד או בתשלומים. לכל מנוי מכסת שימוש חודשית הוגנת. התשלום מאובטח דרך נדרים פלוס. לעזרה ולביטול פנו לשירות.";

type MonthlyEnrollmentBlock = "active" | "existing" | "pending";

export class ExistingMonthlyEnrollmentError extends Error {
  constructor(readonly block: MonthlyEnrollmentBlock = "active") { super("Monthly enrollment unavailable"); }
}

export function monthlyEnrollmentMessage(error: ExistingMonthlyEnrollmentError): string {
  if (error.block === "pending") return "בקשת רכישה קודמת עדיין ממתינה לבדיקת התשלום. אין לשלם שוב לפני אימות.";
  if (error.block === "existing") return "כבר קיים מנוי בחשבון. אפשר לפנות לשירות הלקוחות.";
  return "כבר קיים מנוי פעיל בחשבון.";
}

export function canPurchaseByPhone(pkg: { product?: string; billing?: string; automated_purchase?: boolean; duration_months?: number }) {
  return canPurchaseAutomatically(pkg) || (pkg.product === "school" && (pkg.billing === "monthly" || !!pkg.duration_months));
}

export function safeMessage(value: unknown): string {
  let text = String(value).replace(/<[^>]*>/g, " ");
  text = text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  text = text.replace(/(?:\d[ -]?){8,}/g, "[פרטים הוסתרו]");
  text = text.replace(/(cvv\s*[:=]?\s*)\d{3,4}/gi, "$1[הוסתר]");
  return text.split(/\s+/).filter(Boolean).join(" ").slice(0, 500);
}

export function agorot(value: unknown): number {
  const text = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text) && !/^\d+\.\d*0*$/.test(text)) throw new Error("Invalid payment amount");
  const [whole, fraction = ""] = text.split(".");
  if (fraction.replace(/0+$/, "").length > 2) throw new Error("Invalid payment amount");
  const result = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isFinite(result) || result <= 0) throw new Error("Invalid payment amount");
  return result;
}

async function hmacHex(secret: string, data: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
  return [...signature].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifySignature(raw: Uint8Array, headers: Headers, secret: string, now = Date.now() / 1000): Promise<boolean> {
  const timestamp = headers.get("x-nedarim-timestamp") ?? "";
  const signature = headers.get("x-nedarim-signature") ?? "";
  if (!/^[0-9]{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) return false;
  const signed = new Uint8Array([...new TextEncoder().encode(timestamp + "."), ...raw]);
  return secureEqual(signature, "v1=" + (await hmacHex(secret, signed)));
}

export class PaymentStore {
  private db: D1Database;
  constructor(public business: BusinessStore) {
    this.db = business.db;
  }

  async issueForData(data: Record<string, any>, kind: string, message: unknown): Promise<boolean> {
    const category = String(data.Groupe ?? "");
    const orderId = category.startsWith(PREFIX) ? category.slice(PREFIX.length) : "";
    if (!/^[0-9a-f]{32}$/.test(orderId)) return false;
    const clean = kind !== "settlement_review" ? safeMessage(message) : "אי התאמה באישור התשלום, זיכוי או ביטול. יש לבדוק את העסקה מול נדרים פלוס.";
    const fingerprint = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([orderId, kind, clean, String(data.TransactionId ?? "")])))),
    ].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (!(await this.db.prepare("SELECT 1 FROM payment_orders WHERE id=?").bind(orderId).first())) return false;
    await this.db.prepare("INSERT OR IGNORE INTO payment_issues (id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)").bind(fingerprint, orderId, kind, clean, nowIso()).run();
    return true;
  }

  async recordOrderRefusal(data: Record<string, any>, env?: Env) {
    const message = data.Message ?? "החיוב סורב";
    if (!(await this.issueForData(data, "refusal", message))) return { ignored: true };
    const orderId = String(data.Groupe).slice(PREFIX.length);
    await this.db.prepare(`UPDATE payment_orders SET state='failed',updated_at=? WHERE id=? AND state IN ('issued','awaiting_settlement')
      AND NOT EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=payment_orders.id AND f.state<>'declined')
      AND NOT EXISTS (SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=payment_orders.id)`)
      .bind(nowIso(), orderId).run();
    if (["", "0", "undefined", "null"].includes(String(data.TransactionId ?? ""))) {
      await this.db.batch([
        this.db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution='סירוב אומת מול הסולק' WHERE order_id=? AND kind='direct_unknown' AND status='open' AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND channel='direct' AND state='failed')")
          .bind(nowIso(),orderId,orderId),
        this.db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution='סירוב אומת מול הסולק' WHERE order_id=? AND kind='pbx_abandoned' AND status='open' AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND channel='phone' AND state='failed')")
          .bind(nowIso(),orderId,orderId),
      ]);
    }
    if (env && ["", "0", "undefined", "null"].includes(String(data.TransactionId ?? ""))) {
      const wrongNumber = /מספר כרטיס אשראי שגוי|מספר כרטיס האשראי שגוי/.test(safeMessage(message));
      await notifyPhonePaymentRefusal(env, orderId, wrongNumber).catch(() => console.warn("Payment refusal voice dispatch failed"));
    }
    return { recorded: true };
  }

  async refusal(data: Record<string, any>, mosadId: string, env?: Env) {
    if (String(data.MosadNumber ?? "") !== mosadId) throw new Error("Wrong institution");
    if (String(data.Status ?? "").toLowerCase() !== "error") throw new Error("Invalid refusal");
    const orderId = /^dibura-([0-9a-f]{32})$/.exec(String(data.Groupe ?? ""))?.[1];
    if (orderId && await this.db.prepare(`SELECT 1 FROM phone_keva_enrollments e JOIN payment_orders o ON o.id=e.order_id
      WHERE o.id=? AND o.state<>'paid'`).bind(orderId).first()) return this.recordOrderRefusal(data, env);
    if (!["", "0", "undefined", "null"].includes(String(data.KevaId ?? ""))) return new CheckoutStore(this.business).kevaRefused(data);
    return this.recordOrderRefusal(data, env);
  }

  async resolveIssue(issueId: string, note: string) {
    const clean = safeMessage(note);
    if (!clean) throw new Error("יש לציין מה נעשה לטיפול בבעיה");
    if (await this.db.prepare("SELECT 1 FROM payment_issues WHERE id=? AND kind=? AND status='open'").bind(issueId, LATE_ISSUE).first()) {
      throw new Error("נמצאה פעילות סליקה מאוחרת. אי אפשר להסיר את נעילת הבטיחות באמצעות הערת טיפול בלבד; נדרשת התאמה מאומתת מול הסולק.");
    }
    const result = await this.db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution=? WHERE id=? AND status='open'").bind(nowIso(), clean, issueId).run();
    if (result.meta.changes) await this.business.audit("payment:issue_resolved", issueId);
    return { resolved: !!result.meta.changes };
  }

  async providerRows(env: Env, action: string, lastId: number, request: typeof fetch = fetch, timeoutMs = 20000): Promise<Record<string, any>[]> {
    try {
      const response = await request("https://matara.pro/nedarimplus/Reports/Manage3.aspx", {
        method: "POST",
        body: new URLSearchParams({ Action: action, MosadId: env.NEDARIM_MOSAD_ID ?? "", ApiPassword: env.NEDARIM_API_KEY ?? "", LastId: String(lastId), MaxId: "2000" }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error("Provider report failed");
      const data = await response.json();
      if (!Array.isArray(data) || data.length > 2000) throw new Error("Unexpected provider response");
      return data;
    } catch {
      throw new Error("לא ניתן לקרוא את דוח נדרים פלוס כרגע");
    }
  }

  async reconcile(env: Env) {
    if (!env.NEDARIM_API_KEY) throw new Error("מפתח נדרים אינו מוגדר");
    const mosad = env.NEDARIM_MOSAD_ID ?? "";
    const report: Record<string, unknown> = {};
    for (const [action, idField] of [["GetHistoryJson", "TransactionId"], ["GetErrorLogsJson", "ID"]] as const) {
      await this.db.prepare("INSERT OR IGNORE INTO payment_sync(action) VALUES (?)").bind(action).run();
      const state = await this.db.prepare("SELECT * FROM payment_sync WHERE action=?").bind(action).first<Record<string, any>>();
      if (Date.now() / 1000 - Number(state!.attempted_at) < 180) {
        report[action] = { limited: true };
        continue;
      }
      let cursor = Number(state!.last_id);
      await this.db.prepare("UPDATE payment_sync SET attempted_at=? WHERE action=?").bind(Date.now() / 1000, action).run();
      try {
        const rows = await this.providerRows(env, action, cursor);
        let matched = 0;
        for (const row of rows) {
          if (!row || typeof row !== "object" || !/^\d+$/.test(String(row[idField] ?? ""))) throw new Error("מבנה דוח הספק אינו תקין");
          const event: Record<string, any> = { ...row, MosadNumber: mosad };
          let result: Record<string, unknown>;
          const releasedOrderId = /^dibura-([0-9a-f]{32})$/.exec(String(row.Groupe ?? ""))?.[1];
          if (releasedOrderId && await recordReleasedProviderEvidence(this.db, releasedOrderId, action === "GetErrorLogsJson" ? "errors" : "history")) {
            if (action === "GetHistoryJson") await reconcilePhoneKeva(env, releasedOrderId).catch(() => undefined);
            result = { review: true };
          } else if (action === "GetErrorLogsJson") {
            event.Status = "Error";
            event.Message = row.Error ?? "החיוב סורב";
            result = await this.refusal(event, mosad, env);
          } else {
            try {
              const settled = await this.settle(event, mosad);
              if (settled.paid) await purchaseAttribution(env, settled.receipt_id).catch(error => console.error("Analytics purchase attribution failed", error));
              result = settled;
            } catch (error) {
              await this.issueForData(event, "settlement_review", String(error));
              result = { review: true };
            }
          }
          if (!result.ignored) matched++;
          cursor = Math.max(cursor, Number(row[idField]));
          await this.db.prepare("UPDATE payment_sync SET last_id=? WHERE action=?").bind(cursor, action).run();
        }
        await this.db.prepare("UPDATE payment_sync SET completed_at=?,last_error='' WHERE action=?").bind(nowIso(), action).run();
        report[action] = { received: rows.length, matched, more: rows.length === 2000 };
      } catch (error) {
        const message = safeMessage(String((error as Error).message ?? error));
        await this.db.prepare("UPDATE payment_sync SET last_error=? WHERE action=?").bind(message, action).run();
        report[action] = { error: message };
      }
    }
    return report;
  }

  async orderForCall(callId: string) {
    return this.db.prepare("SELECT * FROM payment_orders WHERE call_id=?").bind(callId).first<Record<string, any>>();
  }

  async cancelSelection(callId: string) {
    await this.db.prepare("UPDATE payment_orders SET state='cancelled',updated_at=? WHERE call_id=? AND state='selected'").bind(nowIso(), callId).run();
  }

  /** A hangup after card-module issue is not a decline or approval. Preserve
   * the financial lock and let verified settlement resolve the ambiguity. */
  async recordPhoneHangup(callId: string, customerId: string) {
    const now = nowIso();
    await this.db.batch([
      this.db.prepare("UPDATE payment_orders SET state='cancelled',updated_at=? WHERE call_id=? AND customer_id=? AND channel='phone' AND state='selected'").bind(now, callId, customerId),
      this.db.prepare(`INSERT INTO console_audit(action,entity_id,created_at)
        SELECT 'payment:pbx_no_result',id,? FROM payment_orders
        WHERE call_id=? AND customer_id=? AND channel='phone' AND state='issued'
        AND NOT EXISTS (SELECT 1 FROM console_audit a WHERE a.entity_id=payment_orders.id AND a.action='payment:pbx_no_result')`).bind(now, callId, customerId),
      // Monthly issued orders already block another enrollment. An open issue
      // makes the reason visible without creating a new fixed-term lock.
      this.db.prepare(`INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at)
        SELECT 'pbx-abandoned:'||id,id,'pbx_abandoned',?,? FROM payment_orders
        WHERE call_id=? AND customer_id=? AND channel='phone' AND state='issued'
        AND json_extract(snapshot,'$.billing')='monthly'`).bind(
        "השיחה הסתיימה לאחר פתיחת מודול האשראי וללא תוצאת תשלום מאומתת במערכת. אין לחייב שוב לפני אימות מול נדרים פלוס.",
        now, callId, customerId),
    ]);
  }

  async overview(env: Env, offset = 0, limit = 50, customerId = "", state = "", search = "") {
    const customers = Object.fromEntries((await this.business.list("customers")).map((c) => [c.id, c]));
    const [ordersR, receiptsR, issuesR, syncR] = await this.db.batch<Record<string, any>>([
      this.db.prepare("SELECT * FROM payment_orders ORDER BY created_at DESC,id DESC"),
      this.db.prepare("SELECT * FROM sales_receipts"),
      this.db.prepare("SELECT * FROM payment_issues ORDER BY created_at DESC,id DESC"),
      this.db.prepare("SELECT * FROM payment_sync ORDER BY action"),
    ]);
    const orders = ordersR.results, issues = issuesR.results;
    const summaries: Record<string, any> = Object.fromEntries(
      Object.keys(customers).map((k) => [k, { has_paid: false, paid_ils: 0, verified_ils: 0, manual_ils: 0, latest_state: "none", open_issues: 0 }]),
    );
    let verifiedTotal = 0, manualTotal = 0;
    for (const receipt of receiptsR.results) {
      const verified = String(receipt.reference).startsWith("nedarim:");
      if (verified) verifiedTotal += receipt.amount_ils;
      else manualTotal += receipt.amount_ils;
      const summary = summaries[receipt.customer_id];
      if (summary) {
        summary.paid_ils += receipt.amount_ils;
        summary[verified ? "verified_ils" : "manual_ils"] += receipt.amount_ils;
        summary.has_paid = summary.paid_ils > 0;
      }
    }
    const byOrder = Object.fromEntries(orders.map((o) => [o.id, o]));
    for (const issue of issues) {
      const order = byOrder[issue.order_id] ?? {};
      const customer = customers[order.customer_id] ?? {};
      const pkg = order.snapshot ? JSON.parse(order.snapshot) : {};
      Object.assign(issue, { customer_id: order.customer_id, customer_name: customer.name, customer_phone: customer.phone, package_name: pkg.name });
      if (summaries[order.customer_id] && issue.status === "open") summaries[order.customer_id].open_issues++;
    }
    const counts: Record<string, number> = {};
    let pending = 0, stale = 0;
    for (const order of orders) {
      counts[order.state] = (counts[order.state] ?? 0) + 1;
      const pkg = JSON.parse(order.snapshot);
      delete order.snapshot;
      const customer = customers[order.customer_id] ?? {};
      Object.assign(order, { package_name: pkg.name, product: pkg.product, customer_name: customer.name ?? "לקוח לא זמין", customer_phone: customer.phone ?? "" });
      const summary = summaries[order.customer_id];
      if (summary && summary.latest_state === "none") summary.latest_state = order.state;
      const open = order.state === "issued" || order.state === "awaiting_settlement";
      order.pending_review = open && (Date.now() - Date.parse(order.updated_at)) / 1000 > 900;
      if (order.pending_review) stale++;
      if (open) pending += order.amount_agorot / 100;
      delete order.call_id;
    }
    const needle = search.toLowerCase();
    const filtered = orders.filter(
      (o) => (!customerId || o.customer_id === customerId) && (!state || o.state === state) &&
        (!search || `${o.customer_name} ${o.customer_phone} ${o.id}`.toLowerCase().includes(needle)),
    );
    const round = (v: number) => Math.round(v * 100) / 100;
    return {
      configured: paymentsConfigured(env),
      mosad_id: env.NEDARIM_MOSAD_ID ?? "",
      phone_terminal: env.NEDARIM_PHONE_TERMINAL ?? "",
      orders: filtered.slice(offset, offset + limit),
      total: filtered.length, offset, limit, counts,
      issues: issues.filter((i) => !customerId || i.customer_id === customerId).slice(0, 100),
      open_issues: issues.filter((i) => i.status === "open").length,
      customer_summaries: summaries,
      totals: { verified_ils: round(verifiedTotal), manual_ils: round(manualTotal), pending_ils: round(pending), pending_review: stale },
      sync: syncR.results,
      settlement: "signed_webhook_or_authenticated_history",
    };
  }

  async create(callId: string, customerId: string, packageId: string, allowHidden = false, env?: Env, dedicatedMonth = false, buyerFlow = false) {
    const salesOffer = isSalesOfferPackage(packageId);
    const boundOffer = salesOffer && !allowHidden && !dedicatedMonth && await boundSalesOffer(this.business, callId, customerId, env);
    if (dedicatedMonth && (!salesOffer || allowHidden || !await boundMonthPromotion(this.business, callId, customerId, env))) {
      throw new Error("Monthly promotion requires its dedicated call");
    }
    if (salesOffer && !dedicatedMonth && !boundOffer) throw new Error("Offer requires its bound call");
    if (packageId === HANUKKAH_PACKAGE &&
      (allowHidden || env?.PHONE_PROMOTIONS !== "on" || (await this.business.loadContext(callId)).hanukkah_offer !== customerId)) {
      throw new Error("Hanukkah offer requires its dedicated call");
    }
    if (customerId.startsWith("anonymous-")) throw new Error("A recognized caller is required");
    const existing = await this.orderForCall(callId);
    if (existing) {
      if (existing.customer_id !== customerId) throw new Error("Customer mismatch");
      if (existing.state === "cancelled" && existing.package_id === packageId && salesOffer &&
          (JSON.parse(existing.snapshot).promotion_month === true) === dedicatedMonth && !await startIntroEnabled(this.db)) {
        const block = await this.monthlyEnrollmentBlock(customerId);
        if (block) throw new ExistingMonthlyEnrollmentError(block);
        await this.db.prepare("UPDATE payment_orders SET state='selected',updated_at=? WHERE id=? AND state='cancelled'")
          .bind(nowIso(), existing.id).run();
        return (await this.orderForCall(callId))!;
      }
      return existing;
    }
    const introEnabled = await startIntroEnabled(this.db);
    if (salesOffer && introEnabled) throw new Error("The previous offer has ended");
    if (packageId === HANUKKAH_PACKAGE && await this.db.prepare(`SELECT 1 FROM payment_issues i
      JOIN payment_orders o ON o.id=i.order_id WHERE o.customer_id=? AND o.package_id=?
      AND i.kind LIKE 'hanukkah_installments%' AND i.status='open'`).bind(customerId, packageId).first()) {
      throw new Error("Hanukkah payment requires manual review");
    }
    const body = await this.business.record("packages", packageId);
    const customer = await this.business.record("customers", customerId);
    if (!body || !customer) throw new Error("Unknown customer or package");
    const pkg = PackageSchema.parse(body);
    if (!(allowHidden ? canPurchaseAutomatically(pkg) : canPurchaseByPhone(pkg))) throw new Error("ההצטרפות למסלול זה דרך נציג");
    if (!pkg.active || (!allowHidden && !pkg.phone_enabled)) throw new Error("Inactive package");
    let amount = agorot(phoneFirstPrice(packageId, pkg));
    const orderId = randomHex(16);
    const now = nowIso();
    const monthly = !allowHidden && pkg.billing === "monthly";
    const phone = monthly ? visiblePhone(customer.phone) : "";
    if (monthly && !phone) throw new Error("A recognized phone is required");
    if (monthly && introEnabled) await cancelExpiredStartSelections(this.db);
    const block = monthly && await this.monthlyEnrollmentBlock(customerId);
    if (block) throw new ExistingMonthlyEnrollmentError(block);
    let intro = false;
    const startMonthly = introEnabled && monthly;
    if (startMonthly) {
      if (packageId === START_PACKAGE && (pkg.price_ils !== START_RENEWAL_PRICE || pkg.minutes !== START_MINUTES)) throw new Error("Start catalog not ready");
      const quote = await claimStartQuote(this.db, customerId, orderId,packageId);
      if (!quote) throw new ExistingMonthlyEnrollmentError("pending");
      intro = quote.intro;
      if (intro) amount = START_INTRO_PRICE * 100;
    }
    try {
      await this.db.batch([
        ...(packageId === HANUKKAH_PACKAGE ? [this.db.prepare(`UPDATE payment_orders SET state='failed',updated_at=?
          WHERE customer_id=? AND package_id=? AND state='issued' AND updated_at<=?
          AND NOT EXISTS (SELECT 1 FROM payment_issues WHERE order_id=payment_orders.id AND status='open')`)
          .bind(now, customerId, packageId, new Date(Date.parse(now) - PHONE_ORDER_TTL_MS).toISOString().replace("Z", "+00:00"))] : []),
        this.db
        .prepare("INSERT INTO payment_orders (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'selected',?,?)")
        .bind(orderId, callId, customerId, packageId, JSON.stringify({ ...pkg,
          ...(intro ? { start_intro: true } : {}),
          ...(buyerFlow ? { buyer_flow: true } : {}),
          ...(boundOffer && boundOffer.test ? { test_payment: true } : {}),
          ...(dedicatedMonth ? { promotion_month: true } : {}),
        }), amount, (await this.business.economics()).vat_rate, now, now),
        ...(monthly ? [this.db.prepare("INSERT INTO phone_keva_enrollments(order_id,phone) VALUES (?,?)").bind(orderId, phone)] : []),
      ]);
    } catch (error) {
      if (startMonthly) await releaseUnexposedStartQuote(this.db, orderId);
      const racedBlock = monthly && await this.monthlyEnrollmentBlock(customerId);
      if (racedBlock) throw new ExistingMonthlyEnrollmentError(racedBlock);
      throw error;
    }
    return (await this.db.prepare("SELECT * FROM payment_orders WHERE id=?").bind(orderId).first<Record<string, any>>())!;
  }

  private async monthlyEnrollmentBlock(customerId: string): Promise<MonthlyEnrollmentBlock | undefined> {
    const row = await this.db.prepare(`SELECT block FROM (
      SELECT CASE state WHEN 'active' THEN 'active' WHEN 'pending' THEN 'pending' ELSE 'existing' END block
        FROM standing_orders WHERE customer_id=? AND state IN ('pending','active','past_due')
      UNION ALL SELECT CASE status WHEN 'active' THEN 'active' ELSE 'existing' END block
        FROM subscriptions WHERE customer_id=? AND status IN ('active','paused','past_due')
      UNION ALL SELECT 'pending' block FROM payment_orders WHERE customer_id=? AND channel='phone' AND json_extract(snapshot,'$.billing')='monthly'
      AND (state IN ('selected','issued','awaiting_settlement') OR (state='failed' AND (
        EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=payment_orders.id AND f.state<>'declined')
        OR EXISTS (SELECT 1 FROM payment_issues i WHERE i.order_id=payment_orders.id AND i.kind='phone_keva_delete_failed' AND i.status='open')
        OR (EXISTS (SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=payment_orders.id)
          AND NOT EXISTS (SELECT 1 FROM phone_keva_first_charges f WHERE f.order_id=payment_orders.id AND f.state='declined')))))
      UNION ALL SELECT 'pending' block FROM start_intro_quotes q WHERE q.customer_id=? AND q.state='reserved'
      UNION ALL SELECT 'pending' block FROM payment_orders p WHERE p.customer_id=? AND ${releasedLateHoldSql("p.customer_id")}
      ) ORDER BY CASE block WHEN 'active' THEN 0 WHEN 'existing' THEN 1 ELSE 2 END LIMIT 1`)
      .bind(customerId, customerId, customerId, customerId, customerId).first<{ block: MonthlyEnrollmentBlock }>();
    return row?.block;
  }

  async issue(callId: string): Promise<boolean> {
    const cutoff = new Date(Date.now() - PHONE_ORDER_TTL_MS).toISOString().replace("Z", "+00:00");
    const result = await this.db
      .prepare(`UPDATE payment_orders AS p SET state='issued',updated_at=? WHERE call_id=? AND state='selected' AND created_at>?
        AND NOT ${releasedLateHoldSql("p.customer_id")}`)
      .bind(nowIso(), callId, cutoff)
      .run();
    return result.meta.changes === 1;
  }

  async recordPbxResult(callId: string, status: string, confirmation: string) {
    await this.db
      .prepare(`UPDATE payment_orders SET state=?,confirmation=?,updated_at=? WHERE call_id=? AND state='issued'
        AND NOT (?<>'OK' AND channel='phone' AND json_extract(snapshot,'$.billing')='monthly'
          AND (EXISTS(SELECT 1 FROM console_audit a WHERE a.entity_id=payment_orders.id AND a.action='payment:pbx_no_result')
            OR EXISTS(SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=payment_orders.id)))`)
      .bind(status === "OK" ? "awaiting_settlement" : "failed", String(confirmation).slice(0, 100), nowIso(), callId, status)
      .run();
    const order = await this.db.prepare("SELECT id FROM payment_orders WHERE call_id=?").bind(callId).first<{ id: string }>();
    if (order && status !== "OK") {
      await this.issueForData({ Groupe: PREFIX + order.id }, "pbx_failure", "הפעולה בקו הסתיימה ללא אישור: ביטול, סירוב או תקלה.");
      // A created mandate followed by a PBX error is not proof of refusal.
      // Never let a later replay of that ended/error callback start a charge.
      await this.db.prepare(`INSERT INTO console_audit(action,entity_id,created_at)
        SELECT 'payment:pbx_no_result',o.id,? FROM payment_orders o WHERE o.id=? AND o.state='issued'
        AND EXISTS (SELECT 1 FROM console_records g WHERE g.kind='phone-keva-renewal-guard' AND g.id=o.id)
        AND NOT EXISTS (SELECT 1 FROM console_audit a WHERE a.entity_id=o.id AND a.action='payment:pbx_no_result')`)
        .bind(nowIso(), order.id).run();
    }
  }

  async settle(data: Record<string, any>, mosadId: string): Promise<Record<string, unknown>> {
    if (String(data.MosadNumber ?? "") !== mosadId) throw new Error("Wrong institution");
    if (![undefined, null, "", "OK"].includes(data.Status)) return { ignored: true };
    if (String(data.Amount ?? "").trim().startsWith("-")) {
      const result = await new CheckoutStore(this.business).kevaReturn(data);
      if (result.ignored && await this.issueForData(data, "settlement_review", "")) return { review: true };
      return result;
    }
    const category = String(data.Groupe ?? "");
    if (!["", "0"].includes(String(data.KevaId ?? ""))) return new CheckoutStore(this.business).kevaCharge(data, mosadId);
    if (!category.startsWith(PREFIX)) return { ignored: true };
    const orderId = category.slice(PREFIX.length);
    if (!/^[0-9a-f]{32}$/.test(orderId)) return { ignored: true };
    const transactionId = String(data.TransactionId ?? "");
    const confirmation = String(data.Confirmation ?? "");
    if (!/^[0-9]{1,30}$/.test(transactionId) || !confirmation || confirmation.length > 100 || String(data.Currency ?? "") !== "1" || !["", "0"].includes(String(data.KevaId ?? ""))) {
      throw new Error("Invalid settlement");
    }
    const amount = agorot(data.Amount);
    const order = await this.db.prepare("SELECT * FROM payment_orders WHERE id=?").bind(orderId).first<Record<string, any>>();
    if (!order) return { ignored: true };
    if (order.channel === "phone" && JSON.parse(order.snapshot).billing === "monthly") return { ignored: true };
    if (amount !== order.amount_agorot) throw new Error("Payment amount mismatch");
    if (order.state === "paid") {
      if (order.transaction_id !== transactionId) throw new Error("Additional transaction requires review");
      return { paid: true, receipt_id: order.receipt_id, duplicate: true };
    }
    if (!["issued", "awaiting_settlement", "failed"].includes(order.state)) throw new Error("Order was not confirmed");
    if (order.confirmation && confirmation !== order.confirmation) throw new Error("Confirmation mismatch");
    const pkg = PackageSchema.parse(JSON.parse(order.snapshot));
    if (order.package_id === HANUKKAH_PACKAGE) {
      const installments = String(data.Tashloumim ?? "").trim();
      if (installments !== String(HANUKKAH_PAYMENT_COUNT)) {
        await this.issueForData(data, /^\d+$/.test(installments) ? "hanukkah_installments" : "hanukkah_installments_unverified",
          "העסקה התקבלה אך לא אומתו שישה תשלומים. אין לבצע חיוב נוסף; נדרשת בדיקה בנדרים פלוס.");
        return { review: true };
      }
      if (await this.db.prepare("SELECT 1 FROM payment_issues WHERE order_id=? AND kind='hanukkah_installments' AND status='open'").bind(order.id).first()) return { review: true };
    }
    const now = nowIso();
    const receiptId = randomHex(10);
    const settlement = [
      this.db.prepare("UPDATE payment_orders SET state='paid',transaction_id=?,confirmation=?,receipt_id=?,updated_at=? WHERE id=? AND state!='paid'").bind(transactionId, confirmation, receiptId, now, orderId),
      this.db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution='התשלום אושר מול הסולק' WHERE order_id=? AND status='open' AND kind IN ('refusal','pbx_failure','hanukkah_installments_unverified','direct_unknown','direct_declined')").bind(now, orderId),
      this.db.prepare("INSERT INTO console_audit(action,entity_id,created_at) VALUES (?,?,?)").bind("payment:nedarim_verified", orderId, now),
    ];
    if ((order.channel === "web" && pkg.billing === "monthly") || pkg.duration_months) {
      await new SubscriptionStore(this.db).create(order.customer_id, order.package_id, now,
        pkg.duration_months === 12 && JSON.parse(order.snapshot).guarantee_domain ? [{ domain: "everyday", levels: ["beginner"] }, { domain: "everyday", levels: ["intermediate", "fluent"] }, { domain: JSON.parse(order.snapshot).guarantee_domain }] : undefined,
        { id: order.id, priceAgorot: agorot(pkg.price_ils), monthlyMinutes: pkg.minutes, termMonths: pkg.duration_months ?? null, monthlyPolicyAt:order.created_at, receiptId, chargeAgorot: amount, vatRate: order.vat_rate,
          guarantee: order.package_id !== HANUKKAH_PACKAGE,
          statements: [
            ...settlement,
            this.db.prepare("UPDATE payment_orders SET entitlement_id=? WHERE id=?").bind(order.id, order.id),
            this.db.prepare("UPDATE standing_orders SET entitlement_id=?,last_charge_at=? WHERE id=?").bind(order.id, providerTime(data.TransactionTime) || now, order.subscription_id),
          ] });
    } else {
      const expires = new Date(Date.now() + pkg.validity_days * 86400_000).toISOString().replace("Z", "+00:00");
      await this.db.batch([
        this.db.prepare("INSERT INTO sales_receipts(id,customer_id,package_id,product,reference,amount_ils,vat_rate,minutes,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(receiptId, order.customer_id, order.package_id, pkg.product, `nedarim:${mosadId}:${transactionId}`, amount / 100, order.vat_rate, pkg.minutes, expires, now),
        ...settlement,
      ]);
    }
    const paid = await this.db.prepare("SELECT transaction_id,receipt_id FROM payment_orders WHERE id=?").bind(order.id).first<{ transaction_id: string; receipt_id: string }>();
    if (paid?.transaction_id !== transactionId) throw new Error("Additional transaction requires review");
    return { paid: true, receipt_id: paid.receipt_id, customer_id: order.customer_id, package_id: order.package_id, amount_ils: amount / 100 };
  }
}

const selectionMenu = (name: string, text: string, keys = "0,9") => ({
  type: "simpleMenu", name, enabledKeys: keys, times: 2, timeout: 10, errorReturn: "ERROR", post: true, files: [{ text }],
});

function spokenPurchaseChoice(pkg: Record<string, any>, key: number, intro: boolean): string {
  const name = customerPackageName(pkg.name);
  const minutes = pkg.monthly_minutes || pkg.minutes;
  const validity = pkg.billing === "monthly" || pkg.duration_months ? "בכל חודש" : `למשך ${pkg.validity_days} ימים`;
  const allowance = `${minutes} דקות ${validity}`;
  if (pkg.billing === "monthly") {
    const eligible = intro && pkg.id === START_PACKAGE && pkg.price_ils === START_RENEWAL_PRICE &&
      pkg.first_month_price_ils === START_INTRO_PRICE && pkg.minutes === START_MINUTES && minutes === START_MINUTES;
    const price = eligible
      ? `למצטרפים חדשים ב־${START_INTRO_CAP} המקומות הראשונים, בכפוף לזכאות ולזמינות בעת ההצטרפות, ${START_INTRO_PRICE} שקלים לחודש הראשון ולאחר מכן ${pkg.price_ils} שקלים לחודש`
      : `${pkg.price_ils} שקלים לחודש`;
    return `למנוי ${name}, ${allowance}, ${price}, כולל מע״מ. המנוי מתחדש בהוראת קבע. לבחירה הקישו ${key}.`;
  }
  const term = pkg.duration_months ? `למשך ${pkg.duration_months} חודשים, ` : "";
  const installments = pkg.duration_months && pkg.max_payments > 1 ? `עד ${pkg.max_payments} תשלומים` : "בתשלום אחד";
  return `למסלול ${name}, ${term}${allowance}. ${pkg.price_ils} שקלים בסך הכול, כולל מע״מ, ${installments}. לבחירה הקישו ${key}.`;
}

export function buyerQuoteText(pkg: ReturnType<typeof PackageSchema.parse>, amount: number): string {
  const minutes=pkg.monthly_minutes||pkg.minutes,name=customerPackageName(pkg.name);
  const concise=pkg.billing==="monthly"
    ? "מנוי "+name+", "+minutes+" דקות בחודש. "+(amount!==pkg.price_ils?"החודש הראשון "+amount+" שקלים, לאחר מכן ":"")+pkg.price_ils+" שקלים לחודש בחיוב אוטומטי. המחיר כולל מע״מ. ניתן לבטל בכל עת."
    : "מסלול "+name+", "+(pkg.duration_months?pkg.duration_months+" חודשים, "+minutes+" דקות בחודש. ":minutes+" דקות למשך "+pkg.validity_days+" ימים. ")+amount+" שקלים בסך הכול, כולל מע״מ, "+(pkg.max_payments>1?"עד "+pkg.max_payments+" תשלומים.":"בתשלום אחד.")+" רכישה ללא חידוש אוטומטי.";
  return concise+" לאישור התנאים ולהמשך לתשלום הקישו אחת. לחזרה הקישו אפס.";
}

async function boundMonthPromotion(b: BusinessStore, callId: string, customerId: string, env?: Env) {
  return env?.PHONE_PROMOTIONS === "on" && (await b.loadContext(callId)).month_offer === customerId;
}

export async function paymentResponse(store: PaymentStore, env: Env, base: string, params: Record<string, string>, customerId: string, packageIds: string[], promotion?: "month" | "hanukkah", buyerQuote = false): Promise<Record<string, unknown>> {
  const callId = params.PBXcallId;
  const unavailable = (message: string) => {
    const navigation = "לחזרה הקישו 0. לשירות הקישו 9.";
    return withFailureRecording(selectionMenu("isaacPayExit", message + " " + navigation), env.PUBLIC_BASE_URL, navigation);
  };
  const single = !buyerQuote && env.SALES_MENU_MODE === "single";
  const singleParams = single ? ["isaacSinglePackage", "isaacSalesService"] : [];
  if (params.PBXcallStatus === "HANGUP") {
    await store.recordPhoneHangup(callId, customerId);
    return { type: "hangup" };
  }
  if (["0", "9", "ERROR"].includes(params.isaacPayExit)) {
    return { type: "goTo", goTo: extensionPath(base, params.isaacPayExit === "9" ? "/4" : ""), removeParams: ["isaacPackage", "isaacPayConfirm", "isaacPayExit", "isaacSales", ...singleParams] };
  }
  if (!paymentsConfigured(env)) return {
    type: "goTo", goTo: extensionPath(base, "/4"),
    removeParams: ["isaacServiceMode","isaacMessage","FILEID_isaacMessage","isaacThanks","isaacPayExit"],
  };
  let order = await store.orderForCall(callId);
  if (order && order.customer_id !== customerId) throw new HttpError(403, "Customer mismatch");
  if (order) {
    const orderPromotion = order.package_id === HANUKKAH_PACKAGE ? "hanukkah" :
      JSON.parse(order.snapshot).promotion_month === true ? "month" : undefined;
    if (orderPromotion !== promotion || promotion && !packageIds.includes(order.package_id)) return unavailable("החבילה אינה זמינה לרכישה.");
  }
  if (order && params.isaacPayStatus) {
    const firstCharge = params.isaacPayStatus === "OK" && JSON.parse(order.snapshot).billing === "monthly"
      ? await claimPhoneKevaFirstCharge(env, order.id, params.CONFIRM_isaacPayStatus ?? "") : false;
    await store.recordPbxResult(callId, params.isaacPayStatus, params.CONFIRM_isaacPayStatus ?? "");
    order = await store.orderForCall(callId);
    if (order?.state === "awaiting_settlement" && JSON.parse(order.snapshot).billing === "monthly") {
      const outcome = firstCharge
        ? await completePhoneKevaFirstCharge(env, order.id).catch(() => undefined)
        : await reconcilePhoneKeva(env, order.id).catch(() => undefined);
      order = await store.orderForCall(callId);
      if (outcome === "declined") return selectionMenu("isaacPayExit", "הכרטיס לא אושר והמנוי לא נפתח. לחזרה הקישו 0. לשירות הקישו 9.");
      if (order?.state === "awaiting_settlement" && outcome === "not_charged") return selectionMenu("isaacPayExit", "לא הצלחנו לאמת את מועד החידוש, ולכן לא שלחנו את החיוב הראשון. אל תנסו לשלם שוב לפני בדיקה. לחזרה הקישו 0. לשירות הקישו 9.");
      if (order?.state === "awaiting_settlement" && outcome === "charged") return selectionMenu("isaacPayExit", "התשלום אושר, אך פתיחת המנוי עדיין בטיפול. אין צורך לשלם שוב. לחזרה הקישו 0. לשירות הקישו 9.");
    }
    if (order?.package_id === HANUKKAH_PACKAGE && order.state === "awaiting_settlement" && params.isaacPayStatus === "OK") {
      for (let attempt = 0; attempt < 3 && order?.state === "awaiting_settlement"; attempt++) {
        if (await env.DB.prepare("SELECT 1 FROM payment_issues WHERE order_id=? AND kind LIKE 'hanukkah_installments%' AND status='open'").bind(order.id).first()) break;
        await new Promise(resolve => setTimeout(resolve, 600));
        order = await store.orderForCall(callId);
      }
    }
  }
  if (customerId.startsWith("anonymous-")) return selectionMenu("isaacPayExit", "לרכישת חבילה יש להתקשר ממספר גלוי. לשירות הקישו 9. לחזרה הקישו 0.");
  if (order) {
    const state = order.state;
    if (state === RELEASED_STATE) {
      const hold = await env.DB.prepare(`SELECT 1 FROM payment_orders p WHERE p.id=? AND ${releasedLateHoldSql("p.customer_id")}`).bind(order.id).first();
      return selectionMenu("isaacPayExit", (hold ? "בקשת הרכישה הישנה נמצאת בבדיקה. אין לבצע תשלום נוסף לפני בירור." :
        "בקשת הרכישה הישנה נסגרה ללא תשלום מאומת. אפשר להתחיל רכישה חדשה בשיחה אחרת.") + " לחזרה הקישו 0. לשירות הקישו 9.");
    }
    if (state === "paid") {
      if (promotion) {
        const success = selectionMenu("isaacPayExit", PROMOTION_SUCCESS);
        success.files.push({ text: "לחזרה הקישו 0. לשירות הקישו 9." });
        return success;
      }
      return selectionMenu("isaacPayExit", "התשלום אושר והחבילה נפתחה. לחזרה הקישו 0. לשירות הקישו 9.");
    }
    if (state !== "selected") {
      if (order.package_id === HANUKKAH_PACKAGE &&
        await env.DB.prepare("SELECT 1 FROM payment_issues WHERE order_id=? AND kind LIKE 'hanukkah_installments%' AND status='open'").bind(order.id).first()) {
        return selectionMenu("isaacPayExit", "העסקה התקבלה לבדיקה. אל תשלמו שוב. לשירות הקישו 9. לחזרה הקישו 0.");
      }
      const message = state === "failed" || state === "cancelled"
        ? "התשלום לא אושר או שהרכישה בוטלה."
        : JSON.parse(order.snapshot).billing === "monthly"
          ? "בקשת ההצטרפות נקלטה. המנוי ייפתח בקרוב לאחר קבלת האישור. אין לבצע תשלום נוסף."
          : "ממתינים לאישור חברת הסליקה. החבילה תיפתח אוטומטית לאחר קבלת האישור. אין לבצע תשלום נוסף.";
      return selectionMenu("isaacPayExit", message + " לחזרה הקישו 0. לשירות הקישו 9.");
    }
    if (["0", "ERROR"].includes(params.isaacPayConfirm)) {
      await store.cancelSelection(callId);
      if (promotion === "month") {
        return { ...selectionMenu("isaacOffer", MONTH_AD, "1"), removeParams: ["isaacPayConfirm", "isaacOffer"] };
      }
      if (isSalesOfferPackage(order.package_id) && await boundSalesOffer(store.business, callId, customerId, env)) {
        const context = await store.business.loadContext(callId);
        const offer = await store.business.record("sales-offers", context.offer_call);
        await store.business.save("sales-offers", { ...offer, status: "offered" }, context.offer_call);
        return { ...await recordedOfferMenu(env), removeParams: ["isaacPayConfirm", "isaacOffer"] };
      }
      return { type: "goTo", goTo: extensionPath(base), removeParams: ["isaacPackage", "isaacPayConfirm", "isaacSales", ...singleParams] };
    }
    const pkg = PackageSchema.parse(JSON.parse(order.snapshot));
    if (params.isaacPayConfirm === "1") {
      const current = PackageSchema.safeParse(await store.business.record("packages", order.package_id));
      if (!current.success || !current.data.active || !current.data.phone_enabled || !canPurchaseByPhone(current.data) ||
        (isStartIntroOrder(order) ? current.data.price_ils !== START_RENEWAL_PRICE || current.data.minutes !== START_MINUTES || !await env.DB.prepare("SELECT 1 FROM start_intro_quotes WHERE order_id=? AND customer_id=? AND intro=1 AND state='reserved'").bind(order.id,customerId).first() : agorot(phoneFirstPrice(order.package_id, current.data)) !== order.amount_agorot) ||
        (promotion === "month" && (order.amount_agorot !== 2000 || pkg.billing !== "monthly" || pkg.price_ils !== 59)) ||
        (order.package_id === HANUKKAH_PACKAGE && (promotion !== "hanukkah" || env.PHONE_PROMOTIONS !== "on" ||
          order.amount_agorot !== HANUKKAH_TOTAL * 100 || pkg.billing !== "one_time" ||
          pkg.duration_months !== HANUKKAH_TERM_MONTHS || pkg.max_payments !== HANUKKAH_PAYMENT_COUNT)) ||
        (isSalesOfferPackage(order.package_id) && (!(promotion === "month"
          ? await boundMonthPromotion(store.business, callId, customerId, env)
          : await boundSalesOffer(store.business, callId, customerId, env)) ||
          current.data.price_ils !== pkg.price_ils))) {
        await store.cancelSelection(callId);
        return unavailable("החבילה השתנתה או אינה זמינה לרכישה.");
      }
      const caller = visiblePhone(params.PBXphone ?? "");
      if (caller) await store.business.saveContext("payments:" + callId, { card_entry_caller: caller });
      if (!(await store.issue(callId))) {
        if (await env.DB.prepare(`SELECT 1 FROM payment_orders p WHERE p.id=? AND ${releasedLateHoldSql("p.customer_id")}`).bind(order.id).first()) {
          return selectionMenu("isaacPayExit", "בקשת רכישה קודמת נמצאת בבדיקה. אין לבצע תשלום נוסף לפני בירור. לחזרה הקישו 0. לשירות הקישו 9.");
        }
        return selectionMenu("isaacPayExit", "הבקשה כבר בטיפול או פג תוקפה. לחזרה הקישו 0. לשירות הקישו 9.");
      }
      return {
        type: "creditCard", name: "isaacPayStatus", post: true, sum: order.amount_agorot / 100, sumChangeable: "no", payments: pkg.duration_months ? pkg.max_payments : 1,
        paymentsMode: pkg.billing === "monthly" ? "kevaMonthly" : "regular",
        ...(pkg.billing === "monthly" ? { kevaDay: Math.min(28, Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric" }).format(new Date()))) } : {}),
        cvv: "yes", tz: "yes", terminal: env.NEDARIM_PHONE_TERMINAL ?? "", category: PREFIX + order.id,
        noFailExit: "no", noSuccess: "yes", noConfirmation: "yes",
        ...(promotion === "hanukkah" ? { files: [{ text: HANUKKAH_INSTALLMENTS }] } : {}),
      };
    }
    if (promotion) return selectionMenu("isaacPayConfirm", promotion === "month" ? MONTH_DETAILS : HANUKKAH_DETAILS, "0,1");
    if (isSalesOfferPackage(order.package_id)) return selectionMenu("isaacPayConfirm", salesOfferTerms(order.amount_agorot / 100, pkg.price_ils), "0,1");
    if(buyerQuote) return selectionMenu("isaacPayConfirm",buyerQuoteText(pkg,order.amount_agorot/100),"0,1");
    if (order.package_id === START_PACKAGE && await startIntroEnabled(env.DB)) return selectionMenu("isaacPayConfirm", `מנוי סטארט, ${pkg.minutes} דקות בחודש. החודש הראשון ${order.amount_agorot / 100} שקלים, לאחר מכן ${pkg.price_ils} שקלים לחודש בחיוב אוטומטי. המחירים כוללים מע״מ. אפשר לבטל לפני החידוש. לאישור ולהמשך לתשלום הקישו 1. לביטול הקישו 0.`, "0,1");
    const stepText = single ? SINGLE_TERMS_STEP_TEXT : TERMS_STEP_TEXT;
    const terms = selectionMenu("isaacPayConfirm", stepText, "0,1,2");
    if (params.isaacPayConfirm === "2") terms.files = [{ text: single ? SINGLE_TERMS_TEXT : TERMS_TEXT + `במסלול שנבחר עד ${pkg.monthly_minutes ?? pkg.minutes} דקות בחודש.` }, { text: stepText }];
    return terms;
  }
  let choice = params.isaacPackage ?? "";
  if (single && !choice && params.isaacSinglePackage !== "9") {
    const singleChoice = params.isaacSinglePackage ?? "";
    if (singleChoice === "8") {
      const serviceChoice = params.isaacSalesService ?? "";
      const cancelSubscriptionRequested = serviceChoice === "3";
      if (cancelSubscriptionRequested) {
        return subscriptionCancellationResponse(store.business, env, base, params, customerId);
      }
      if (["1", "2"].includes(serviceChoice)) {
        return { type: "goTo", goTo: extensionPath(base, "/4"), removeParams: ["isaacPackage", "isaacSales", ...singleParams] };
      }
      if (["0", "ERROR"].includes(serviceChoice)) {
        const back = { ...params };
        for (const name of singleParams) delete back[name];
        const menu=await paymentResponse(store,env,base,back,customerId,packageIds);
        return carryPublicSalesMenu(menu,{...menu,removeParams:singleParams});
      }
      return {
        ...selectionMenu("isaacSalesService", SALES_SERVICE_TEXT, "0,1,2,3"),
        files: env.SALES_SERVICE_AUDIO_URL && env.SALES_SERVICE_AUDIO_VERSION
          ? [{ fileLink: env.SALES_SERVICE_AUDIO_URL, fileName: "sales-service-" + env.SALES_SERVICE_AUDIO_VERSION }]
          : [{ text: SALES_SERVICE_TEXT }],
      };
    }
    if (["0", "ERROR"].includes(singleChoice)) choice = singleChoice;
    else {
      const start = await store.business.record("packages", "school-step");
      const available = packageIds.includes("school-step") && start?.active && (start.phone_enabled ?? true) &&
        canPurchaseByPhone(start) && start.billing === "monthly" && start.price_ils === 59 && start.sessions_per_week === 3;
      if (singleChoice === "1") {
        if (!available) return unavailable("החבילה אינה זמינה לרכישה.");
        choice = String(packageIds.indexOf("school-step") + 1);
      } else if (available) {
        if (await startIntroEnabled(env.DB) || start.minutes !== 60 || start.monthly_minutes !== 60) {
          const intro = await startIntroAvailability(env.DB, customerId);
          const menu=selectionMenu("isaacSinglePackage", spokenPurchaseChoice({...start, id:START_PACKAGE}, 1, intro.available) +
            " לכל החבילות הקישו 9. להנהלת חשבונות ושירות לקוחות הקישו 8. לחזרה הקישו 0.", "0,1,8,9");
          return publicPackageForSalesAudio({...start,id:START_PACKAGE})?markPublicSalesMenu(menu):menu;
        }
        return markPublicSalesMenu({
          ...selectionMenu("isaacSinglePackage", SALES_SINGLE_TEXT, "0,1,8,9"),
          files: env.SALES_SINGLE_AUDIO_URL && env.SALES_SINGLE_AUDIO_VERSION
            ? [{ fileLink: env.SALES_SINGLE_AUDIO_URL, fileName: "sales-single-" + env.SALES_SINGLE_AUDIO_VERSION }]
            : [{ text: SALES_SINGLE_TEXT }],
        });
      }
    }
  }
  if (["0", "9", "ERROR"].includes(choice)) {
    return { type: "goTo", goTo: extensionPath(base, choice === "9" ? "/4" : ""), removeParams: ["isaacPackage", "isaacSales", ...singleParams] };
  }
  if (/^\d+$/.test(choice) && Number(choice) >= 1 && Number(choice) <= packageIds.length) {
    try {
      await store.create(callId, customerId, packageIds[Number(choice) - 1],false,undefined,false,buyerQuote);
    } catch (error) {
      return error instanceof ExistingMonthlyEnrollmentError
        ? selectionMenu("isaacPayExit", monthlyEnrollmentMessage(error) + " לחזרה הקישו 0. לשירות הקישו 9.")
        : unavailable("החבילה אינה זמינה לרכישה.");
    }
    return paymentResponse(store, env, base, params, customerId, packageIds,promotion,buyerQuote);
  }
  const all = (await store.business.list("packages")).filter(p => !isPhonePromotionPackage(p.id));
  const packages = Object.fromEntries(all.map((p) => [p.id, p]));
  const quotedPrices = [59, 119, 199, 690, 1490];
  const quotedPayments = [1, 1, 1, 6, 12];
  const pricingActive = await startIntroEnabled(env.DB);
  const legacyMinutes = [60, 200, 300, 150, 150];
  if (!pricingActive && SCHOOL_SALES_PACKAGE_IDS.every((id, i) => packages[id]?.minutes === legacyMinutes[i] && packageIds[i] === id && packages[id]?.active && packages[id]?.phone_enabled && canPurchaseByPhone(packages[id]) &&
    packages[id].price_ils === quotedPrices[i] && (packages[id].max_payments ?? 1) === quotedPayments[i])) {
    return markPublicSalesMenu({
      ...selectionMenu("isaacPackage", SALES_MENU_TEXT, "0,1,2,3,4,5,9"),
      files: env.SALES_MENU_AUDIO_URL && env.SALES_MENU_AUDIO_VERSION
        ? [{ fileLink: env.SALES_MENU_AUDIO_URL, fileName: "sales-menu-" + env.SALES_MENU_AUDIO_VERSION }]
        : [{ text: SALES_MENU_TEXT }],
    });
  }
  const term = (p: Record<string, any>) => p.duration_months === 6 ? "לחצי שנה" : p.duration_months === 12 ? "לשנה" : p.duration_months ? `ל-${p.duration_months} חודשים` : `ל-${p.validity_days} ימים`;
  const introQuote = pricingActive ? await startIntroAvailability(env.DB, customerId) : null;
  const lines: string[] = [];
  packageIds.forEach((id, index) => {
    const p = packages[id];
    if (p && p.active && canPurchaseByPhone(p) && p.price_ils > 0 && (p.phone_enabled ?? true)) {
      if (pricingActive) lines.push(spokenPurchaseChoice({...p,id}, index + 1, !!introQuote?.available));
      else lines.push(p.billing === "monthly"
        ? `למנוי ${customerPackageName(p.name)}: ${p.price_ils} שקלים לחודש בהוראת קבע באשראי, הקישו ${index + 1}.`
        : `לרכישה מיידית של ${customerPackageName(p.name)}: תוקף ${term(p)}, ב-${p.price_ils} שקלים ${p.duration_months && p.max_payments > 1 ? `עד ${p.max_payments} תשלומים באשראי` : "בתשלום אחד באשראי"}, הקישו ${index + 1}.`);
    }
  });
  const plans = all.filter((p) => p.active && p.product === "school" && p.price_ils > 0 &&
    (!canPurchaseByPhone(p) || p.phone_enabled === false)).sort((a, b) => a.price_ils - b.price_ils);
  const describe = (p: Record<string, any>) => p.billing === "monthly"
    ? `${customerPackageName(p.name)}, ב-${p.price_ils} שקלים לחודש${p.recommended ? ", המנוי המומלץ" : ""}.`
    : `${customerPackageName(p.name)}, ${term(p)}, ב-${p.price_ils} שקלים${p.recommended ? ", המסלול המומלץ" : ""}.`;
  const monthly = plans.filter((p) => p.billing === "monthly").map(describe);
  const courses = plans.filter((p) => p.billing !== "monthly").map(describe);
  const intro = [
    "מחלקת המנויים של ספיקול.",
    monthly.length ? "המנויים החודשיים: " + monthly.join(" ") : "",
    courses.length ? "מסלולי הלימוד המלאים: " + courses.join(" ") : "",
    plans.length ? "ההצטרפות למנוי או למסלול נעשית באתר ספיקול או באמצעות נציג. להשארת פרטים ונציג יחזור אליכם, הקישו 9." : "לשירות הקישו 9.",
  ].filter(Boolean).join(" ");
  if (!lines.length) return selectionMenu("isaacPayExit", intro + " לחזרה לתפריט הראשי הקישו 0.");
  const menu=selectionMenu("isaacPackage", [intro, ...lines, "לחזרה לתפריט הראשי הקישו 0."].join(" "), ["0", "9", ...packageIds.map((_, i) => String(i + 1))].join(","));
  // Only known public plan IDs and canonical names may enter the protected
  // general-purpose Google cache; private/custom rows retain ordinary text.
  const rendered=all.filter(p=>p.active&&p.price_ils>0&&(packageIds.includes(p.id)||plans.includes(p)));
  return rendered.every(publicPackageForSalesAudio)?markPublicSalesMenu(menu):menu;
}

export async function handleWebhook(request: Request, env: Env): Promise<Record<string, unknown>> {
  const secret = env.NEDARIM_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, "Payments unavailable");
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > 65536) throw new HttpError(413, "Webhook too large");
  if (!(await verifySignature(raw, request.headers, secret))) throw new HttpError(401, "Invalid signature");
  const mosadId = env.NEDARIM_MOSAD_ID ?? "";
  const store = new PaymentStore(new BusinessStore(env.DB));
  let data: Record<string, any>;
  try {
    data = JSON.parse(new TextDecoder().decode(raw));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid settlement");
  } catch { throw new HttpError(400, "Settlement requires review"); }
  try {
    const keva = !["", "0", "undefined", "null"].includes(String(data.KevaId ?? ""));
    const checkout = new CheckoutStore(store.business);
    if (String(data.MosadNumber ?? "") !== mosadId) throw new Error("Wrong institution");
    const phoneEnrollment = /^dibura-([0-9a-f]{32})$/.exec(String(data.Groupe ?? ""));
    const pendingPhone = phoneEnrollment && await env.DB.prepare(`SELECT o.state FROM phone_keva_enrollments e JOIN payment_orders o ON o.id=e.order_id WHERE o.id=?`)
      .bind(phoneEnrollment[1]).first<{ state: string }>();
    if (phoneEnrollment && pendingPhone && pendingPhone.state !== "paid") {
      if (!paymentsConfigured(env)) return { ignored: true };
      if (await recordReleasedProviderEvidence(env.DB, phoneEnrollment[1], "webhook")) {
        if (String(data.Status ?? "").toLowerCase() !== "error") await reconcilePhoneKeva(env, phoneEnrollment[1], keva ? String(data.KevaId) : undefined);
      } else if (String(data.Status ?? "").toLowerCase() === "error") {
        await store.recordOrderRefusal(data, env);
      } else {
        if (keva && !data.TransactionId) await guardPhoneKevaCreation(env, phoneEnrollment[1], String(data.KevaId));
        await reconcilePhoneKeva(env, phoneEnrollment[1], keva ? String(data.KevaId) : undefined);
      }
      return { recorded: true };
    }
    if (String(data.Status ?? "").toLowerCase() === "error") return await store.refusal(data, mosadId, env);
    if (keva && !data.TransactionId && phoneEnrollment && pendingPhone?.state === "paid" &&
      await env.DB.prepare("SELECT 1 FROM standing_orders WHERE first_order_id=? AND keva_id=?")
        .bind(phoneEnrollment[1], String(data.KevaId)).first()) return { recorded: true };
    if (keva && !data.TransactionId) return await checkout.kevaCreated(data, mosadId, env);
    const settled = await store.settle(data, mosadId);
    if (settled.paid) await purchaseAttribution(env, settled.receipt_id).catch(error => console.error("Analytics purchase attribution failed", error));
    return settled;
  } catch {
    if (String(data.MosadNumber ?? "") === mosadId) await store.issueForData(data, "settlement_review", "").catch(() => false);
    throw new HttpError(400, "Settlement requires review");
  }
}
