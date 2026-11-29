import { HttpError } from "./env";
import { qaCustomerSql } from "./qa-customers";
import { testPaymentOrderSql } from "./sales-offer-product";

const DAY = 86400000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const validDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && isoDay(Date.parse(day)) === day;
const schoolSessionSql = "COALESCE(c.bot_id,'') <> 'voice-navigator-live' AND COALESCE(b.role,'') NOT IN ('translator','navigation')";

const behaviorEvents = `WITH
  bounds AS (SELECT ? AS start, ? AS end, ? AS channel, ? AS source, ? AS campaign, ? AS today, ? AS cohort_start, ? AS cohort_end),
  ad_entries AS (
    SELECT json_extract(body,'$.call_id') AS call_id, json_extract(body,'$.customer_id') AS customer_id,
      MIN(NULLIF(json_extract(body,'$.campaign'),'')) AS campaign
    FROM console_records WHERE kind='ad-entries' GROUP BY 1,2
  ),
  orders AS (
    SELECT o.*, json_extract(a.attribution,'$.first_touch') AS touch
    FROM payment_orders o LEFT JOIN analytics_attribution a ON a.kind='begin_checkout' AND a.reference=o.id
  ),
  verified AS (
    SELECT r.id,r.created_at,r.customer_id,r.amount_ils,
      (SELECT o.id FROM payment_orders o WHERE o.receipt_id=r.id AND o.state='paid'
       AND trim(COALESCE(o.transaction_id,''))<>'' LIMIT 1) AS paid_order,
      (SELECT so.first_order_id FROM standing_orders so WHERE so.entitlement_id=r.subscription_id ORDER BY so.created_at LIMIT 1) AS first_order,
      EXISTS(SELECT 1 FROM subscription_renewals n WHERE n.subscription_id=r.subscription_id
        AND r.reference='subscription:'||n.subscription_id||':'||n.period_start AND n.reference GLOB 'nedarim-keva:*:*') AS renewal
    FROM sales_receipts r, bounds WHERE r.created_at>=start AND r.created_at<end
      AND r.product='school' AND r.amount_ils>0 AND r.payment_reversed_at IS NULL
  ),
  raw AS (
    SELECT c.id AS customer_id,c.created_at AS at,'new' AS kind,'unknown' AS channel,
      NULL AS campaign,NULL AS source,0 AS seconds,0 AS revenue
    FROM customers c, bounds WHERE c.created_at>=start AND c.created_at<end
    UNION ALL SELECT s.student_id,s.started_at,'lesson',COALESCE(c.channel,'unknown'),a.campaign,NULL,s.duration_seconds,0
    FROM sessions s LEFT JOIN call_customers c ON c.call_id=s.call_id
    LEFT JOIN bots b ON b.id=c.bot_id LEFT JOIN ad_entries a
      ON a.call_id=CASE WHEN instr(s.call_id,'~')>0 THEN substr(s.call_id,1,instr(s.call_id,'~')-1) ELSE s.call_id END
      AND a.customer_id=s.student_id AND c.channel='phone', bounds
    WHERE s.started_at>=start AND s.started_at<end AND ${schoolSessionSql}
    UNION ALL SELECT o.customer_id,o.created_at,'checkout',o.channel,
      COALESCE(a.campaign,json_extract(o.touch,'$.utm_campaign'),json_extract(o.touch,'$.campaign')),
      json_extract(o.touch,'$.utm_source'),0,0
    FROM orders o LEFT JOIN ad_entries a ON a.call_id=o.call_id AND a.customer_id=o.customer_id, bounds
    WHERE o.created_at>=start AND o.created_at<end AND json_extract(o.snapshot,'$.product')='school'
      AND o.channel IN ('phone','web') AND o.state IN ('issued','awaiting_settlement','paid','failed')
      AND NOT ${testPaymentOrderSql("o")}
    UNION ALL SELECT v.customer_id,v.created_at,'payment',COALESCE(o.channel,'unknown'),
      COALESCE(a.campaign,json_extract(o.touch,'$.utm_campaign'),json_extract(o.touch,'$.campaign')),
      json_extract(o.touch,'$.utm_source'),0,v.amount_ils
    FROM verified v LEFT JOIN orders o ON o.id=COALESCE(v.paid_order,v.first_order)
    LEFT JOIN ad_entries a ON a.call_id=o.call_id AND a.customer_id=v.customer_id
    WHERE (v.paid_order IS NOT NULL OR v.renewal) AND (o.id IS NULL OR NOT ${testPaymentOrderSql("o")})
  ),
  labeled AS (
    SELECT r.customer_id,r.at,r.kind,r.seconds,r.revenue,
      CASE WHEN r.channel IN ('phone','web') THEN r.channel ELSE 'unknown' END AS channel,
      COALESCE(NULLIF(r.source,''),NULLIF(json_extract(p.body,'$.source'),''),NULLIF(c.source,''),'') AS source,
      COALESCE(NULLIF(r.campaign,''),'') AS campaign
    FROM raw r LEFT JOIN customers c ON c.id=r.customer_id
    LEFT JOIN console_records p ON p.kind='customers' AND p.id=r.customer_id
    WHERE NOT ${qaCustomerSql("r.customer_id")}
  ),
  filtered AS (
    SELECT l.* FROM labeled l, bounds d WHERE (d.channel='' OR l.channel=d.channel)
      AND (d.source='' OR l.source=d.source) AND (d.campaign='' OR l.campaign=d.campaign)
  )`;

