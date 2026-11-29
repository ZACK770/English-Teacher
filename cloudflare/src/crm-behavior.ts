import { HttpError } from "./env";
import { qaCustomerSql } from "./qa-customers";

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
    UNION ALL SELECT v.customer_id,v.created_at,'payment',COALESCE(o.channel,'unknown'),
      COALESCE(a.campaign,json_extract(o.touch,'$.utm_campaign'),json_extract(o.touch,'$.campaign')),
      json_extract(o.touch,'$.utm_source'),0,v.amount_ils
    FROM verified v LEFT JOIN orders o ON o.id=COALESCE(v.paid_order,v.first_order)
    LEFT JOIN ad_entries a ON a.call_id=o.call_id AND a.customer_id=v.customer_id
    WHERE v.paid_order IS NOT NULL OR v.renewal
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
    key, Object.fromEntries(Object.keys(zero).map(k => [k, Number(row[k]) || 0])) as Metrics,
  ]));
  const days = [];
  for (let ms = Date.parse(start); ms <= Date.parse(end); ms += DAY) {
    const date = isoDay(ms);
    days.push({ date, ...(byKey.get(date) ?? zero) });
  }
  return {
    start, end, totals: byKey.get("total") ?? zero, days,
    channels: ["phone", "web", "unknown"].map(channel => ({ channel, ...(byKey.get(channel) ?? zero) })),
    facets: { sources: results[1].results.filter(r => r.kind === "source").map(r => r.key),
      campaigns: results[1].results.filter(r => r.kind === "campaign").map(r => r.key) },
    customers: results[2].results, funnel: results[3].results[0], cohorts: results[4].results,
  };
}
