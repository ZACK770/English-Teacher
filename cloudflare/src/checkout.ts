import { cancellationChargeConflict, acknowledgeServiceCancellation } from "./service-cancellation-policy";
import { START_PACKAGE, START_INTRO_PRICE, START_RENEWAL_PRICE, START_MINUTES, claimStartQuote, releaseUnexposedStartQuote, startIntroEnabled } from "./start-intro";
import { z } from "zod";
import { conversion } from "./analytics";
import { BusinessStore, PackageSchema } from "./business";
import { type Env, HttpError, nowIso, randomHex, sha256Hex } from "./env";
import { PREFIX, agorot, safeMessage } from "./payments";
import { addMonths, SubscriptionStore } from "./subscriptions";
import { vocabularyCatalog } from "./learning";
import { manageKeva as manage, providerDay, providerTime } from "./nedarim";
import { customerPackageName } from "../../src/paymentCopy";
import { isPhonePromotionPackage } from "./sales-offer-product";
import { releasedLateHoldSql } from "./payment-release-evidence";

export const IFRAME_URL = "https://www.matara.pro/nedarimplus/iframe/";
const CREATE_URL = "https://matara.pro/nedarimplus/V6/Files/WebServices/DebitIframe.aspx?Action=CreateTransaction";
const ORDER_TTL_MS = 30 * 60_000;

type Pkg = z.output<typeof PackageSchema>;

const iframeMosad = (env: Env) => env.NEDARIM_IFRAME_MOSAD ?? env.NEDARIM_MOSAD_ID ?? "";
export const checkoutConfigured = (env: Env) =>
  /^[0-9]{1,7}$/.test(iframeMosad(env)) && !!env.NEDARIM_API_VALID && !!env.NEDARIM_API_KEY && !!env.NEDARIM_WEBHOOK_SECRET && /^[0-9]{7}$/.test(env.NEDARIM_MOSAD_ID ?? "");

export function webTerms(pkg: Pkg) {
  if (!pkg.active || pkg.price_ils <= 0 || pkg.billing === "yearly") return null;
  if (pkg.billing === "monthly") return { now: pkg.price_ils, monthly: pkg.price_ils, installments: 1 };
  return { now: pkg.price_ils, monthly: 0, installments: pkg.duration_months ?? 1 };
}

const ddmmyyyy = (d: Date) => [d.getUTCDate(), d.getUTCMonth() + 1].map((n) => String(n).padStart(2, "0")).join("/") + "/" + d.getUTCFullYear();

const israelDate = new Intl.DateTimeFormat("en-GB", { timeZone:"Asia/Jerusalem", year:"numeric", month:"2-digit", day:"2-digit" });

export function standingOrderStart(now = new Date()) {
  const [day,month,year]=israelDate.format(now).split("/").map(Number);
  // Nedarim collections support days 1–28. Never schedule before a full
  // calendar month; for 29–31 use the first of the following month.
  const first=day<=28?new Date(Date.UTC(year,month,day)):new Date(Date.UTC(year,month+1,1));
  return { StartFrom: ddmmyyyy(first), Day: String(first.getUTCDate()) };
}

async function createTransaction(env: Env, fields: Record<string, string>): Promise<string> {
  let data: Record<string, any> | null = null;
  try {
    const response = await fetch(CREATE_URL, {
      method: "POST",
      body: new URLSearchParams({ Mosad: iframeMosad(env), ApiValid: env.NEDARIM_API_VALID ?? "", Currency: "1", ...fields }),
      signal: AbortSignal.timeout(15000),
    });
    data = await response.json();
  } catch { /* handled below */ }
  if (data?.Status !== "OK" || !/^[0-9A-Za-z_-]{1,64}$/.test(String(data.ID ?? ""))) {
    throw new HttpError(502, data?.Message ? "נדרים פלוס: " + safeMessage(data.Message) : "לא הצלחנו לפתוח את התשלום כרגע. כדאי לנסות שוב בעוד רגע.");
  }
  return String(data.ID);
}

export class CheckoutStore {
  db: D1Database;
  constructor(public business: BusinessStore) {
    this.db = business.db;
  }

