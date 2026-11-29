import { useEffect, useState, type ReactNode } from 'react';
import { AdCampaignsPanel } from './AdCampaignsPanel';
import { WebAttributionReport } from './AnalyticsView';
import { ReturningPractice } from './CrmPractice';
import './crm-behavior.css';

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Channel = '' | 'phone' | 'web' | 'unknown';
type Filters = { start: string; end: string; channel: Channel; source: string; campaign: string };
type Metrics = { leads: number; calls: number; learners: number; minutes: number; checkouts: number; buyers: number; revenue: number };
type Count = { label: string; count: number };
type Section = 'overview' | 'ivr' | 'site' | 'ads' | 'returning';
type Report = {
  totals: Metrics;
  days: (Metrics & { date: string })[];
  channels: (Metrics & { channel: Exclude<Channel, ''> })[];
  funnel: { lesson: number; checkout: number; payment: number };
  facets: { sources: string[]; campaigns: string[] };
  customers: { id: string; name: string }[];
  cohorts: { week: string; size: number; eligible7: number; returned7: number; eligible30: number; returned30: number }[];
  previous: { start: string; end: string; totals: Metrics; phone: Metrics };
  heatmap: number[][];
  breakdown: { sources: Count[]; campaigns: Count[] };
  ivr: { calls: number; packages: number; repeatCallers: number; repeatAdCallers: number; repeatCallbacks: number | null;
    menus: Count[]; extensions: Count[]; choices: Count[]; paths: Count[] };
};
const channelLabels = { '': 'כל הערוצים', phone: 'טלפון', web: 'אתר', unknown: 'לא ידוע' };
const sections: Record<Section, string> = { overview: 'סקירה', ivr: 'מסלולי טלפון', site: 'אתר', ads: 'פרסומות', returning: 'תרגול והתמדה' };
const routeLabels: Record<string, string> = {
  main: 'תפריט ראשי', options: 'אפשרויות', school: 'בית הספר', translator: 'תרגום', 'start-translation': 'תחילת תרגום',
  languages: 'בחירת שפה', sales: 'חבילות ותשלום', quota: 'מכסת שימוש', mode: 'מצב לימוד', teachers: 'בחירת מורה',
  bots: 'בחירת בוט', service: 'שירות לקוחות', ad: 'כניסה מפרסומת', basic: 'מסלול בסיסי', advanced: 'מסלול מתקדם',
  'sales-offer': 'הצעת מכירה',
};
const weekdays = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const num = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 });
const ils = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS' });
const labelDay = (date: string) => date.slice(8) + '/' + date.slice(5, 7);
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const dateLimit = (date: string, offset: number) =>
  date ? new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10) : undefined;
const defaults = (): Filters => ({ start: day(-29), end: day(0), channel: '', source: '', campaign: '' });
const rate = (count: number, total: number) => total ? num.format(count / total * 100) + '%' : '—';
const routeLabel = (route: string) => Object.hasOwn(routeLabels, route) ? routeLabels[route] : route;
const asBars = (rows: Count[]) => rows.map(({ label, count }): [string, number] => [label, count]);

function change(now: number, before: number) {
  if (now === before) return 'ללא שינוי';
  if (!before) return 'לא נרשם בתקופה הקודמת';
  const percent = (now - before) / before * 100;
  return (percent > 0 ? 'עלייה של ' : 'ירידה של ') + num.format(Math.abs(percent)) + '%';
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="crm-table-panel crm-behavior-panel"><h2 className="crm-panel-title">{title}</h2>{children}</section>;
}

