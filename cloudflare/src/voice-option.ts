import { encodeUlaw } from "./recordings";
import { meanSquare } from "./audio";
import type { SchoolBlue } from "./school-blue";

// One short sample from the incoming channel to the same private Blue host.
export class VoiceOption {
  private sample = new Uint8Array(7680);
  private used=0;
  private done=false;
  private ready=false;
  private last=0;
  private readonly until=Date.now()+60000;
  constructor(private blue:SchoolBlue,private request:typeof fetch=fetch, private estimate?:(result:"male"|"female")=>void, private trace?:(status:string)=>void) {}
  cancel(){this.done=true;this.ready=false;this.sample.fill(0);}
  take(){
    if(!this.ready || this.blue.failed || this.blue.chosen || this.blue.blueVoice!=="daniel" || Date.now()>this.until)return false;
    this.ready=false;
    return true;
  }
  listen(frame:Uint8Array,signal:AbortSignal){
    if(this.done || signal.aborted)return;
    const now=Date.now();
    if(this.blue.failed || (this.blue.chosen && !this.estimate) || now>this.until)return this.cancel();
    if(frame.length!==320 || meanSquare(frame)<500**2)return;
    if(now-this.last>450)this.used=0;
    this.last=now;
    const pcm=new DataView(frame.buffer,frame.byteOffset,frame.byteLength);
    for(let i=0;i<320;i+=2)this.sample[this.used++]=encodeUlaw(pcm.getInt16(i,true));
    if(this.used===this.sample.length){this.done=true;void this.check(signal);}
  }
  private async check(signal:AbortSignal){
    try{
      const url=new URL(this.blue.blueUrl);
      if(url.protocol!=="https:" || url.username || url.password || url.search || url.hash)return;
      // Worker fetch checks its receiver. Never bind it to VoiceOption.
      const request=this.request;
      const res=await request(url.toString(),{
        method:"POST",redirect:"manual",signal:AbortSignal.any([signal,AbortSignal.timeout(1800)]),
        headers:{Authorization:"Bearer "+this.blue.blueToken,"Content-Type":"audio/basic"},
        body:this.sample
      });
      const estimate=res.headers.get("X-Voice-Estimate");
      this.ready=!signal.aborted && res.status===200 && (estimate==="female" || (!estimate && res.headers.get("Content-Length")==="0"));
      if (!signal.aborted && ((estimate==="female" && this.ready) || (estimate==="male" && res.status===204))) {
        this.estimate?.(estimate);
        this.trace?.("classified");
      } else this.trace?.(res.status===204?"uncertain":"unavailable");
      void res.body?.cancel().catch(()=>{});
    }catch{ if(!signal.aborted)this.trace?.("request_failed"); /* Optional. Speech stays available if the check fails. */ }
    finally{this.sample.fill(0);}
  }
}
