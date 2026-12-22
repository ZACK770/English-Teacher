export type CallEngineDetails = {
  engine: 'cascade' | 'gemini_live' | 'unknown';
  stt_provider?: 'microsoft';
  llm_model?: string | null;
  llm_provider?: 'openrouter' | 'gemini_direct' | null;
  llm_partial?: boolean;
  trial_backup?: boolean;
  tts_provider: 'blue' | 'blue_inworld' | 'soniox' | 'google_standard' | 'inworld' | null;
  ai_cost_usd: number;
  cost_basis: string;
  ai_cost_breakdown_usd: { stt_estimated_usd: number | null; stt_reported_usd?: number | null; llm_reported_usd: number | null; tts_estimated_usd: number | null } | null;
};

const tts = (call: CallEngineDetails) => call.tts_provider && ({
  google_standard: 'Google Standard', inworld: 'Inworld', soniox: 'Soniox',
  blue: 'BlueV3 מקומי', blue_inworld: 'BlueV3 מקומי וגיבוי Inworld',
})[call.tts_provider];
const model = (call: CallEngineDetails) => {
  const name = call.llm_model?.replace(/^(google|models)\//, '').replace(/^gemini-/, 'Gemini ').replace(/-/g, ' ');
  if (call.llm_provider === 'gemini_direct') return (name || 'Gemini') + ' ישיר';
  if (call.llm_provider === 'openrouter' || call.llm_provider === undefined)
    return name ? name + ' דרך OpenRouter' : 'OpenRouter';
  return name || 'מודל לא ידוע';
};
const usd = (v: number) => v > 0 && v < 0.00000001 ? '<$0.00000001' : '$' + v.toFixed(8).replace(/(\.\d{5}\d*?)0+$/, '$1');

export function CrmCallMix({ call }: { call: CallEngineDetails }) {
  if (call.engine === 'cascade') return <div><b>Cascade</b><br /><small>תמלול: {call.stt_provider === 'microsoft' ? 'Microsoft MAI' : 'Soniox'} · מודל: {model(call)} · הקראה: {tts(call) ?? 'ספק לא ידוע'}</small></div>;
  if (call.engine === 'gemini_live') return <b>Gemini Live</b>;
  return <span className="crm-muted">תמהיל לא ידוע</span>;
}

export function CrmAiCostDetails({ call }: { call: CallEngineDetails }) {
  const breakdown = call.ai_cost_breakdown_usd;
  const llm = breakdown?.llm_reported_usd;
  const source = call.llm_provider === 'gemini_direct' ? 'אומדן לפי שימוש' :
    call.llm_provider === 'openrouter' ? 'דיווח API' : 'נתון שמור';
  const partial = call.llm_partial || (call.engine === 'cascade' && (!breakdown || llm == null ||
    breakdown.tts_estimated_usd == null || (breakdown.stt_reported_usd ?? breakdown.stt_estimated_usd) == null));
  const components: ReadonlyArray<readonly [string, number | null | undefined, string?]> = [
    call.stt_provider === 'microsoft'
      ? ['Microsoft MAI · תמלול (דיווח ספק)', breakdown?.stt_reported_usd, 'לא דווח']
      : ['Soniox · תמלול (אומדן)', breakdown?.stt_estimated_usd],
    [model(call) + ' · ' + source, llm, 'לא דווח'],
    [call.tts_provider === 'blue' ? 'BlueV3 מקומי · עלות API' :
      call.tts_provider === 'blue_inworld' ? 'גיבוי Inworld · אומדן' : (tts(call) ?? 'הקראה') + ' · אומדן', breakdown?.tts_estimated_usd],
  ] as const;
  return <div className="crm-muted">
    <small>{call.cost_basis === 'none' ? 'לא נמדדה עלות AI' : <><bdi>{usd(call.ai_cost_usd)}</bdi> · {call.cost_basis === 'gemini_usage_metadata' ? 'אומדן לפי אסימונים' : partial ? 'סכום חלקי' : 'סה״כ AI משוער'}</>}</small>
    {breakdown && <div><small>מודל בלבד · {model(call)} · {source} {llm == null ? 'לא דווח' : <bdi>{usd(llm)}</bdi>}</small></div>}
    {call.trial_backup && <div><small>הופעל גיבוי Workers AI. עלות הגיבוי לא דווחה.</small></div>}
    {breakdown && <details>
      <summary>פירוט עלות AI</summary>
      {components.map(([label, value, missing = 'לא זמין']) => <div key={label}><small>{label}: {value == null ? missing : <bdi>{usd(value)}</bdi>}</small></div>)}
      <small>הסכום כולל מודל, תמלול וקריינות לפי הנתונים שהתקבלו. הסכום אינו כולל טלפוניה ואחזקת שרת.</small>
    </details>}
  </div>;
}