function Trend({ rows }: { rows: Report['days'] }) {
  const max = Math.max(1, ...rows.map(row => row.calls));
  const x = (i: number) => rows.length === 1 ? 300 : 24 + 552 * i / (rows.length - 1);
  const y = (value: number) => 152 - 128 * value / max;
  return <><svg className="crm-behavior-trend" viewBox="0 0 600 170" role="img" aria-label="שיחות לימוד לפי יום">
    {[0, .5, 1].map(r => <line key={r} x1="24" x2="576" y1={y(max*r)} y2={y(max*r)} stroke="#dbe5e8" />)}
    <polygon points={x(0) + ',152 ' + rows.map((r,i) => x(i) + ',' + y(r.calls)).join(' ') + ' ' + x(rows.length-1) + ',152'} fill="#d9f4ec" />
    <polyline points={rows.map((r,i) => x(i) + ',' + y(r.calls)).join(' ')} fill="none" stroke="#147c6d" strokeWidth="3" />
    <polyline points={rows.map((r,i) => x(i) + ',' + y(r.learners)).join(' ')} fill="none" stroke="#6154ba" strokeWidth="2" strokeDasharray="6 4" />
    {rows.map((row,i) => <circle key={row.date} cx={x(i)} cy={y(row.calls)} r="3" fill="#147c6d"><title>{labelDay(row.date)}: {row.calls}</title></circle>)}
  </svg><div className="crm-behavior-axis" dir="ltr"><span>{labelDay(rows[0].date)}</span><span>{labelDay(rows.at(-1)!.date)}</span></div>
  <p className="crm-behavior-legend"><span>● שיחות</span><span>┄ לקוחות שלמדו</span></p>
  <details><summary>נתונים יומיים</summary><table><thead><tr><th>תאריך</th><th>שיחות</th><th>דקות</th><th>הכנסה</th></tr></thead><tbody>
    {rows.map(r => <tr key={r.date}><td>{r.date}</td><td>{r.calls}</td><td>{num.format(r.minutes)}</td><td>{ils.format(r.revenue)}</td></tr>)}
  </tbody></table></details></>;
}

function Bars({ rows }: { rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map(([,v]) => v));
  return rows.length ? <ul className="crm-behavior-bars">{rows.map(([label, value], i) => <li key={i}><div><bdi dir={label.startsWith('/') ? 'ltr' : 'auto'}>{label}</bdi><strong>{num.format(value)}</strong></div>
    <svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="8" fill="#e7eeee" />
      <rect x={100 - 100 * value / max} width={100 * value / max} height="8" fill="#147c6d" /></svg></li>)}</ul> : <p className="crm-muted">לא נמצאו נתונים בטווח ובמסננים שנבחרו.</p>;
}

function Heatmap({ rows }: { rows: number[][] }) {
  const max = Math.max(0, ...rows.flat());
  if (!max) return <p className="crm-muted">אין שיחות לימוד למפת החום בטווח שנבחר.</p>;
  return <div className="crm-heat-scroll"><table className="crm-heat" dir="ltr">
    <caption>ככל שהתא כהה יותר, נערכו בו יותר שיחות</caption>
    <thead><tr><th scope="col">יום</th>{rows[0].map((_, hour) => <th key={hour} scope="col" aria-label={hour + ':00'}>{hour % 3 === 0 ? hour : ''}</th>)}</tr></thead>
    <tbody>{rows.map((hours, day) => <tr key={day}><th scope="row">{weekdays[day]}</th>{hours.map((n, hour) => <td key={hour}
      title={weekdays[day] + ' ' + hour + ':00 — ' + n + ' שיחות'} aria-label={weekdays[day] + ' ' + hour + ':00 — ' + n + ' שיחות'}
      style={{ backgroundColor: n ? 'rgb(11 124 106 / ' + (.2 + .8 * n / max) + ')' : undefined }} />)}</tr>)}</tbody>
  </table></div>;
}