  async start(env: Env, customerId: string, packageId: string, domain?: string) {
    if (isPhonePromotionPackage(packageId)) throw new HttpError(422, "המסלול הזה לא פתוח לרכישה באתר.");
    if (!checkoutConfigured(env)) throw new HttpError(503, "התשלום באתר עוד לא פתוח. אפשר להצטרף דרך נציג.");
    if (customerId.startsWith("anonymous-")) throw new HttpError(403, "כדי לשלם צריך להתחבר עם מספר טלפון.");
    if (await this.db.prepare(`SELECT 1 FROM payment_orders p WHERE p.customer_id=? AND ${releasedLateHoldSql("p.customer_id")}`).bind(customerId).first()) {
      throw new HttpError(409, "בקשת רכישה קודמת נמצאת בבדיקה. אין לשלם שוב לפני בירור.");
    }
    const body = await this.business.record("packages", packageId);
    const customer = await this.business.record("customers", customerId);
    if (!body || !customer) throw new HttpError(404, "המסלול לא נמצא.");
    const pkg = PackageSchema.parse(body);
    if (pkg.duration_months === 12 && (!domain || domain === "everyday" || !vocabularyCatalog.some(t => t.domain === domain))) throw new HttpError(422, "יש לבחור תחום אוצר מילים נוסף למסלול שליטה מלאה.");
    const terms = webTerms(pkg);
    if (!terms) throw new HttpError(422, "המסלול הזה לא פתוח לרכישה באתר.");
    const cutoff = new Date(Date.now() - ORDER_TTL_MS).toISOString().replace("Z", "+00:00");
    const reusable = await this.db.prepare(
      "SELECT id,snapshot FROM payment_orders WHERE customer_id=? AND package_id=? AND channel='web' AND state='issued' AND created_at>? ORDER BY created_at DESC LIMIT 1",
    ).bind(customerId, packageId, cutoff).first<{ id: string; snapshot: string }>();
    if (reusable) {
      if (pkg.duration_months === 12 && domain) await this.db.prepare("UPDATE payment_orders SET snapshot=?,updated_at=? WHERE id=? AND state='issued'").bind(JSON.stringify({ ...JSON.parse(reusable.snapshot), guarantee_domain: domain }), nowIso(), reusable.id).run();
      return this.view(reusable.id, customerId);
    }
    const unfinished = await this.db.prepare(
      "SELECT o.id FROM payment_orders o JOIN standing_orders s ON s.id=o.subscription_id WHERE o.customer_id=? AND o.package_id=? AND o.state='paid' AND s.state='pending' ORDER BY o.created_at DESC LIMIT 1",
    ).bind(customerId, packageId).first<{ id: string }>();
    if (unfinished) return this.view(unfinished.id, customerId);
    const orderId = randomHex(16);
    const subscriptionId = terms.monthly ? randomHex(16) : null;
    let amount = agorot(terms.now);
    const startMonthly = !!subscriptionId && await startIntroEnabled(this.db);
    let intro = false;
    if (startMonthly) {
      if (packageId === START_PACKAGE && (pkg.price_ils !== START_RENEWAL_PRICE || pkg.minutes !== START_MINUTES)) throw new HttpError(503,"המסלול עדיין לא זמין.");
      const quote = await claimStartQuote(this.db,customerId,orderId,packageId);
      if (!quote) throw new HttpError(409,"בקשת רכישה קודמת נמצאת בבדיקה. אין לשלם שוב לפני בירור.");
      intro = quote.intro;
      if (intro) amount = START_INTRO_PRICE*100;
    }
    try {
    const payer = { FirstName: String(customer.name ?? "").slice(0, 50), Phone: String(customer.phone ?? "").replace(/\D/g, "").slice(0, 20) };
    const charge = await createTransaction(env, {
      ...payer, PaymentType: "Ragil", Amount: String(amount / 100), Tashlumim: String(terms.installments),
      Groupe: PREFIX + orderId, Param1: orderId, Comment: pkg.name, AjaxId: orderId,
    });
    let keva: string | null = null;
    if (subscriptionId) {
      keva = await createTransaction(env, {
        ...payer, PaymentType: "HK", Amount: String(agorot(terms.monthly) / 100), Tashlumim: "",
        Groupe: PREFIX + subscriptionId, Param1: subscriptionId, Comment: pkg.name + " · הוראת קבע", AjaxId: subscriptionId, ...standingOrderStart(),
      });
    }
    const now = nowIso();
    const vat = (await this.business.economics()).vat_rate;
    const statements = [
      this.db.prepare(
        "INSERT INTO payment_orders (id,call_id,customer_id,package_id,snapshot,amount_agorot,vat_rate,state,created_at,updated_at,channel,installments,provider_ref,subscription_id) VALUES (?,?,?,?,?,?,?,'issued',?,?,'web',?,?,?)",
      ).bind(orderId, "web-" + orderId, customerId, packageId, JSON.stringify({ ...pkg, guarantee_domain: domain, ...(intro ? { start_intro:true } : {}) }), amount, vat, now, now, terms.installments, charge, subscriptionId),
    ];
    if (subscriptionId) {
      statements.push(this.db.prepare(
        "INSERT INTO standing_orders (id,customer_id,package_id,snapshot,monthly_agorot,first_order_id,state,provider_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,'pending',?,?,?)",
      ).bind(subscriptionId, customerId, packageId, JSON.stringify(pkg), agorot(terms.monthly), orderId, keva, now, now));
    }
    await this.db.batch(statements);
    } catch (error) {
      if (startMonthly) await releaseUnexposedStartQuote(this.db,orderId);
      throw error;
    }
    await this.business.audit("payment:web_checkout", orderId);
    return this.view(orderId, customerId);
  }