const metrics = `COUNT(DISTINCT CASE WHEN kind='new' THEN customer_id END) AS leads,
  COUNT(CASE WHEN kind='lesson' THEN 1 END) AS calls,
  COUNT(DISTINCT CASE WHEN kind='lesson' THEN customer_id END) AS learners,
  SUM(seconds)/60.0 AS minutes,
  COUNT(DISTINCT CASE WHEN kind='checkout' THEN customer_id END) AS checkouts,
  COUNT(DISTINCT CASE WHEN kind='payment' THEN customer_id END) AS buyers,
  SUM(revenue) AS revenue`;

type Metrics = { leads: number; calls: number; learners: number; minutes: number; checkouts: number; buyers: number; revenue: number };
const zero: Metrics = { leads: 0, calls: 0, learners: 0, minutes: 0, checkouts: 0, buyers: 0, revenue: 0 };
const toMetrics = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(zero).map(k => [k, Number(row[k]) || 0])) as Metrics;

const phoneActivity = `, entries AS (
  SELECT id, created_at AS at, json_extract(body,'$.call_id') AS call_id,
    json_extract(body,'$.customer_id') AS customer_id, json_extract(body,'$.route') AS route,
    COALESCE(json_extract(body,'$.extension'),'') AS extension, json_extract(body,'$.input') AS input
  FROM console_records, bounds WHERE kind='ivr-events' AND created_at>=start AND created_at<end
    AND COALESCE(json_extract(body,'$.finished'),0)=0
), scoped AS (
  SELECT e.* FROM entries e JOIN bounds d
  LEFT JOIN customers c ON c.id=e.customer_id
  LEFT JOIN console_records p ON p.kind='customers' AND p.id=e.customer_id
  LEFT JOIN ad_entries a ON a.call_id=e.call_id AND a.customer_id=e.customer_id
  WHERE e.call_id<>'' AND e.customer_id<>'' AND e.route<>'' AND NOT ${qaCustomerSql("e.customer_id")}
    AND (d.channel IN ('','phone'))
    AND (d.source='' OR COALESCE(NULLIF(json_extract(p.body,'$.source'),''),c.source)=d.source)
    AND (d.campaign='' OR a.campaign=d.campaign)
), step_changes AS (
  SELECT *, LAG(route) OVER (PARTITION BY call_id ORDER BY at,id) AS prior FROM scoped
), steps AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY call_id ORDER BY at,id) AS n FROM step_changes
  WHERE prior IS NULL OR prior<>route
), paths AS (
  SELECT call_id, group_concat(route,' → ') AS path FROM
    (SELECT call_id,route FROM steps WHERE n<=8 ORDER BY call_id,n) GROUP BY call_id
), callers AS (
  SELECT customer_id, COUNT(DISTINCT call_id) AS calls FROM scoped GROUP BY customer_id
), ad_callers AS (
  SELECT json_extract(body,'$.customer_id') AS customer_id,
    COUNT(DISTINCT json_extract(body,'$.call_id')) AS calls, MAX(json_extract(body,'$.new_caller')=0) AS known_return
  FROM console_records, bounds WHERE kind='ad-entries' AND created_at>=start AND created_at<end
    AND channel IN ('','phone')
    AND (source='' OR EXISTS(SELECT 1 FROM scoped s WHERE s.customer_id=json_extract(body,'$.customer_id')
      AND s.call_id=json_extract(body,'$.call_id')))
    AND (campaign='' OR json_extract(body,'$.campaign')=campaign)
    AND NULLIF(json_extract(body,'$.customer_id'),'') IS NOT NULL
    AND NOT ${qaCustomerSql("json_extract(body,'$.customer_id')")}
  GROUP BY 1
), menus AS (
  SELECT route,COUNT(DISTINCT call_id) AS count FROM scoped GROUP BY route ORDER BY count DESC,route LIMIT 20
), extensions AS (
  SELECT extension,COUNT(DISTINCT call_id) AS count FROM scoped GROUP BY extension ORDER BY count DESC,extension LIMIT 20
), choices AS (
  SELECT s.route||':'||j.key||':'||j.value AS choice,COUNT(DISTINCT s.call_id) AS count
  FROM scoped s,json_each(s.input) j WHERE j.key IN ('isaacMain','isaacOptions','isaacTeacher','isaacMode',
    'isaacSales','isaacPackage','isaacBasicMode','isaacAdvancedMode','isaacLanguage')
    AND CAST(j.value AS TEXT) GLOB '[0-9]' GROUP BY 1 ORDER BY count DESC,choice LIMIT 20
), top_paths AS (
  SELECT path,COUNT(*) AS count FROM paths GROUP BY path ORDER BY count DESC,path LIMIT 8
)
SELECT 'menu' AS kind,route AS key,count FROM menus
UNION ALL SELECT 'extension',extension,count FROM extensions
UNION ALL SELECT 'choice',choice,count FROM choices
UNION ALL SELECT 'path',path,count FROM top_paths
UNION ALL SELECT 'summary','calls',COUNT(DISTINCT call_id) FROM scoped
UNION ALL SELECT 'summary','packages',COUNT(DISTINCT call_id) FROM scoped WHERE route='sales'
UNION ALL SELECT 'summary','repeatCallers',COUNT(*) FROM callers WHERE calls>1
UNION ALL SELECT 'summary','repeatAdCallers',COUNT(*) FROM ad_callers WHERE calls>1 OR known_return=1`;