function Retention({ rows }: { rows: Report['cohorts'] }) {
  return <Panel title="חזרה לתרגול לפי שבוע התחלה">
    <p className="crm-muted">עוקבה מתחילה ביום הראשון עם 2 דקות תרגול לפחות (שעון ישראל). חזרה היא יום נוסף כזה בכל ערוץ. נספרים רק לקוחות שחלון המעקב שלהם הושלם.</p>
    {rows.length ? <div className="crm-table-scroll"><table><thead><tr><th>שבוע התחלה</th><th>לקוחות</th><th>חזרו בתוך 7 ימים</th><th>חזרו בתוך 30 יום</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.week}><td>{r.week}</td><td>{r.size}</td>
        <td>{rate(r.returned7, r.eligible7)} {r.eligible7 > 0 && <><small>({r.returned7}/{r.eligible7})</small><meter min="0" max={r.eligible7} value={r.returned7} aria-label="חזרה בתוך 7 ימים" /></>}</td>
        <td>{rate(r.returned30, r.eligible30)} {r.eligible30 > 0 && <><small>({r.returned30}/{r.eligible30})</small><meter min="0" max={r.eligible30} value={r.returned30} aria-label="חזרה בתוך 30 יום" /></>}</td></tr>)}
    </tbody></table></div> : <p>אין עוקבות במסננים שנבחרו.</p>}
  </Panel>;
}

function PhoneActivity({ ivr }: { ivr: Report['ivr'] }) {
  return <>
    <Panel title="מה עושים המתקשרים?">
      <div className="crm-ivr-totals">{([
        ['שיחות עם פעילות IVR', ivr.calls], ['שיחות שנכנסו לתפריט חבילות', ivr.packages],
        ['לקוחות שהתקשרו שוב בטווח', ivr.repeatCallers], ['מתקשרים חוזרים מפרסומת', ivr.repeatAdCallers],
        ['מספרים שביקשו שיחה חוזרת יותר מפעם אחת', ivr.repeatCallbacks],
      ] as const).map(([label, n]) => <div key={label}><strong>{n === null ? 'לא נמדד במסנן' : num.format(n)}</strong><span>{label}</span></div>)}</div>
      <p className="crm-muted">כניסה לתפריט חבילות אינה מעידה שהמתקשר שמע מחיר. אותות חזרה נספרים בנפרד ועשויים לחפוף. חזרה מפרסומת כוללת גם סיווג ״מתקשר חוזר״ שתועד בזמן החיוג.</p>
    </Panel>
    <Panel title="מפת מסלולי טלפון · הצעד האחרון שתועד">
      <p className="crm-muted">מוצגים עד 8 צעדים ראשונים שתועדו בטווח; תפריט שחזר ברצף מוצג פעם אחת. סוף המסלול המוצג אינו מציין נקודת ניתוק.</p>
      {ivr.paths.length ? <ol className="crm-ivr-paths">{ivr.paths.map(path => <li key={path.label}>
        <ol>{path.label.split(' → ').map((route, i) => <li key={i}>{i > 0 && <span aria-hidden="true">←</span>}<b>{routeLabel(route)}</b></li>)}</ol>
        <strong>{num.format(path.count)} שיחות</strong>
      </li>)}</ol> : <p className="crm-muted">לא נמדדו מסלולים בטווח ובמסננים שנבחרו.</p>}
    </Panel>
    <div className="crm-analytics-grid">
      <Panel title="כניסות לתפריטים"><Bars rows={asBars(ivr.menus).map(([key,n]) => [routeLabel(key),n])} /></Panel>
      <Panel title="שיחות לפי שלוחה"><Bars rows={asBars(ivr.extensions).map(([key,n]) => [key || 'לא נמדדה שלוחה',n])} /><p className="crm-muted">בנתונים היסטוריים שבהם נשמר רק שם התפריט, השלוחה אינה נמדדת.</p></Panel>
    </div>
    <Panel title="מקשים שנבחרו בתפריט"><Bars rows={ivr.choices.map(({label,count}) => {
      const [route, key, digit] = label.split(':');
      const context = ({ isaacPackage: ' בבחירת חבילה', isaacPayConfirm: ' באישור תשלום', isaacBotChoice: ' בבחירת בוט' } as Record<string,string>)[key] ?? '';
      return [routeLabel(route) + ' · מקש ' + digit + context, count];
    })} /></Panel>
  </>;
}