  async view(orderId: string, customerId: string) {
    const order = await this.db.prepare("SELECT * FROM payment_orders WHERE id=? AND customer_id=? AND channel='web'").bind(orderId, customerId).first<Record<string, any>>();
    if (!order) throw new HttpError(404, "התשלום לא נמצא.");
    const sub = order.subscription_id ? await this.db.prepare("SELECT * FROM standing_orders WHERE id=?").bind(order.subscription_id).first<Record<string, any>>() : null;
    const pkg = JSON.parse(order.snapshot);
    const steps: { kind: "charge" | "keva"; id: string }[] = [];
    if (order.state === "issued" && !sub?.keva_id && Date.now() - Date.parse(order.created_at) < ORDER_TTL_MS) steps.push({ kind: "charge", id: order.provider_ref });
    if (sub && sub.state === "pending" && sub.provider_ref && !sub.keva_id) steps.push({ kind: "keva", id: sub.provider_ref });
    if (steps.length && await this.db.prepare(`SELECT 1 FROM payment_orders p WHERE p.customer_id=? AND ${releasedLateHoldSql("p.customer_id")}`).bind(customerId).first()) {
      throw new HttpError(409, "בקשת רכישה קודמת נמצאת בבדיקה. אין לשלם שוב לפני בירור.");
    }
    return {
      id: order.id, state: order.state, package_id: order.package_id, package_name: customerPackageName(pkg.name), minutes: pkg.minutes, validity_days: pkg.validity_days, billing: pkg.billing, duration_months: pkg.duration_months ?? null,
      amount_ils: order.amount_agorot / 100, installments: order.installments,
      subscription: sub ? { id: sub.id, state: sub.state, monthly_ils: sub.monthly_agorot / 100, next_date: sub.next_date ?? standingOrderStart(new Date(sub.created_at)).StartFrom, ...(sub.state==="pending"&&sub.keva_id?{verify_keva_id:sub.keva_id}:{}) } : null,
      steps, iframe_url: IFRAME_URL + "?Picture=Hide" + (order.installments > 1 ? "&MaxPayments=" + order.installments : ""),
    };
  }

  async activate(subscriptionId: string, kevaId: string, nextDate: string) {
    const result = await this.db.prepare(
      "UPDATE standing_orders SET state='active',keva_id=?,next_date=?,updated_at=? WHERE id=? AND state IN ('pending','failed') AND (keva_id IS NULL OR keva_id=?)",
    ).bind(kevaId, nextDate || null, nowIso(), subscriptionId, kevaId).run();
    if (result.meta.changes) await this.business.audit("payment:keva_active", subscriptionId);
    return !!result.meta.changes;
  }

