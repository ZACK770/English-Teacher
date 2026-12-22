import {blueSpeech} from "./plan-speech";
import {concat,downsample24kTo8k} from "./audio";
import type {Env} from "./env";
type Config=Pick<Env,"BLUE_TTS_URL"|"BLUE_TTS_TOKEN"|"SERVICE_BLUE_TTS">;

// Buffer before playback so a failed read can fall back without repeating audio.
export async function serviceBlue(text:string,env:Config,signal:AbortSignal):Promise<Uint8Array|null>{
  signal.throwIfAborted();
  const {BLUE_TTS_URL:url,BLUE_TTS_TOKEN:token}=env;
  if(env.SERVICE_BLUE_TTS!=="on"||!url||!token||!text.trim()||text.length>1000)return null;
  const controller=new AbortController();
  const stop=()=>controller.abort();
  signal.addEventListener("abort",stop,{once:true});
  const began=Date.now();
  let timer=setTimeout(stop,2500);
  try{
    const u=new URL(url);
    if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash)return null;
    const response=await fetch(url,{
      method:"POST",redirect:"manual",signal:controller.signal,
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({text:blueSpeech(text),voice:"daniel"})
    });
    if(response.status!==200||response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="audio/pcm"||!response.body)return null;
    const reader=response.body.getReader();
    const parts:Uint8Array[]=[];
    let size=0;
    for(;;){
      const {value,done}=await reader.read();
      controller.signal.throwIfAborted();
      if(done)break;
      size+=value.length;
      if(size>48000*60)return null;
      if(value.length){
        parts.push(value);
        // Keep the short first-audio deadline, then bound stalls separately.
        clearTimeout(timer);
        timer=setTimeout(stop,Math.min(1800,Math.max(1,5500-(Date.now()-began))));
      }
    }
    return size<4800||size%2?null:downsample24kTo8k(concat(parts))[0];
  }catch{
    signal.throwIfAborted();
    return null;
  }finally{
    clearTimeout(timer);
    signal.removeEventListener("abort",stop);
    stop();
  }
}