export function CrmBehaviorPanel({ request, base, owner, legacySection }: {
  request: Request; base: string; owner: boolean; legacySection?: Section;
}) {
  const [section, setSection] = useState<Section>(legacySection ?? 'overview');
  useEffect(() => { setSection(legacySection ?? 'overview'); }, [legacySection]);
  const [draft, setDraft] = useState(defaults), [filters, setFilters] = useState(defaults);
  const [data, setData] = useState<Report | null>(null), [facets, setFacets] = useState<Report['facets']>({ sources: [], campaigns: [] });
  const [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void request<Report>('/v1/admin/crm/analytics?' + new URLSearchParams({ report: 'behavior', detail: 'unified', ...filters }), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setData(result); setFacets(result.facets); } })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, request]);
  const set = (key: keyof Filters, value: string) => setDraft(prev => ({ ...prev, [key]: value }));
  const phone = data?.channels.find(r => r.channel === 'phone');
  const phoneDelta = phone && data ? change(phone.calls, data.previous.phone.calls) : '';
  return <section dir="rtl" className="crm-behavior">
    <header className="crm-analytics-hero"><div className="crm-eyebrow">מרכז העבודה / ניהול וצמיחה</div><h1>אנליטיקה ופעילות</h1>
      <p>מה מביא לקוחות, מה הם עושים בטלפון ובאתר, והיכן המסע נעצר.</p></header>
    <form className="crm-behavior-filters" onSubmit={e => { e.preventDefault(); setFilters({ ...draft }); }}>
      <label>מתאריך <input type="date" value={draft.start} min={dateLimit(draft.end, -92)} max={draft.end} required onChange={e => set('start', e.target.value)} /></label>
      <label>עד תאריך <input type="date" value={draft.end} min={draft.start} max={dateLimit(draft.start, 92)} required onChange={e => set('end', e.target.value)} /></label>
      <label>ערוץ פעילות <select value={draft.channel} onChange={e => set('channel', e.target.value)}>
        {Object.entries(channelLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>מקור <input value={draft.source} list="behavior-sources" maxLength={200} onChange={e => set('source', e.target.value)} /></label>
      <datalist id="behavior-sources">{facets.sources.map(v => <option key={v} value={v} />)}</datalist>
      <label>קמפיין <input value={draft.campaign} list="behavior-campaigns" maxLength={200} onChange={e => set('campaign', e.target.value)} /></label>
      <datalist id="behavior-campaigns">{facets.campaigns.map(v => <option key={v} value={v} />)}</datalist>
      <button className="crm-primary" type="submit" disabled={loading}>הצגת נתונים</button>
    </form>
    <p className="crm-muted crm-analytics-scope">טווח של עד 93 ימים (UTC). מקור וקמפיין נמדדים לפי הנתונים הזמינים בכל דוח.</p>
    <nav className="crm-analytics-nav" aria-label="חלקי דוח האנליטיקה">{(Object.entries(sections) as [Section,string][]).map(([key,label]) =>
      <button key={key} type="button" aria-pressed={key === section} onClick={() => setSection(key)}>{label}</button>)}</nav>
    {loading && <p role="status">טוענים נתונים…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && data && section === 'overview' && <>
      <div className="crm-behavior-kpis">{([
        ['שיחות לימוד', 'calls'], ['לקוחות שלמדו', 'learners'], ['לידים שנוצרו', 'leads'], ['דקות תרגול', 'minutes'], ['הכנסה מאומתת', 'revenue'],
      ] as const).map(([label,key]) => <div key={key}><span>{label}</span><strong>{(key === 'revenue' ? ils : num).format(data.totals[key])}</strong>
        <small>{change(data.totals[key], data.previous.totals[key])}</small></div>)}</div>
      <div className="crm-analytics-insight"><div><h2>מה השתנה?</h2><small>לעומת תקופה קודמת באותו אורך · <bdi>{data.previous.start} – {data.previous.end}</bdi></small></div>
        <ul>
          {(!filters.channel || filters.channel === 'phone') && <li>שיחות לימוד בטלפון: <strong>{num.format(phone?.calls ?? 0)}</strong> · {phoneDelta}.</li>}
          {data.funnel.lesson > 0 && <li><strong>{rate(data.funnel.lesson - data.funnel.checkout, data.funnel.lesson)}</strong> מהלקוחות שלמדו לא פתחו תשלום לאחר השיעור בטווח.</li>}
          {data.totals.calls > 0 && <li>שיחת לימוד נמשכה <strong>{num.format(data.totals.minutes / data.totals.calls)} דקות</strong> בממוצע.</li>}
          {!data.totals.calls && <li>לא נמצאו שיחות לימוד בטווח ובמסננים שנבחרו.</li>}
        </ul>
      </div>
      <div className="crm-analytics-grid">
        <Panel title="מגמת לימוד יומית"><Trend rows={data.days} /></Panel>
        <Panel title="שיחות לפי ערוץ"><Bars rows={data.channels.filter(r => !filters.channel || filters.channel === r.channel).map(r => [channelLabels[r.channel], r.calls])} /></Panel>
      </div>
      <div className="crm-analytics-grid">
        <Panel title="משפך לקוחות">
          <p className="crm-muted">לקוחות שעברו את השלבים לפי הסדר בטווח ובמסננים שנבחרו.</p>
          <Bars rows={[[ 'שיחת לימוד', data.funnel.lesson ], [ 'פתיחת תשלום', data.funnel.checkout ], [ 'תשלום מאומת', data.funnel.payment ]]} />
          <ul>
            <li>לא פתחו תשלום אחרי השיחה: {data.funnel.lesson - data.funnel.checkout} ({rate(data.funnel.lesson - data.funnel.checkout, data.funnel.lesson)})</li>
            <li>לא נמדד תשלום מאומת אחרי הפתיחה: {data.funnel.checkout - data.funnel.payment} ({rate(data.funnel.checkout - data.funnel.payment, data.funnel.checkout)})</li>
          </ul>
        </Panel>
        <Panel title="מפת חום · שיחות לימוד לפי יום ושעה"><p className="crm-muted">שעת התחלת השיחה לפי שעון ישראל.</p><Heatmap rows={data.heatmap} /></Panel>
      </div>
      <div className="crm-analytics-grid">
        <Panel title="מקורות מובילים · שיחות לימוד"><Bars rows={asBars(data.breakdown.sources)} /></Panel>
        <Panel title="קמפיינים מובילים · שיחות לימוד"><Bars rows={asBars(data.breakdown.campaigns)} /></Panel>
      </div>
      <Panel title="צירי זמן אחרונים">
        <p className="crm-muted">הערוץ הוא ערוץ האירוע, לא מקור הגיוס. קמפיין נספר רק כשיש שיוך לנתון עצמו.</p>
        {data.customers.length > 0 && <ul>{data.customers.map(c => <li key={c.id}><a href={base + '/' + encodeURIComponent(c.id) + '?tab=journey'}>{c.name} — ציר זמן</a></li>)}</ul>}
      </Panel>
    </>}
    {!loading && !error && data && section === 'ivr' && (filters.channel && filters.channel !== 'phone'
      ? <Panel title="מסלולי טלפון"><p>בחרו בערוץ ״טלפון״ או ״כל הערוצים״ כדי להציג פעילות IVR.</p></Panel> : <PhoneActivity ivr={data.ivr} />)}
    {section === 'site' && <Panel title="משפך וייחוס באתר">{filters.channel && filters.channel !== 'web'
      ? <p>בחרו בערוץ ״אתר״ או ״כל הערוצים״ כדי להציג את משפך האתר.</p>
      : <WebAttributionReport request={request} {...filters} />}</Panel>}
    {section === 'ads' && <Panel title="פרסומות בטלפון"><p className="crm-muted">דוח מצטבר ומשימות המשך פתוחות · לא מושפע ממסנני הדוח.</p><AdCampaignsPanel request={request} /></Panel>}
    {section === 'returning' && <>
      {!loading && !error && data && <Retention rows={data.cohorts} />}
      <Panel title="תמונת מצב עדכנית · לקוחות חוזרים"><p className="crm-muted">תרגול, תזכורות ומכסות עדכניים · לא מושפע ממסנני הדוח.</p>
        <ReturningPractice request={request} owner={owner} base={base} /></Panel>
    </>}
  </section>;
}