  /** Verify the initial schedule at the provider, not just an iframe echo.
   * A successful first charge is a separate order; never bill it again. */
  private async verifyWebKevaSchedule(env:Env,sub:Record<string,any>,kevaId:string) {
    const first=await this.db.prepare("SELECT o.created_at,o.state,r.created_at AS paid_at FROM payment_orders o LEFT JOIN sales_receipts r ON r.id=o.receipt_id WHERE o.id=? AND o.channel='web'").bind(sub.first_order_id).first<Record<string,any>>();
    if(!first)throw new HttpError(409,"לא נמצאה עסקת החודש הראשון.");
    const intended=standingOrderStart(new Date(first.paid_at??first.created_at)).StartFrom;
    const expected=providerDay(intended);
    const issueId=(await sha256Hex("web_keva_schedule:"+sub.id)).slice(0,32);
    const fail=async()=>{await this.db.prepare("INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)")
      .bind(issueId,sub.first_order_id,"web_keva_schedule","מועד החיוב הבא לא אומת מול נדרים. אין לחייב שוב; נדרשת בדיקה.",nowIso()).run();
      throw new HttpError(409,"התשלום בטיפול, מועד החידוש עדיין לא אומת. אין צורך לשלם שוב.");};
    if(sub.state==="cancelled"||(sub.keva_id&&sub.keva_id!==kevaId))return await fail();
    if(sub.state==="active"&&sub.keva_id===kevaId&&providerDay(sub.next_date)>=expected)return;
    let detail:Record<string,any>;
    const valid=(d:Record<string,any>)=>String(d.KevaId??"")===kevaId&&String(d.KevaStatus??"")==="1"&&String(d.KevaGroupe??"")===PREFIX+sub.id&&
      (!d.MosadNumber||String(d.MosadNumber)===env.NEDARIM_MOSAD_ID)&&agorot(d.KevaAmount)===sub.monthly_agorot&&
      String(d.KevaFrequency??"")==="1"&&String(d.KevaCurrency??"")==="1"&&Array.isArray(d.HistoryData);
    try {
      detail=JSON.parse(await manage(env,{Action:"GetKevaId",KevaId:kevaId}));
      if(!valid(detail))return await fail();
      const current=await this.db.prepare("SELECT state,keva_id FROM standing_orders WHERE id=?").bind(sub.id).first<Record<string,any>>();
      if(!current||current.state==="cancelled"||(current.keva_id&&current.keva_id!==kevaId))return await fail();
      // Persist a provider-verified identity before a schedule update. A retry
      // continues verification, never asks the iframe to create another Keva.
      const claim=await this.db.prepare("UPDATE standing_orders SET keva_id=? WHERE id=? AND state IN ('pending','failed','active') AND (keva_id IS NULL OR keva_id=?)").bind(kevaId,sub.id,kevaId).run();
      if(!claim.meta.changes)return await fail();
      if(providerDay(detail.KevaNextDate)!==expected){
        // This partial update is already used by phone enrollment. Verify it
        // independently, including when the write response was lost.
        if(Array.isArray(detail.HistoryData)&&detail.HistoryData.length)return await fail();
        await manage(env,{Action:"UpdateKevaNew",MosadNumber:env.NEDARIM_MOSAD_ID!,KevaId:kevaId,NextDate:intended}).catch(()=>undefined);
        detail=JSON.parse(await manage(env,{Action:"GetKevaId",KevaId:kevaId}));
        if(!valid(detail)||providerDay(detail.KevaNextDate)!==expected)return await fail();
      }
    }catch{return await fail();}
    await this.activate(sub.id,kevaId,intended);
    await this.db.prepare("UPDATE standing_orders SET next_date=?,updated_at=? WHERE id=? AND state='active' AND keva_id=? AND NOT EXISTS (SELECT 1 FROM subscription_renewals n WHERE n.subscription_id=standing_orders.entitlement_id)")
      .bind(intended,nowIso(),sub.id,kevaId).run();
    const active=await this.db.prepare("SELECT state,keva_id,next_date FROM standing_orders WHERE id=?").bind(sub.id).first<Record<string,any>>();
    if(!active||active.state!=="active"||active.keva_id!==kevaId||providerDay(active.next_date)!==expected)return await fail();
    await this.db.prepare("UPDATE payment_issues SET status='resolved',resolved_at=?,resolution=? WHERE id=? AND status='open'")
      .bind(nowIso(),"מועד החידוש אומת מול נדרים.",issueId).run();
  }

  // The browser reports the standing-order id; verify the provider schedule.
  async confirmKeva(env: Env, orderId: string, customerId: string, kevaId: string) {
    if (!/^[0-9]{1,20}$/.test(kevaId)) throw new HttpError(422, "מזהה הוראת קבע לא תקין.");
    const order = await this.db.prepare("SELECT subscription_id FROM payment_orders WHERE id=? AND customer_id=? AND channel='web'").bind(orderId, customerId).first<{ subscription_id: string | null }>();
    const sub = order?.subscription_id ? await this.db.prepare("SELECT * FROM standing_orders WHERE id=?").bind(order.subscription_id).first<Record<string, any>>() : null;
    if (!sub) throw new HttpError(404, "המנוי לא נמצא.");
    await this.verifyWebKevaSchedule(env,sub,kevaId);
    return this.view(orderId, customerId);
  }

  // Signed standing-order creation webhook, including when browser is closed.
  async kevaCreated(data: Record<string, any>, mosadId: string,env:Env) {
    if (String(data.MosadNumber ?? "") !== mosadId) throw new Error("Wrong institution");
    const subId = String(data.Groupe ?? "").slice(PREFIX.length);
    if (!String(data.Groupe ?? "").startsWith(PREFIX) || !/^[0-9a-f]{32}$/.test(subId)) return { ignored: true };
    const sub = await this.db.prepare("SELECT * FROM standing_orders WHERE id=?").bind(subId).first<Record<string, any>>();
    if (!sub) return { ignored: true };
    if (agorot(data.Amount) !== sub.monthly_agorot || String(data.Currency ?? "1") !== "1") throw new Error("Standing order amount mismatch");
    const kevaId=String(data.KevaId??"");
    if(!/^\d{1,20}$/.test(kevaId))throw new Error("Invalid standing order id");
    await this.verifyWebKevaSchedule(env,sub,kevaId);
    return {active:true};
  }

