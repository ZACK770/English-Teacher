import { useState } from 'react';

type Result = {
  checked_at: string; input: number; invalid: number; duplicates: number;
  suppressed: number; eligible: number; phones: string[];
};

export function CampaignPreflightPanel({ request }: {
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
}) {
  const [text, setText] = useState(''), [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function check(download = false) {
    setBusy(true); setResult(null); setError('');
    try {
      const next = await request<Result>('/v1/admin/crm/campaign-preflight', { method: 'POST', body: JSON.stringify({ text }) });
      setResult(next);
      // Always recheck on download, even if the pasted list has not changed.
      if (download && next.phones.length) {
        const url = URL.createObjectURL(new Blob([next.phones.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url; a.download = 'speakcall-marketing-filtered.txt'; document.body.append(a); a.click(); a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="crm-behavior" dir="rtl">
    <header className="crm-analytics-hero">
      <div className="crm-eyebrow">ניהול וצמיחה / הכנה להפצה</div>
      <h1>בדיקת רשימת תפוצה</h1>
      <p>יש להדביק מספרים לפני כל העלאה לקמפיין חיצוני. נבדוק מי ביקש להסיר את עצמו, ננקה כפילויות ומספרים לא תקינים, ונפיק רק מספרים שלא נחסמו.</p>
    </header>
    <form className="crm-web-report" onSubmit={e => { e.preventDefault(); void check(); }}>
      <label htmlFor="campaign-phones" className="block font-bold">טלפונים בלבד (עד 10,000 בכל בדיקה)</label>
      <p className="crm-muted">מספר אחד בכל שורה, או הפרדה בפסיק. לא להדביק שמות, כותרות או נתונים אחרים.</p>
      <textarea id="campaign-phones" dir="ltr" rows={10} maxLength={250000} required disabled={busy} value={text}
        placeholder={'0501234567\n+972501234568'} className="w-full rounded-lg border border-slate-300 p-3 font-mono"
        onChange={e => { setText(e.target.value); setResult(null); setError(''); }} />
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="submit" className="crm-primary" disabled={busy || !text.trim()}>{busy ? 'בודקים…' : 'בדיקת הרשימה'}</button>
        <button type="button" className="crm-button" disabled={busy || !result?.eligible} onClick={() => void check(true)}>בדיקה חוזרת והורדת רשימה מסוננת</button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status" className="crm-web-report">
      <div className="crm-behavior-kpis">
        {([['רשומות שהוזנו', result.input], ['לא נמצאה בקשת הסרה', result.eligible], ['בקשות הסרה', result.suppressed], ['כפילויות', result.duplicates], ['מספרים לא תקינים', result.invalid]] as const).map(([label, value]) =>
        <div key={label}><span>{label}</span><strong>{value.toLocaleString('he-IL')}</strong></div>)}
      </div>
      <p className="crm-muted">נבדק {new Date(result.checked_at).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })}. {result.eligible === 0 ? 'אין מספרים לייצוא.' : 'הקובץ כולל מספר אחד בכל שורה, ללא מספרים שנחסמו.'}</p>
    </div>}
    <p className="crm-muted">הבדיקה אינה שולחת קמפיין ואינה אישור להסכמת שיווק. יש לטעון רק את הקובץ המסונן סמוך להפצה, ולוודא שמקש ההסרה בקמפיין מחובר ותקין. בדיקה חוזרת נדרשת לכל קמפיין.</p>
  </section>;
}
