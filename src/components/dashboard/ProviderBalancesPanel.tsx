import { useEffect, useState } from 'react';
import { openRouterKeyBalance, type ProviderBalance, type ProviderBalanceReport, type ProviderId } from './providerBalanceData';

const labels: Record<ProviderId, string> = {
  openrouter: 'OpenRouter', gemini: 'Gemini / AI Studio — מפתח ברירת מחדל',
  'gemini-paid': 'Gemini / AI Studio — מפתח תלמידים משלמים',
  'gemini-unclassified': 'Gemini / AI Studio — שימוש ללא שיוך למפתח',
  'google-tts': 'Google Cloud TTS', inworld: 'Inworld', soniox: 'Soniox',
  'workers-ai': 'Cloudflare Workers AI', technoline: 'טכנוליין / ימות — שיגור הודעות', nedarim: 'נדרים פלוס',
};
const accounts = { billing: 'חשבון חיוב', worker: 'מפתח השרת', 'school-voice': 'מפתח מורה אנגלית', shared: 'מפתח משותף לשרת ולמורה אנגלית', yiddish: 'שלוחה 5 — יידיש' };
const resetLabels: Record<string, string> = { daily: 'יומית', weekly: 'שבועית', monthly: 'חודשית' };
const usd = (value: number) => value.toLocaleString('he-IL', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const number = (value: number) => value.toLocaleString('he-IL', { maximumFractionDigits: 2 });
const date = (iso: string) => new Date(iso).toLocaleDateString('he-IL', { timeZone: 'UTC' });

function balanceText(row: ProviderBalance) {
  const manual = row.manualBalance;
  if (manual) return <>{manual.balance === null
    ? <><b>{usd(manual.topups)}</b> בהפקדות · יתרת פתיחה אינה ידועה</>
    : <b>{usd(manual.balance)}</b>}
    <br /><small>רישום ידני · {date(manual.updatedAt)} · ללא ניכוי שימוש</small></>;
  switch (row.status) {
    case 'account-balance': return <b>{usd(row.balance!)}</b>;
    case 'invoiced': return 'חיוב לפי שימוש, ללא יתרה בתשלום מראש';
    case 'key-limit': return <><b>{usd(row.balance!)}</b> זמינים מתוך {usd(row.keyLimit!)}{row.keyReset && <> · מכסה {resetLabels[row.keyReset]}</>}</>;
    case 'no-key-limit': return 'לא הוגדרה מכסה למפתח';
    case 'no-api': return 'אין API ליתרה';
    case 'permission-required': return 'API ליתרה דורש מפתח ארגוני';
    case 'unavailable': return row.keyLimit != null ? `מכסת מפתח: ${usd(row.keyLimit)} · היתרה לא זמינה` : 'נתוני יתרה אינם זמינים';
  }
}

function usageText(row: ProviderBalance) {
  const usage = row.usage;
  if (!usage) return row.keyUsage === undefined ? 'אין נתונים' : `${usd(row.keyUsage)} שימוש מצטבר במפתח`;
  switch (usage.kind) {
    case 'provider-usd': return `${usd(usage.amount)} לפי נתוני הספק · ${usd(usage.amount / 7)} ליום בממוצע`;
    case 'estimated-usd': return `${usd(usage.amount)} · אומדן משיחות שתועדו`;
    case 'openrouter-week-usd': return <>{usd(usage.amount)} מתחילת שבוע UTC{row.keyUsage !== undefined && <><br />{usd(row.keyUsage)} מצטבר במפתח</>}</>;
    case 'characters': return `${number(usage.amount)} תווי הקראה`;
    case 'campaign-units': return `${number(usage.amount)} יחידות שנוצלו בקמפיינים של התקופה`;
    case 'collections-ils': return `${usage.amount.toLocaleString('he-IL', { style: 'currency', currency: 'ILS' })} תקבולים מאומתים, לא יתרה`;
  }
}

async function yiddishKeyBalance(signal: AbortSignal) {
  try {
    const response = await fetch('/dashboard/pilot-888/channels/yiddish/model-status', {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
    });
    if (!response.ok) return;
    const data = await response.json();
    if (data?.status === 200) return openRouterKeyBalance(data, 'yiddish', Date.now());
  } catch {
    return;
  }
}

export function ProviderBalancesPanel({ request }: { request: <T>(path: string, init?: RequestInit) => Promise<T> }) {
  const [report, setReport] = useState<ProviderBalanceReport | null>(null);
  const [yiddish, setYiddish] = useState<ProviderBalance>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(false); setYiddish(undefined);
    void yiddishKeyBalance(controller.signal).then(row => { if (!controller.signal.aborted) setYiddish(row); });
    void request<ProviderBalanceReport>('/v1/admin/crm/provider-balances', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setReport(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request, revision]);
  return <section>
    <div className="crm-title-row"><div><h1>יתרות ספקים ותחזית</h1>
      <p className="crm-muted">אומדני שימוש אינם חשבונית. תחזית מוצגת רק כשאפשר להשוות את היתרה לקצב השימוש שלה.</p>
    </div><button className="crm-button" disabled={loading} onClick={() => setRevision(value => value + 1)}>רענון</button></div>
    {loading && <p role="status">טוענים יתרות ספקים…</p>}
    {error && <p className="crm-error" role="alert">לא ניתן לטעון יתרות ספקים. אפשר לנסות שוב.</p>}
    {report && <>
      <p className="crm-muted">נתוני שימוש: מ־{date(report.windowStart)} עד {date(report.windowEnd)} (לא כולל, UTC), אלא אם צוין אחרת. עדכון: {new Date(report.generatedAt).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })}.</p>
      <p className="crm-muted">OpenRouter: מכסת המפתח היא של המפתח בלבד, לא של החשבון. יתרת החשבון דורשת מפתח ניהול. נתוני שלוחה 5 מתקבלים בנפרד ממעבדת הקול.</p>
      <div className="crm-table-panel crm-table-scroll"><table>
        <thead><tr><th scope="col">ספק / חשבון</th><th scope="col">יתרה / מכסה</th><th scope="col">שימוש / תקבולים</th><th scope="col">צפי למיצוי</th></tr></thead>
        <tbody>{report.items.map(entry => entry.account === 'yiddish' && yiddish ? yiddish : entry).map(row => <tr key={row.id + ':' + (row.account ?? '')}>
          <th scope="row">{labels[row.id]}{row.account && <><br /><small>{accounts[row.account]}</small></>}</th>
          <td>{balanceText(row)}</td><td>{usageText(row)}</td>
          <td>{row.daysLeft === null ? 'אין צפי זמין' : row.daysLeft === 0 ? row.status === 'account-balance' ? 'היתרה מוצתה' : 'המכסה מוצתה' : row.daysLeft < 1 ? 'פחות מיום' : `כ־${number(row.daysLeft)} ימים`}{row.forecastExcludesByok && <><br /><small>לפי קצב קרדיט OpenRouter בלבד; שימוש ב־BYOK עשוי לקצר את הצפי</small></>}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