  // Signed monthly charge of an active standing order: one receipt per provider transaction.
  async kevaCharge(data: Record<string, any>, mosadId: string) {
    const kevaId = String(data.KevaId);
    const transactionId = String(data.TransactionId ?? "");
    let sub = await this.db.prepare("SELECT * FROM standing_orders WHERE keva_id=?").bind(kevaId).first<Record<string, any>>();
    if (!sub) {
      const subId = String(data.Groupe ?? "").startsWith(PREFIX) ? String(data.Groupe).slice(PREFIX.length) : "";
      sub = /^[0-9a-f]{32}$/.test(subId) ? await this.db.prepare("SELECT * FROM standing_orders WHERE id=? AND keva_id IS NULL").bind(subId).first<Record<string, any>>() : null;
      if (!sub) return { ignored: true };
      await this.activate(sub.id, kevaId, "");
    }
    const amount = agorot(data.Amount);
    if (!/^[0-9]{1,30}$/.test(transactionId) || !data.Confirmation || String(data.Currency ?? "") !== "1") throw new Error("Invalid settlement");
    const imported = await this.db.prepare("SELECT transaction_id FROM payment_orders WHERE id=? AND channel='nedarim'")
      .bind(sub.first_order_id).first<{ transaction_id: string }>();
    if (imported && BigInt(transactionId) < BigInt(imported.transaction_id)) return { ignored: true };
    const subscriptions = new SubscriptionStore(this.db);
    if (!sub.entitlement_id) {
      const order = await this.db.prepare("SELECT o.id,r.id AS receipt_id,r.created_at FROM payment_orders o JOIN sales_receipts r ON r.id=o.receipt_id AND r.customer_id=o.customer_id WHERE o.id=? AND o.channel='web' AND o.state='paid'").bind(sub.first_order_id).first<{ id: string; receipt_id: string; created_at: string }>();
      if (!order || sub.state === "cancelled") throw new Error("First payment must settle before renewal");
      const pkg = PackageSchema.parse(JSON.parse(sub.snapshot));
      const receipts = (await this.db.prepare(`SELECT r.id,r.created_at,r.valid_from FROM sales_receipts r
        WHERE r.customer_id=? AND r.package_id=? AND (r.id=? OR (r.reference LIKE ? AND EXISTS
          (SELECT 1 FROM console_audit a WHERE a.action='payment:keva_charge' AND a.entity_id=? AND a.created_at=r.created_at)))
        ORDER BY r.created_at,r.id`).bind(sub.customer_id, sub.package_id, order.receipt_id, `nedarim:${mosadId}:%`, sub.id).all<{ id: string; created_at: string; valid_from: string | null }>()).results;
      const latest = receipts[receipts.length - 1];
      const start = latest.valid_from ?? latest.created_at;
      const entitlement = await subscriptions.create(sub.customer_id, sub.package_id, order.created_at, undefined, {
        id: order.id, priceAgorot: agorot(pkg.price_ils), monthlyMinutes: pkg.minutes, termMonths: null, grantFirstPeriod: false,
        period: { number: receipts.length, start, end: addMonths(start, 1) },
        statements: [
          ...receipts.map(r => this.db.prepare("UPDATE sales_receipts SET subscription_id=?,valid_from=COALESCE(valid_from,created_at) WHERE id=?").bind(order.id, r.id)),
          this.db.prepare("UPDATE payment_orders SET entitlement_id=? WHERE id=?").bind(order.id, order.id),
          this.db.prepare("UPDATE standing_orders SET entitlement_id=? WHERE id=?").bind(order.id, sub.id),
        ],
      });
      sub.entitlement_id = entitlement.id;
    }
    const reference = `nedarim-keva:${kevaId}:${transactionId}`;
    const legacy = await this.db.prepare("SELECT id,amount_ils,customer_id,subscription_id FROM sales_receipts WHERE reference=?").bind(`nedarim:${mosadId}:${transactionId}`).first<{ id: string; amount_ils: number; customer_id: string; subscription_id: string | null }>();
    if (legacy) {
      if (legacy.customer_id !== sub.customer_id || legacy.subscription_id !== sub.entitlement_id || agorot(data.Amount) !== agorot(legacy.amount_ils)) throw new Error("Payment amount mismatch");
      return { paid: true, receipt_id: legacy.id, duplicate: true };
    }
    const existing = await this.db.prepare("SELECT r.id,r.amount_ils FROM subscription_renewals n JOIN sales_receipts r ON r.subscription_id=n.subscription_id AND r.reference='subscription:'||n.subscription_id||':'||n.period_start WHERE n.reference=? AND n.subscription_id=?").bind(reference, sub.entitlement_id).first<{ id: string; amount_ils: number }>();
    if (existing) {
      if (agorot(data.Amount) !== agorot(existing.amount_ils)) throw new Error("Payment amount mismatch");
      return { paid: true, receipt_id: existing.id, duplicate: true };
    }
    const expected = await subscriptions.renewalAmount(sub.entitlement_id);
    const now = nowIso();
    const confirmedAt = providerTime(data.TransactionTime);
    const chargedAt = confirmedAt || providerDay(data.TransactionTime) || now;
    const dayOnly=providerDay(data.TransactionTime);
    const cancellationObservedAt=confirmedAt || (dayOnly?providerTime(String(data.TransactionTime)+" 23:59:59"):"") || now;
    const cancellationEarliestAt=confirmedAt || (dayOnly?providerTime(String(data.TransactionTime)+" 00:00:00"):"") || null;
    const checkCancellation=()=>cancellationChargeConflict(this.db,{customerId:sub.customer_id,standingId:sub.id,firstOrderId:sub.first_order_id,
      transactionId,amountAgorot:amount,chargedAt:cancellationObservedAt,earliestAt:cancellationEarliestAt,confirmedAt,now});
    if (await checkCancellation()) return {review:true};
    if (sub.state === "cancelled") throw new Error("Subscription is not renewable");
    if ((sub.last_refusal_at && (!confirmedAt || confirmedAt <= sub.last_refusal_at)) ||
      (confirmedAt && sub.last_charge_at && confirmedAt <= sub.last_charge_at)) {
      const id = (await sha256Hex("keva_charge_review:" + reference)).slice(0, 32);
      await this.db.prepare("INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)")
        .bind(id, sub.first_order_id, "keva_charge_review", `חיוב הוראת קבע דורש שיוך לתקופה: עסקה ${transactionId}, ${amount / 100} ₪. יש לאמת מול נדרים פלוס.`, now).run();
      return { review: true };
    }
    const initial=await this.db.prepare("SELECT created_at,updated_at,channel FROM payment_orders WHERE id=?").bind(sub.first_order_id).first<Record<string,any>>();
    let webEarly=false;
    if(initial?.channel==="web"&&!await this.db.prepare("SELECT 1 FROM subscription_renewals WHERE subscription_id=? LIMIT 1").bind(sub.entitlement_id).first()){
      const firstPaid=await this.db.prepare("SELECT created_at FROM sales_receipts WHERE id=(SELECT receipt_id FROM payment_orders WHERE id=?)").bind(sub.first_order_id).first<{created_at:string}>();
      const due=standingOrderStart(new Date(firstPaid?.created_at??initial.created_at)).StartFrom;
      if(providerDay(israelDate.format(new Date(chargedAt)))<providerDay(due)){
        webEarly=true;
        const issueId=(await sha256Hex("web_keva_early:"+reference)).slice(0,32);
        await this.db.prepare("INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)")
          .bind(issueId,sub.first_order_id,"web_keva_early_charge","חיוב חידוש אתר התקבל לפני מועד החידוש "+due+". יש לבדוק ולזכות במידת הצורך; אין לבצע חיוב נוסף.",now).run();
      }
    }
    const suppliedNext=providerDay(data.NextDate);
    const chargedDay=providerDay(israelDate.format(new Date(chargedAt)));
    const nextDate=initial?.channel==="web"
      ? suppliedNext>chargedDay?String(data.NextDate):webEarly&&providerDay(sub.next_date)>chargedDay?sub.next_date:standingOrderStart(new Date(chargedAt)).StartFrom
      : ddmmyyyy(new Date(Date.now()+30*86400_000));
    let renewed:Record<string,any>;
    try { renewed = await subscriptions.recordRenewal(sub.entitlement_id, now, reference, { amountAgorot: amount, vatRate: (await this.business.economics()).vat_rate,
      policyAt:chargedAt,cancellationObservedAt,cancellationEarliestAt, keva: { id: sub.id, confirmedAt: confirmedAt || null }, statements: [
      ...(amount === expected ? [] : [this.db.prepare("INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at) VALUES (?,?,?,?,?)").bind((await sha256Hex("subscription_amount_difference:" + reference)).slice(0, 32), sub.first_order_id, "subscription_amount_difference", `הפרש גבייה במנוי: נדרש ${expected / 100} ₪, חויב ${amount / 100} ₪, יתרה להסדרה ${(expected - amount) / 100} ₪`, now)]),
      this.db.prepare("UPDATE standing_orders SET state='active',last_charge_at=?,last_refusal_at=NULL,next_date=?,updated_at=? WHERE id=?").bind(chargedAt, nextDate, now, sub.id),
      this.db.prepare("INSERT INTO console_audit(action,entity_id,created_at) VALUES (?,?,?)").bind("payment:keva_charge", sub.id, now),
    ] }); } catch(error) {
      // A request committed between the first read and the renewal batch.
      if(await checkCancellation())return {review:true};
      throw error;
    }
    const receipt = await this.db.prepare("SELECT r.id FROM subscription_renewals n JOIN sales_receipts r ON r.reference='subscription:'||n.subscription_id||':'||n.period_start WHERE n.reference=?").bind(reference).first<{ id: string }>();
    return { paid: true, receipt_id: receipt?.id, customer_id: sub.customer_id, subscription_id: renewed.id };
  }

