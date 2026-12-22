import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, AudioLines, BookOpen, Languages, MessageCirclePlus, Square, Timer } from 'lucide-react';
import { legalBasePath } from '../../legalRoutes';
import { useAdminIdentity } from './AdminAuthGate';
import './local-ai.css';

type Turn = { question: string; answer: string; first?: number; note?: string };
const prefix = legalBasePath(location.pathname);
const examples = [
  { Icon: Languages, title: 'תרגום טבעי', prompt: 'איך אומרים באנגלית ״אפשר לחזור אליך עוד מעט?״ בשיחה עם חבר ובשיחה רשמית?' },
  { Icon: BookOpen, title: 'הסבר קצר', prompt: 'מה ההבדל בין hear לבין listen? תן דוגמה קצרה לכל מילה.' },
];

function history(turns: Turn[], question: string) {
  const messages = turns.filter(t => !t.note && t.answer.trim()).slice(-4).flatMap(t => [
    { role: 'user', content: t.question },
    { role: 'assistant', content: t.answer.trim().slice(0, 1200).replace(/[\uD800-\uDBFF]$/, '') },
  ]);
  return [...messages, { role: 'user', content: question }];
}

export function LocalAiPage() {
  const identity = useAdminIdentity();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns]);

  function reset() {
    active.current?.abort();
    active.current = null;
    setTurns([]);
    setBusy(false);
    setDraft('');
    input.current?.focus();
  }

  async function send() {
    const question = draft.trim();
    if (active.current || !question || question.length > 700) return;
    const request = new AbortController();
    active.current = request;
    follow.current = true;
    setDraft('');
    setBusy(true);
    input.current?.focus();
    const update = (turn: Turn) => {
      if (active.current === request) setTurns([...turns, turn]);
    };
    let answer = '';
    let first: number | undefined;
    let failure = 'החיבור למודל נקטע. אפשר לנסות שוב.';
    update({ question, answer });
    const start = performance.now();
    try {
      const response = await fetch(prefix + '/v1/admin/local-ai', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ messages: history(turns, question) }),
      });
      if (active.current !== request) return;
      if (response.status === 401) window.dispatchEvent(new Event('admin-session-expired'));
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/plain')) {
        failure = response.status === 429 ? 'המודל עמוס כרגע. נסו שוב בעוד רגע.'
          : response.status === 403 ? 'אין לחשבון הרשאה להשתמש במודל.'
          : (response.status === 400 || response.status === 422) ? 'ההודעה נדחתה. נסו לקצר אותה.'
          : 'המודל לא זמין כרגע. אפשר לנסות שוב.';
        throw new Error();
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        answer += value;
        if (!answer.trim()) continue;
        first ??= Math.round(performance.now() - start);
        update({ question, answer, first });
      }
      if (!answer.trim()) { failure = 'לא התקבלה תשובה. אפשר לנסות שוב.'; throw new Error(); }
    } catch {
      update({ question, answer, first, note: request.signal.aborted ? 'התשובה נעצרה' : failure });
    } finally {
      if (active.current === request) { active.current = null; setBusy(false); }
    }
  }

  return <main className="local-ai" dir="rtl" lang="he">
    <header><a href={prefix + '/dashboard/crm'}><ArrowRight size={17}/> חזרה לניהול</a></header>
    {identity?.role !== 'owner' ? <p role="alert">הצ׳אט זמין לבעלי החשבון בלבד.</p> : <>
      <div className="lai-bar">
        <div><strong dir="ltr">Qwen3 14B <span>Q4</span></strong><small>מודל מקומי של Speakool</small></div>
        <button type="button" onClick={reset}><MessageCirclePlus size={18}/>שיחה חדשה</button>
      </div>
      <div className="lai-scroll" ref={log} onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
      }}>
        {!turns.length ? <section className="lai-start">
          <AudioLines size={44} aria-hidden="true"/>
          <h1>מה ננסה היום?</h1>
          <p>כתבו הודעה משלכם או בחרו דוגמה לעריכה.</p>
          <div>{examples.map(({ Icon, title, prompt }) => <button key={title} onClick={() => {
            setDraft(prompt); input.current?.focus();
          }}><Icon size={21}/><strong>{title}</strong><span>{prompt}</span></button>)}</div>
        </section> : <div className="lai-thread" role="log" aria-label="שיחה עם המודל">
          {turns.map((turn, index) => <article key={index}>
            <p className="lai-user" dir="auto">{turn.question}</p>
            <div className="lai-meta"><AudioLines size={18}/> Qwen3
              {turn.first !== undefined && <small><Timer size={13}/>תחילת תשובה תוך {turn.first.toLocaleString('he-IL')} מ״ש</small>}
            </div>
            <p dir="auto">{turn.answer || (!turn.note && 'ממתינים לתשובה…')}</p>
            {turn.note && <div className="lai-note" role="status">{turn.note}
              <button onClick={() => { setDraft(turn.question); input.current?.focus(); }}>עריכה ושליחה מחדש</button>
            </div>}
          </article>)}
        </div>}
      </div>
      <footer>
        <form onSubmit={e => { e.preventDefault(); void send(); }}>
          <textarea ref={input} rows={2} maxLength={700} dir="auto" aria-label="הודעה למודל" autoComplete="off"
            placeholder="כתבו הודעה כאן…" value={draft} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }}/>
          <div><span dir="ltr">{draft.length} / 700</span>
            {busy ? <button type="button" onClick={() => active.current?.abort()}><Square size={13} fill="currentColor"/>עצירה</button>
              : <button type="submit" disabled={!draft.trim()}><ArrowUp size={17}/>שליחה</button>}
          </div>
        </form>
        <small>השיחה זמנית ותימחק ברענון הדף. המודל מקבל עד ארבעה סבבים קודמים.</small>
      </footer>
    </>}
  </main>;
}