const repeatCallbacks = `SELECT COUNT(*) AS count FROM (
  SELECT r.phone FROM callback_requests r
  WHERE r.created_at>=? AND r.created_at<?
    AND r.source NOT IN ('sales_offer','lesson_summary','lesson_followup')
    AND NOT EXISTS(SELECT 1 FROM customer_phones p WHERE p.phone=r.phone AND ${qaCustomerSql("p.customer_id")})
    AND NOT EXISTS(SELECT 1 FROM customers c WHERE c.primary_phone=r.phone AND ${qaCustomerSql("c.id")})
    AND NOT EXISTS(SELECT 1 FROM console_records p WHERE p.kind='customers' AND json_extract(p.body,'$.phone')=r.phone
      AND lower(trim(json_extract(p.body,'$.source')))='qa-test')
  GROUP BY r.phone HAVING COUNT(*)>1
)`;

const localHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23", weekday: "short",
});
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export async function crmBehavior(request: Request, db: D1Database) {
  const q = new URL(request.url).searchParams;
  const end = q.get("end") ?? isoDay(Date.now());
  const start = q.get("start") ?? isoDay((validDay(end) ? Date.parse(end) : Date.now()) - 29 * DAY);
  const channel = q.get("channel") ?? "", source = q.get("source") ?? "", campaign = q.get("campaign") ?? "";
  if (!validDay(start) || !validDay(end) || start > end || Date.parse(end) - Date.parse(start) >= 93 * DAY ||
      !["", "phone", "web", "unknown"].includes(channel) || source.length > 200 || campaign.length > 200) {
    throw new HttpError(422, "יש לבחור טווח תקין של עד 93 ימים ומסננים תקינים");
  }
  const startAt = start + "T00:00:00.000Z", endAt = new Date(Date.parse(end) + DAY).toISOString();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now()));
  const results = await db.batch<Record<string, string | number | null>>([
    `SELECT 'total' AS key,${metrics} FROM filtered
     UNION ALL SELECT substr(at,1,10),${metrics} FROM filtered GROUP BY 1
     UNION ALL SELECT channel,${metrics} FROM filtered GROUP BY 1`,
    `SELECT 'source' AS kind,source AS key,COUNT(*) AS count FROM labeled WHERE source<>'' GROUP BY source
     UNION ALL SELECT 'campaign',campaign,COUNT(*) FROM labeled WHERE campaign<>'' GROUP BY campaign
     ORDER BY count DESC,key LIMIT 200`,
    `SELECT f.customer_id AS id,COALESCE(NULLIF(json_extract(p.body,'$.name'),''),NULLIF(c.name,''),'ללא שם') AS name,MAX(f.at) AS at
     FROM filtered f LEFT JOIN customers c ON c.id=f.customer_id
     LEFT JOIN console_records p ON p.kind='customers' AND p.id=f.customer_id
     WHERE c.id IS NOT NULL OR p.id IS NOT NULL GROUP BY f.customer_id ORDER BY at DESC,id LIMIT 8`,
    `, lessons AS (SELECT customer_id,MIN(at) AS at FROM filtered WHERE kind='lesson' GROUP BY customer_id),
     checkouts AS (SELECT f.customer_id,MIN(f.at) AS at FROM filtered f JOIN lessons l ON l.customer_id=f.customer_id
       WHERE f.kind='checkout' AND f.at>=l.at GROUP BY f.customer_id)
     SELECT (SELECT COUNT(*) FROM lessons) AS lesson,(SELECT COUNT(*) FROM checkouts) AS checkout,
       COUNT(DISTINCT f.customer_id) AS payment FROM filtered f JOIN checkouts c ON c.customer_id=f.customer_id
       WHERE f.kind='payment' AND f.at>=c.at`,
    `, first_days AS (
      SELECT p.customer_id,p.day,
        date(p.day,'weekday 0','-6 days') AS week,
        (SELECT MIN(r.day) FROM practice_days r
          WHERE r.customer_id=p.customer_id AND r.seconds>=120 AND r.day>p.day AND r.day<=date(p.day,'+30 days')
            AND r.day<d.today) AS next_day
      FROM practice_days p,bounds d
      WHERE p.day BETWEEN d.cohort_start AND d.cohort_end AND p.day<d.today AND p.seconds>=120
        AND NOT ${qaCustomerSql("p.customer_id")}
        AND NOT EXISTS (SELECT 1 FROM practice_days prior WHERE prior.customer_id=p.customer_id AND prior.day<p.day AND prior.seconds>=120)
        AND ((d.channel='' AND d.source='' AND d.campaign='') OR EXISTS (
          SELECT 1 FROM filtered f WHERE f.kind='lesson' AND f.customer_id=p.customer_id AND julianday(f.at)=julianday(p.first_at)
        ))
    )
    SELECT week,COUNT(*) AS size,
      COUNT(CASE WHEN date(day,'+7 days')<today THEN 1 END) AS eligible7,
      COUNT(CASE WHEN date(day,'+7 days')<today AND next_day<=date(day,'+7 days') THEN 1 END) AS returned7,
      COUNT(CASE WHEN date(day,'+30 days')<today THEN 1 END) AS eligible30,
      COUNT(CASE WHEN date(day,'+30 days')<today AND next_day<=date(day,'+30 days') THEN 1 END) AS returned30
    FROM first_days,bounds GROUP BY week ORDER BY week`,
  ].map((sql, i) => db.prepare(behaviorEvents + sql).bind(
    i === 4 ? new Date(Date.parse(start) - DAY).toISOString() : startAt, endAt, channel, source, campaign, today, start, end,
  )));
  const byKey = new Map(results[0].results.map(({ key, ...row }) => [
    key, toMetrics(row),
  ]));
  const days = [];
  for (let ms = Date.parse(start); ms <= Date.parse(end); ms += DAY) {
    const date = isoDay(ms);
    days.push({ date, ...(byKey.get(date) ?? zero) });
  }
  const report = {
    start, end, totals: byKey.get("total") ?? zero, days,
    channels: ["phone", "web", "unknown"].map(channel => ({ channel, ...(byKey.get(channel) ?? zero) })),
    facets: { sources: results[1].results.filter(r => r.kind === "source").map(r => r.key),
      campaigns: results[1].results.filter(r => r.kind === "campaign").map(r => r.key) },
    customers: results[2].results, funnel: results[3].results[0], cohorts: results[4].results,
  };
  if (q.get("detail") !== "unified") return report;

  const previousStartAt = new Date(Date.parse(startAt) - (Date.parse(endAt) - Date.parse(startAt))).toISOString();
  const statement = (sql: string, from = startAt, to = endAt) => db.prepare(behaviorEvents + sql)
    .bind(from, to, channel, source, campaign, today, start, end);
  const comparableCallbacks = !channel && !source && !campaign;
  const [previous, hours, breakdown, ivr, callbacks] = await db.batch<Record<string, string | number | null>>([
    statement(`SELECT 'total' AS key,${metrics} FROM filtered
      UNION ALL SELECT channel,${metrics} FROM filtered GROUP BY channel`, previousStartAt, startAt),
    statement(`SELECT strftime('%Y-%m-%dT%H:00:00Z',at) AS key,COUNT(*) AS count
      FROM filtered WHERE kind='lesson' GROUP BY 1`),
    statement(`, sources AS (SELECT source,COUNT(*) AS count FROM filtered WHERE kind='lesson' AND source<>'' GROUP BY source ORDER BY count DESC,source LIMIT 10),
      campaigns AS (SELECT campaign,COUNT(*) AS count FROM filtered WHERE kind='lesson' AND campaign<>'' GROUP BY campaign ORDER BY count DESC,campaign LIMIT 10)
      SELECT 'source' AS kind,source AS key,count FROM sources UNION ALL SELECT 'campaign',campaign,count FROM campaigns`),
    statement(phoneActivity),
    ...(comparableCallbacks ? [db.prepare(repeatCallbacks).bind(startAt, endAt)] : []),
  ]);
  const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const { key, count } of hours.results) {
    if (!key) continue;
    const parts = localHour.formatToParts(new Date(String(key)));
    const day = weekdays.indexOf(parts.find(p => p.type === "weekday")?.value ?? "");
    const hour = Number(parts.find(p => p.type === "hour")?.value);
    if (day >= 0 && hour >= 0 && hour < 24) heatmap[day][hour] += Number(count);
  }
  const items = (rows: typeof breakdown.results, kind: string) =>
    rows.filter(r => r.kind === kind).map(r => ({ label: String(r.key), count: Number(r.count) }));
  return {
    ...report,
    previous: { start: previousStartAt.slice(0, 10), end: isoDay(Date.parse(startAt) - DAY),
      totals: toMetrics(previous.results[0]), phone: toMetrics(previous.results.find(r => r.key === "phone") ?? {}) },
    heatmap,
    breakdown: { sources: items(breakdown.results, "source"), campaigns: items(breakdown.results, "campaign") },
    ivr: {
      ...Object.fromEntries(items(ivr.results, "summary").map(r => [r.label, r.count])),
      menus: items(ivr.results, "menu"), extensions: items(ivr.results, "extension"),
      choices: items(ivr.results, "choice"), paths: items(ivr.results, "path"),
      repeatCallbacks: callbacks ? Number(callbacks.results[0].count) : null,
    },
  };
}