  async kevaReturn(data: Record<string, any>) {
    const originalId = /(?:^|\s)זיכוי עסקה:\s*(\d{1,30})(?!\d)/.exec(String(data.Comments ?? ""))?.[1];
    const rawAmount = String(data.Amount ?? "").trim();
    const amount = /^-\d+(?:\.\d{1,2}0*)?$/.test(rawAmount) && Number(rawAmount) < 0 ? agorot(rawAmount.slice(1)) : 0;
    if (!originalId || !amount || String(data.Currency) !== "1") return { ignored: true };
    const ref = await this.db.prepare(`SELECT o.keva_id,COALESCE(r.id,p.receipt_id) AS receipt_id FROM standing_orders o JOIN payment_orders p ON p.id=o.first_order_id
      LEFT JOIN subscription_renewals n ON n.subscription_id=o.entitlement_id AND n.reference='nedarim-keva:'||o.keva_id||':'||?1
      LEFT JOIN sales_receipts r ON r.reference='subscription:'||n.subscription_id||':'||n.period_start
      WHERE o.keva_id IS NOT NULL AND (r.amount_ils=?2 OR (p.transaction_id=?1 AND p.amount_agorot=?3))
        AND (?4='' OR o.keva_id=?4)`)
      .bind(originalId, amount / 100, amount, String(data.KevaId ?? "").replace(/^-/, "").replace(/^0$/, ""))
      .all<{ keva_id: string; receipt_id: string }>();
    if (ref.results.length !== 1) return { ignored: true };
    return this.kevaRefused({ KevaId: ref.results[0].keva_id, ErrorTime: data.TransactionTime }, { charge: originalId, receipt: ref.results[0].receipt_id });
  }

