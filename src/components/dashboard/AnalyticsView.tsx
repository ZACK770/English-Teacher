import { useEffect, useState } from 'react';

type Row = { utm_source: string; utm_campaign: string; visitors: number; leads: number; signups: number; checkouts: number; purchases: number; revenue: number; lead_rate: number; signup_rate: number; checkout_rate: number; purchase_rate: number };
export function WebAttributionReport({ request, start, end, source, campaign }: {
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  start: string; end: string; source: string; campaign: string;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void request<{ rows: Row[] }>('/v1/admin/analytics?' + new URLSearchParams({ start, end, source, campaign }), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRows(data.rows); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request, start, end, source, campaign]);
  const percent = (n: number | null) => n === null ? '—' : (n * 100).toLocaleString('he-IL', { maximumFractionDigits: 1 }) + '%';
  const leading = rows.slice(0, 6);
  return <div dir="rtl" className="crm-web-report">
    <p className="crm-muted">ייחוס למגע הראשון לפי מקור וקמפיין. המרות ותשלומים מאומתים בשרת; נתוני האתר אינם נסכמים עם נתוני הלימוד.</p>
    {loading && <p role="status">טוענים נתונים…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && !rows.length && <p>אין נתונים בטווח התאריכים שנבחר.</p>}
    {!loading && !error && rows.length > 0 && <><ul className="crm-behavior-bars" aria-label="קמפיינים מובילים באתר לפי מבקרים">{leading.map(row =>
      <li key={JSON.stringify([row.utm_source, row.utm_campaign])}><div><span>{row.utm_source} · {row.utm_campaign}</span><b>{row.visitors.toLocaleString('he-IL')}</b></div>
        <meter min="0" max={Math.max(1, leading[0].visitors)} value={row.visitors} aria-label={row.utm_source + ' / ' + row.utm_campaign} /></li>)}</ul>
    <div className="crm-table-scroll"><table>
      <caption className="text-right pb-4">מבקרים ייחודיים לפי מזהה אנונימי; לידים, הרשמות, הזמנות ורכישות לפי רשומה ייחודית. שיעורי ההמרה הם ביחס למבקרים באותו טווח, לא ניתוח עוקבה. עד 500 קמפיינים.</caption>
      <thead><tr>{['מקור', 'קמפיין', 'מבקרים', 'לידים', 'הרשמות', 'התחלות תשלום', 'רכישות', 'הכנסות ₪', 'ליד / מבקר', 'הרשמה / מבקר', 'תשלום / מבקר', 'רכישה / מבקר'].map(label => <th className="p-2 border-b" key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={JSON.stringify([row.utm_source, row.utm_campaign])}>
        {[row.utm_source, row.utm_campaign, row.visitors, row.leads, row.signups, row.checkouts, row.purchases,
          row.revenue.toLocaleString('he-IL', { maximumFractionDigits: 2 }), percent(row.lead_rate), percent(row.signup_rate), percent(row.checkout_rate), percent(row.purchase_rate)]
          .map((value, i) => <td className="p-2 border-b" key={i}>{value}</td>)}
      </tr>)}</tbody>
    </table></div></>}
  </div>;
}
