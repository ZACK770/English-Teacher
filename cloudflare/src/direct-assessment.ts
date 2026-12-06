/** The shared direct Gemini adapter returns buffered SSE in the shape consumed
 * by the conversation engine. Assessors accept text only, never tools, and
 * preserve the distinction between an unavailable/invalid decision and an
 * empty but valid result. Provider token pricing is an estimate, not a bill. */
export type DirectAssessmentReply = (input: {
  messages: {role:"system"|"user";content:string}[];
  temperature: 0; max_tokens:number; response_format:{type:"json_object"};
}, signal:AbortSignal)=>Promise<Response>;
export type DirectAssessmentUsage = {
  cost:number|null; cost_basis:"estimated_direct_gemini_pricing"|null;
  input_tokens:number|null; output_tokens:number|null;
};
const missingUsage:DirectAssessmentUsage={cost:null,cost_basis:null,input_tokens:null,output_tokens:null};
const nonnegative=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
function tokens(v:unknown) { const n=nonnegative(v); return n!==null&&Number.isSafeInteger(n)?n:null; }

export async function directAssessmentJson(reply:DirectAssessmentReply,system:string,data:unknown,maxTokens:number,timeoutMs=6500) {
  const signal=AbortSignal.timeout(timeoutMs);
  let cancel:()=>void=()=>{};
  const aborted=new Promise<null>(resolve=>{
    const onAbort=()=>resolve(null);
    signal.addEventListener("abort",onAbort,{once:true});
    cancel=()=>signal.removeEventListener("abort",onAbort);
  });
  const run=async()=>{
    const response=await reply({messages:[{role:"system",content:system},{role:"user",content:JSON.stringify(data)}],
      temperature:0,max_tokens:maxTokens,response_format:{type:"json_object"}},signal);
    if(signal.aborted||!response.ok||!response.body){await response.body?.cancel().catch(()=>{});return null;}
    const reader=response.body.getReader();
    const abortReader=()=>{void reader.cancel().catch(()=>{});};
    signal.addEventListener("abort",abortReader,{once:true});
    let size=0,text="",decoder=new TextDecoder();
    try{
      for(;;){
        const part=await reader.read();
        if(part.done)break;
        size+=part.value.byteLength;
        if(signal.aborted||size>8192){void reader.cancel().catch(()=>{});return null;}
        text+=decoder.decode(part.value,{stream:true});
      }
      text+=decoder.decode();
    } finally {signal.removeEventListener("abort",abortReader);reader.releaseLock();}
    let content="",done=false,invalid=false,usage=missingUsage;
    for(const line of text.split(/\r?\n/)){
      if(!line.trim()||line.startsWith(":"))continue;
      if(!line.startsWith("data:")||done){invalid=true;break;}
      const data=line.slice(5).trim();
      if(data==="[DONE]"){done=true;continue;}
      let event:Record<string,any>;
      try{event=JSON.parse(data);}catch{invalid=true;break;}
      if(!event||typeof event!=="object"||Array.isArray(event)){invalid=true;break;}
      if(event.usage) {
        // A provider-reported monetary cost is not inferred from the presence
        // of a numeric field; only our direct adapter's labelled estimate.
        const cost=event.usage.cost_basis==="estimated_direct_gemini_pricing"?nonnegative(event.usage.cost):null;
        usage={cost,cost_basis:cost===null?null:"estimated_direct_gemini_pricing",
          input_tokens:tokens(event.usage.prompt_tokens),output_tokens:tokens(event.usage.completion_tokens)};
      }
      if(event.error){invalid=true;continue;}
      if(event.choices!==undefined&&(!Array.isArray(event.choices)||event.choices.length>1)){invalid=true;continue;}
      const delta=event.choices?.[0]?.delta;
      if(!delta)continue;
      if(typeof delta!=="object"||Array.isArray(delta)){invalid=true;continue;}
      if(delta.tool_calls!==undefined||delta.function_call!==undefined||delta.content!==undefined&&typeof delta.content!=="string"){invalid=true;continue;}
      content+=delta.content??"";
      if(content.length>1000)invalid=true;
    }
    let value:unknown=undefined;
    if(!invalid&&done&&content.trim()){try{value=JSON.parse(content);}catch{/* invalid response, keep any usage estimate */}}
    return {value, ...usage};
  };
  try{return await Promise.race([run().catch(()=>null),aborted]);}finally{cancel();}
}