  async kevaRefused(data: Record<string, any>, returned?: { charge: string; receipt: string }) {
    const kevaId = String(data.KevaId ?? "");
    const rawTime = data.ErrorTime ?? data.ErrorDate;
    const refusedAt = providerTime(rawTime);
    const now = nowIso();
    const kind = returned ? "keva_return" : "keva_refusal";
    const message = returned ? "חיוב הוראת הקבע זוכה במלואו" : safeMessage(data.Message ?? "חיוב הוראת הקבע סורב");
    if (!/^[1-9]\d{0,19}$/.test(kevaId) || !refusedAt || Date.parse(refusedAt) > Date.parse(now) + 300_000 ||
      (data.Source && data.Source !== "Keva") || !["", "1"].includes(String(data.Currency ?? "")) ||
      /כפילו(?:ת|יו)|עסקה כפולה|duplicate/i.test(message)) return { ignored: true };
    const providerDayKey = providerDay(String(rawTime).trim().split(/\s/)[0]).slice(0, 10);
    const id = (await sha256Hex(kind + ":" + kevaId + ":" + (returned?.charge ?? refusedAt.slice(0, 16)))).slice(0, 32);
    const changes = await this.db.batch([
      this.db.prepare(`UPDATE standing_orders SET state='past_due',last_refusal_at=?1,updated_at=?2
        WHERE keva_id=?3 AND state IN ('active','past_due') AND (last_refusal_at IS NULL OR last_refusal_at<?1)
        AND (last_charge_at IS NULL OR (last_charge_at<?1 AND
          (?5 IS NOT NULL OR substr(last_charge_at,11) <> 'T00:00:00.000+00:00' OR substr(last_charge_at,1,10)<?4
            OR NOT EXISTS (SELECT 1 FROM payment_orders p WHERE p.id=standing_orders.first_order_id AND p.channel='nedarim'
              AND NOT EXISTS (SELECT 1 FROM subscription_renewals n WHERE n.subscription_id=standing_orders.entitlement_id)))))
        AND COALESCE(last_charge_at,(SELECT p.updated_at FROM payment_orders p WHERE p.id=standing_orders.first_order_id))<?1
        AND (?5 IS NULL OR COALESCE(
          (SELECT substr(n.reference,length('nedarim-keva:'||?3||':')+1) FROM subscription_renewals n
          WHERE n.subscription_id=standing_orders.entitlement_id AND n.reference GLOB ('nedarim-keva:'||?3||':*') ORDER BY n.period_start DESC LIMIT 1),
          (SELECT p.transaction_id FROM payment_orders p WHERE p.id=standing_orders.first_order_id))=?5)
        RETURNING id`).bind(refusedAt, now, kevaId, providerDayKey, returned?.charge ?? null),
      ...(returned ? [this.db.prepare("UPDATE sales_receipts SET payment_reversed_at=? WHERE id=? AND payment_reversed_at IS NULL RETURNING id")
        .bind(refusedAt, returned.receipt)] : []),
      this.db.prepare(`UPDATE subscriptions SET status=CASE WHEN status='paused' THEN 'paused' ELSE 'past_due' END,
        resume_status='past_due',updated_at=? WHERE status IN ('active','paused') AND id IN
        (SELECT entitlement_id FROM standing_orders WHERE keva_id=? AND state='past_due' AND last_refusal_at=?)`).bind(now, kevaId, refusedAt),
      returned ? this.db.prepare(`INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at)
        SELECT ?,o.first_order_id,?,?,? FROM standing_orders o JOIN sales_receipts r ON r.id=?
        WHERE o.keva_id=? AND r.payment_reversed_at=?`).bind(id, kind, message, now, returned.receipt, kevaId, refusedAt)
      : this.db.prepare(`INSERT OR IGNORE INTO payment_issues(id,order_id,kind,message,created_at)
        SELECT ?,first_order_id,?,?,? FROM standing_orders WHERE keva_id=? AND state='past_due' AND last_refusal_at=?`)
        .bind(id, kind, message, now, kevaId, refusedAt),
    ]);
    return changes[0].results.length || (returned && changes[1].results.length) ? { recorded: true } : { ignored: true };
  }

