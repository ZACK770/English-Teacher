import {planSpeech} from "./plan-speech";
// Keep punctuation/spacing with the preceding words; switch only on script.
export function speechRuns(text:string):{language:"he"|"en";text:string}[]{
  const runs:{language:"he"|"en";text:string}[]=[];
  let buffer="",language:"he"|"en"|undefined;
  for(const c of text){
    const next=/\p{Script=Hebrew}/u.test(c)?"he":/\p{Script=Latin}/u.test(c)?"en":undefined;
    if(next&&language&&next!==language){
      if(buffer.trim())runs.push({language,text:buffer});
      buffer="";
    }
    if(next)language=next;
    buffer+=c;
  }
  if(buffer.trim())runs.push({language:language??"he",text:buffer});
  return runs;
}
export const inworldSpeechText=(text:string,model:string,language:string|undefined)=>{
  text=planSpeech(text);
  if(language!=="mixed"||model!=="inworld-tts-2")return text;
  const escape=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  return speechRuns(text).map(r=>'<lang lang="'+(r.language==="he"?"he-IL":"en-US")+'">'+escape(r.text)+"</lang>").join("");
};
