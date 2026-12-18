export type CallEngineDetails = {
  engine: 'cascade' | 'gemini_live' | 'unknown';
  stt_provider?: 'microsoft';
  tts_provider: 'google_standard' | 'inworld' | null;
  ai_cost_usd: number;
  cost_basis: string;
  ai_cost_breakdown_usd: { stt_estimated_usd: number | null; stt_reported_usd?: number | null; llm_reported_usd: number | null; tts_estimated_usd: number | null } | null;
};

const tts = (call: CallEngineDetails) => call.tts_provider === 'google_standard' ? 'Google Standard' : call.tts_provider === 'inworld' ? 'Inworld' : null;
const usd = (v: number) => v > 0 && v < 0.00001 ? '<$0.00001' : '$' + v.toFixed(5);

export function CrmCallMix({ call }: { call: CallEngineDetails }) {
  if (call.engine === 'cascade') return <div><b>Cascade</b><br /><small>תמלול: {call.stt_provider === 'microsoft' ? 'Microsoft MAI' : 'Soniox'} · מודל: OpenRouter · הקראה: {tts(call) ?? 'ספק לא ידוע'}</small></div>;
  if (call.engine === 'gemini_live') return <b>Gemini Live</b>;
  return <span className="crm-muted">תמהיל לא ידוע</span>;
}

export function CrmAiCostDetails({ call }: { call: CallEngineDetails }) {
  const breakdown = call.ai_cost_breakdown_usd;
  const components: ReadonlyArray<readonly [string, number | null | undefined, string?]> = [
    call.stt_provider === 'microsoft'
      ? ['Microsoft MAI · תמלול (דיווח ספק)', breakdown?.stt_reported_usd, 'לא דווח']
      : ['Soniox · תמלול (אומדן)', breakdown?.stt_estimated_usd],
    ['OpenRouter · מודל (דיווח ספק)', breakdown?.llm_reported_usd, 'לא דווח'],
    [`${tts(call) ?? 'הקראה'} · אומדן`, breakdown?.tts_estimated_usd],
  ] as const;
  return <div className="crm-muted">
    <small>{call.cost_basis === 'none' ? 'לא נמדדה עלות AI' : <><bdi>{usd(call.ai_cost_usd)}</bdi> · {call.cost_basis === 'gemini_usage_metadata' ? 'אומדן לפי אסימונים' : 'אומדן שימוש'}</>}</small>
    {breakdown && <details>
      <summary>פירוט עלות AI</summary>
      {components.map(([label, value, missing = 'לא זמין']) => <div key={label}><small>{label}: {value == null ? missing : <bdi>{usd(value)}</bdi>}</small></div>)}
    </details>}
  </div>;
}