  async cancel(env: Env, subscriptionId: string, customerId: string) {
    const sub = await this.db.prepare("SELECT * FROM standing_orders WHERE id=? AND customer_id=?").bind(subscriptionId, customerId).first<Record<string, any>>();
    if (!sub) throw new HttpError(404, "המנוי לא נמצא.");
    if (sub.state === "cancelled") {
      if (sub.entitlement_id) await new SubscriptionStore(this.db).cancel(sub.entitlement_id);
      await acknowledgeServiceCancellation(this.db,customerId,sub.id,nowIso());
      return { cancelled: true };
    }
    if (!sub.keva_id) throw new HttpError(409, "הוראת הקבע עוד לא הוקמה. אם בוצע חיוב, אפשר לפנות אלינו לביטול ידני.");
    {
      const text = (await manage(env, { Action: "DeleteKeva", KevaId: sub.keva_id }).catch(() => "")).trim();
      if (text !== "OK") throw new HttpError(502, "לא הצלחנו לבטל מול נדרים פלוס כרגע. נסו שוב או פנו לשירות.");
    }
    const now = nowIso();
    if (sub.entitlement_id) await new SubscriptionStore(this.db).cancel(sub.entitlement_id, now);
    await this.db.prepare("UPDATE standing_orders SET state='cancelled',cancelled_at=?,updated_at=? WHERE id=?").bind(now, now, sub.id).run();
    await this.business.audit("payment:keva_cancelled", sub.id);
    await acknowledgeServiceCancellation(this.db,customerId,sub.id,now);
    return { cancelled: true };
  }

  async billing(customerId: string) {
    const subs = await this.db.prepare("SELECT * FROM standing_orders WHERE customer_id=? AND state IN ('active','past_due') ORDER BY created_at DESC").bind(customerId).all<Record<string, any>>();
    return {
      subscriptions: subs.results.map((s) => ({ id: s.id, state: s.state, package_name: customerPackageName(JSON.parse(s.snapshot).name), monthly_ils: s.monthly_agorot / 100, next_date: s.next_date, last_charge_at: s.last_charge_at })),
    };
  }
}

export async function checkoutRoutes(request: Request, env: Env, path: string, customerId: string): Promise<Response | null> {
  if (!path.startsWith("/v1/portal/checkout") && !path.startsWith("/v1/portal/subscriptions") && path !== "/v1/portal/billing") return null;
  const store = new CheckoutStore(new BusinessStore(env.DB));
  const noCache = { "Cache-Control": "no-store" };
  const json = async <T extends z.ZodTypeAny>(schema: T): Promise<z.output<T>> => {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(422, "הבקשה אינה תקינה.");
    return parsed.data;
  };
  if (path === "/v1/portal/billing" && request.method === "GET") return Response.json(await store.billing(customerId), { headers: noCache });
  if (path === "/v1/portal/checkout" && request.method === "POST") {
    const input = await json(z.object({ package_id: z.string().regex(/^[a-z0-9-]{1,40}$/), domain: z.string().max(40).optional(), attribution: z.unknown().optional() }));
    const order = await store.start(env, customerId, input.package_id, input.domain);
    await conversion(env, "begin_checkout", input.attribution, order.id, customerId, order.amount_ils).catch(error => console.error("Analytics checkout failed", error));
    return Response.json(order, { headers: noCache });
  }
  const order = path.match(/^\/v1\/portal\/checkout\/([a-f0-9]{32})(\/keva)?$/);
  if (order && !order[2] && request.method === "GET") return Response.json(await store.view(order[1], customerId), { headers: noCache });
  if (order && order[2] && request.method === "POST") {
    const input = await json(z.object({ keva_id: z.string().max(20) }));
    return Response.json(await store.confirmKeva(env, order[1], customerId, input.keva_id), { headers: noCache });
  }
  const cancel = path.match(/^\/v1\/portal\/subscriptions\/([a-f0-9]{32})\/cancel$/);
  if (cancel && request.method === "POST") return Response.json(await store.cancel(env, cancel[1], customerId), { headers: noCache });
  return null;
}
