import { useEffect, useState, type ReactNode } from 'react';
import './crm-behavior.css';

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Channel = '' | 'phone' | 'web' | 'unknown';
type Filters = { start: string; end: string; channel: Channel; source: string; campaign: string };
type Metrics = { leads: number; calls: number; learners: number; minutes: number; checkouts: number; buyers: number; revenue: number };
type Report = {
  totals: Metrics;
  days: (Metrics & { date: string })[];
  channels: (Metrics & { channel: Exclude<Channel, ''> })[];
  funnel: { lesson: number; checkout: number; payment: number };
  facets: { sources: string[]; campaigns: string[] };
  customers: { id: string; name: string }[];
};
const channelLabels = { '': 'כל הערוצים', phone: 'טלפון', web: 'אתר', unknown: 'לא ידוע' };
const num = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 });
const ils = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS' });
const labelDay = (date: string) => date.slice(8) + '/' + date.slice(5, 7);
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const defaults = (): Filters => ({ start: day(-29), end: day(0), channel: '', source: '', campaign: '' });

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="crm-table-panel crm-behavior-panel"><h2 className="crm-panel-title">{title}</h2>{children}</section>;
}

function Trend({ rows }: { rows: Report['days'] }) {
  const max = Math.max(1, ...rows.map(row => row.calls));
  const x = (i: number) => rows.length === 1 ? 300 : 24 + 552 * i / (rows.length - 1);
  const y = (value: number) => 152 - 128 * value / max;
  return <><svg className="crm-behavior-trend" viewBox="0 0 600 170" role="img" aria-label="שיחות לימוד לפי יום">
    {[0, .5, 1].map(r => <line key={r} x1="24" x2="576" y1={y(max*r)} y2={y(max*r)} stroke="#dbe5e8" />)}
    <polyline points={rows.map((r,i) => x(i) + ',' + y(r.calls)).join(' ')} fill="none" stroke="#147c6d" strokeWidth="3" />
    {rows.map((row,i) => <circle key={row.date} cx={x(i)} cy={y(row.calls)} r="3" fill="#147c6d"><title>{labelDay(row.date)}: {row.calls}</title></circle>)}
  </svg><div className="crm-behavior-axis" dir="ltr"><span>{labelDay(rows[0].date)}</span><span>{labelDay(rows.at(-1)!.date)}</span></div>
  <details><summary>נתונים יומיים</summary><table><thead><tr><th>תאריך</th><th>שיחות</th><th>דקות</th><th>הכנסה</th></tr></thead><tbody>
    {rows.map(r => <tr key={r.date}><td>{r.date}</td><td>{r.calls}</td><td>{num.format(r.minutes)}</td><td>{ils.format(r.revenue)}</td></tr>)}
  </tbody></table></details></>;
}

function Bars({ rows }: { rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map(([,v]) => v));
  return <ul className="crm-behavior-bars">{rows.map(([label, value]) => <li key={label}><div><span>{label}</span><strong>{num.format(value)}</strong></div>
    <svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="8" fill="#e7eeee" />
      <rect x={100 - 100 * value / max} width={100 * value / max} height="8" fill="#147c6d" /></svg></li>)}</ul>;
}

export function CrmBehaviorPanel({ request, base }: { request: Request; base: string }) {
  const [draft, setDraft] = useState(defaults), [filters, setFilters] = useState(defaults);
  const [data, setData] = useState<Report | null>(null), [facets, setFacets] = useState<Report['facets']>({ sources: [], campaigns: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void request<Report>('/v1/admin/crm/analytics?' + new URLSearchParams({ report: 'behavior', ...filters }), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setData(result); setFacets(result.facets); } })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, request]);
  const set = (key: keyof Filters, value: string) => setDraft(prev => ({ ...prev, [key]: value }));
  return <section dir="rtl" className="crm-behavior">
    <header><h1>אנליטיקת לקוחות</h1><p className="crm-muted">שיחות, שימוש והמרות בבית הספר · טווח של עד 93 ימים, לפי UTC</p></header>
    <form className="crm-behavior-filters" onSubmit={e => { e.preventDefault(); setFilters({ ...draft }); }}>
      <label>מתאריך <input type="date" value={draft.start} max={draft.end} required onChange={e => set('start', e.target.value)} /></label>
      <label>עד תאריך <input type="date" value={draft.end} min={draft.start} required onChange={e => set('end', e.target.value)} /></label>
      <label>ערוץ פעילות <select value={draft.channel} onChange={e => set('channel', e.target.value)}>
        {Object.entries(channelLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>מקור <input value={draft.source} list="behavior-sources" maxLength={200} onChange={e => set('source', e.target.value)} /></label>
      <datalist id="behavior-sources">{facets.sources.map(v => <option key={v} value={v} />)}</datalist>
      <label>קמפיין <input value={draft.campaign} list="behavior-campaigns" maxLength={200} onChange={e => set('campaign', e.target.value)} /></label>
      <datalist id="behavior-campaigns">{facets.campaigns.map(v => <option key={v} value={v} />)}</datalist>
      <button className="crm-button" type="submit" disabled={loading}>הצגת נתונים</button>
    </form>
    {loading && <p role="status">טוענים נתונים…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && data && <>
      <div className="crm-behavior-kpis">{([
        ['לקוחות שלמדו', num.format(data.totals.learners)], ['שיחות לימוד', num.format(data.totals.calls)],
        ['דקות תרגול', num.format(data.totals.minutes)], ['הכנסה מאומתת', ils.format(data.totals.revenue)],
      ]).map(([label,value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
      <Panel title="מגמת שיחות יומית"><Trend rows={data.days} /></Panel>
      <div className="crm-analytics-grid">
        <Panel title="שיחות לפי ערוץ"><Bars rows={data.channels.filter(r => !filters.channel || filters.channel === r.channel).map(r => [channelLabels[r.channel], r.calls])} /></Panel>
        <Panel title="משפך לקוחות">
          <p className="crm-muted">לקוחות שעברו את השלבים לפי הסדר בטווח ובמסננים שנבחרו.</p>
          <Bars rows={[[ 'שיחת לימוד', data.funnel.lesson ], [ 'פתיחת תשלום', data.funnel.checkout ], [ 'תשלום מאומת', data.funnel.payment ]]} />
        </Panel>
      </div>
      <Panel title="תובנות ומסלולי לקוח">
        <p>{data.totals.calls ? `משך שיחה ממוצע: ${num.format(data.totals.minutes / data.totals.calls)} דקות.` : 'לא נמצאו שיחות במסננים שנבחרו.'} {data.funnel.lesson > 0 && `${num.format(data.funnel.payment / data.funnel.lesson * 100)}% מהלומדים השלימו את שלושת השלבים בטווח.`}</p>
        <p className="crm-muted">הערוץ הוא ערוץ האירוע, לא מקור הגיוס. קמפיין נספר רק כשיש שיוך לנתון עצמו.</p>
        {data.customers.length > 0 && <ul>{data.customers.map(c => <li key={c.id}><a href={base + '/' + encodeURIComponent(c.id) + '?tab=journey'}>{c.name} — ציר זמן</a></li>)}</ul>}
      </Panel>
    </>}
  </section>;
}
