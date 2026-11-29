export type DiagnosticStt='gemini'|'yiddish-tools'|'whisper-turbo'|'gpt4o-transcribe';
export type TurnPhase='transcribing'|'thinking'|'synthesizing'|'speaking'|'complete'|'interrupted'|'no_speech'|'failed';
export type DiagnosticShadow={provider:DiagnosticStt;status:'pending'|'complete'|'failed'|'cancelled';ms?:number;text?:string;error?:string};
export type TurnDiagnostic={number:number;startedAtMs:number;audioMs:number;voicedMs:number;phase:TurnPhase;sttProvider:DiagnosticStt;sttText?:string;sttMs?:number;model:string;modelText?:string;modelMs?:number;ttsProvider:string;voice:string;ttsText?:string;ttsFirstMs?:number;framesSent?:number;totalMs?:number;shadow?:DiagnosticShadow;error?:string};
export type LivePhase='connecting'|'greeting'|'listening'|'transcribing'|'thinking'|'synthesizing'|'speaking'|'ended'|'failed';
export const safeDiagnosticError=(error:unknown)=>{
  const message=error instanceof Error?error.message:'';
  return /^(?:tts_failed_\d{3}|gemini_stt_\d{3}(?::[a-z_]+)?|gemini_stt_empty|openrouter_stt_\d{3}|openrouter_stt_empty|audio_format|stt_submit|stt_poll|stt_failed|stt_timeout|model_failed|empty_model|inworld_(?:\d{3}|stream|missing_key)|google_tts_(?:\d{3}|empty|invalid_audio|missing_key))$/.test(message)?message:(error instanceof Error&&['AbortError','TimeoutError'].includes(error.name)?'timeout_or_cancelled':'provider_error');
};
export function copyTurn(t:TurnDiagnostic):TurnDiagnostic{return {...t,...(t.shadow?{shadow:{...t.shadow}}:{})};}
export function setDiagnosticText<T extends 'sttText'|'modelText'|'ttsText'>(turn:TurnDiagnostic,field:T,value:string,capture:boolean){if(capture)turn[field]=value.slice(0,1000);}
