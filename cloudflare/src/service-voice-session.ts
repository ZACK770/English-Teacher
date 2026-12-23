import {addressSpeech} from "./address-speech";
import {VoiceOption} from "./voice-option";
import {saveVoiceEstimate} from "./teacher-voice-store";
import {ServiceRecording,safeTurn} from "./service-recording";
import {planSpeech} from "./plan-speech";
import {reserveBlue} from "./blue-slots";
import {ServiceMinutes} from "./service-minutes";
import {ServiceChat} from "./service-chat";
import {serviceBlue} from "./service-blue";
import { monthlyGrantResetEnabled } from "./subscriptions";
import {AsyncQueue,sleep} from "./async";
import {concat,FRAME_BYTES,FRAME_MS,meanSquare,upsample8kTo16k,wav} from "./audio";
import {BasicTranslator} from "./basic";
import {BusinessStore} from "./business";
import {whisperTurn} from "./cascade-fallback";
import {microsoftTranscriptionKey,transcribeMicrosoft} from "./microsoft-transcription";
import {type Env,type Settings,extensionPath,paymentsConfigured} from "./env";
import {visiblePhone} from "./phone";
import {approvedServiceVoiceRecording} from "./phone-audio";
import {ProgressStore} from "./progress";
import {recordServiceIntake,withdrawServiceCallback,withdrawServiceCancellation} from "./service-intake";
import {type ServiceVoiceAdmission} from "./service-voice-admission";
import {ServiceVoiceConversation,SALES_VOICE_GREETING,SERVICE_VOICE_GREETING} from "./service-voice-conversation";
import {schoolFaqCatalog} from "./school-faq";
import {makeServiceSemanticFallback} from "./service-semantic-faq";
import {startIntroAvailability} from "./start-intro";
import {type StartFrame,transferCommand} from "./technoline";

export const SERVICE_VOICE_MAX_MS=180000;
const MAX_TURNS=14;
const MAX_ASR_FAILURES=3;
const ASR_RETRY="לא שמעתי טוב. אפשר לחזור על זה?";
const FALLBACK="נתקלנו בתקלה בשיחת המידע. אפשר להשאיר הודעה קולית לשירות הלקוחות.";

/** Separate, short service conversation on the same authenticated PCM socket.
 * It never constructs TutorSession, reserves lesson access, saves learning
 * progress, runs lesson tools, or contacts a customer. ASR only transcribes;
 * catalog answers and CRM actions are grounded in server-side state. */
export class ServiceVoiceSession {
  private abort=new AbortController();
  private input=new AsyncQueue<Uint8Array>(v=>v.byteLength);
  private disconnected=false;
  private busy=false;
  private recording?: ServiceRecording;
  private blueEnabled=false;
  private callerVoice?: "male" | "female";
  constructor(private socket:WebSocket,private env:Env,private s:Settings,private ownerId:string,
    private start:StartFrame,private admission:ServiceVoiceAdmission){}
  receive(data:string|ArrayBuffer){
    if(this.abort.signal.aborted)return;
    if(typeof data==="string"){
      try{if(["stop","hangup","end"].includes(String(JSON.parse(data).type).toLowerCase()))this.stop("caller_disconnected",true);}catch{}
      return;
    }
    if(this.busy)return;
    if(data.byteLength%2||data.byteLength>128*1024||this.input.size+data.byteLength>640000){this.stop("invalid_audio");return;}
    this.input.push(new Uint8Array(data));
  }
  stop(reason="admin_requested",disconnected=false){this.disconnected ||= disconnected;this.abort.abort(reason);this.input.end();}
  pbxClosed(){this.stop("caller_disconnected",true);}
  private async speak(synth:BasicTranslator,text:string,record=true){
    this.busy=true;
    try{
      const spoken=addressSpeech(text,this.callerVoice);
      let pcm: Uint8Array | null = null;
      let provider = "blue-daniel";
      if(this.blueEnabled){
        pcm=await serviceBlue(spoken,this.env,this.abort.signal);
        if(!pcm)this.blueEnabled=false;
      }
      this.abort.signal.throwIfAborted();
      if (!pcm) {
        pcm=await approvedServiceVoiceRecording(spoken,this.env).catch(()=>null);
        provider=pcm ? "recording" : "google";
        pcm??=await synth.speak(planSpeech(spoken),"he-IL","Standard-B");
      }
      void new ProgressStore(this.env.DB).logDiagnostic("service-faq",this.start.callId,"service_tts",{
        provider, source:this.admission.source, greeting:text===SERVICE_VOICE_GREETING||text===SALES_VOICE_GREETING
      }).catch(()=>{});
      this.abort.signal.throwIfAborted();
      for(let offset=0;offset<pcm.length;offset+=FRAME_BYTES){
        const frame=new Uint8Array(FRAME_BYTES);frame.set(pcm.subarray(offset,offset+FRAME_BYTES));
        this.socket.send(frame);if(record)this.recording?.send(frame,text);await sleep(FRAME_MS,this.abort.signal);
      }
    }finally{this.input.discard(()=>true);this.busy=false;}
  }
  async run(_raw:string,_profile:string|null,_shared:boolean){
    const progress=new ProgressStore(this.env.DB),b=new BusinessStore(this.env.DB);
    let estimate:VoiceOption|undefined;
    let estimateWrite=Promise.resolve();
    let claimed=false;
    let serviceFailed=false;
    let target=this.admission.source;
    let turns=0,asrFailures=0;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    let heartbeat:ReturnType<typeof setInterval>|undefined;
    const synth=new BasicTranslator(this.env,this.s);
    let microsoftKey=microsoftTranscriptionKey(this.env,"service");
    try{
      claimed=await progress.claimCall(this.start.callId,"service-faq",this.ownerId);
      if(this.abort.signal.aborted)return;
      if(!claimed||!this.env.AI)throw new Error("service_unavailable");
      this.recording=new ServiceRecording(this.env,this.start.callId,this.admission);
      timeout=setTimeout(()=>this.stop("service_time_limit"),SERVICE_VOICE_MAX_MS);
      heartbeat=setInterval(()=>{void progress.renewCall(this.start.callId,this.ownerId).then(ok=>{if(!ok)this.stop("service_lease_lost");}).catch(()=>this.stop("service_lease_failed"));},5000);
      if(this.env.SERVICE_BLUE_TTS==="on"){
        this.blueEnabled=await reserveBlue(this.env,this.start.callId,this.ownerId).catch(()=>false);
        this.abort.signal.throwIfAborted();
      }
      const {BLUE_TTS_URL:blueUrl,BLUE_TTS_TOKEN:blueToken}=this.env;
      if(this.blueEnabled && blueUrl && blueToken && this.env.SCHOOL_VOICE_OPTION==="on"){
        estimate=new VoiceOption({blueVoice:"daniel",chosen:true,failed:false,blueUrl,blueToken},fetch,value=>{
          this.callerVoice=value;
          estimateWrite=saveVoiceEstimate(this.env.DB,this.admission.customerId,"service-faq",value)
            .catch(()=>console.warn("voice_estimate_not_saved"));
        },status=>{void progress.logDiagnostic("service-faq",this.start.callId,"voice_option_status",{status}).catch(()=>{});});
      }
      const intakeOwner = { customerId:this.admission.customerId, callId:this.start.callId };
      const loadFaq=async()=>{
        const [packages, availability, monthlyGrantReset] = await Promise.all([
          b.list("packages").catch(() => []),
          startIntroAvailability(this.env.DB, this.admission.customerId).catch(() => ({available:false})),
          monthlyGrantResetEnabled(this.env.DB).catch(() => false),
        ]);
        return { ...schoolFaqCatalog(packages, paymentsConfigured(this.env), availability.available), monthlyGrantReset };
      };
      const minutes=target==="service"?new ServiceMinutes(b,this.start,this.admission):null;
      const conversation=target==="service"&&this.env.SERVICE_CHAT==="on"
        ? new ServiceChat(this.env,loadFaq,this.abort.signal)
        : new ServiceVoiceConversation(loadFaq, input => recordServiceIntake(this.env.DB, {...input,...intakeOwner}), visiblePhone(this.start.caller) ?? "", target,
        makeServiceSemanticFallback(this.env.AI, this.abort.signal),
        async () => (await withdrawServiceCallback(this.env.DB, intakeOwner)).withdrawn,
        async () => (await withdrawServiceCancellation(this.env.DB, intakeOwner)).withdrawn);
      await this.speak(synth,target==="service"?SERVICE_VOICE_GREETING:SALES_VOICE_GREETING);
      let speech:Uint8Array[]=[],bytes=0,voiced=0,silent=0,lastVoice=Date.now();
      while(!this.abort.signal.aborted&&turns<MAX_TURNS){
        let pcm:Uint8Array|null;
        try{pcm=await this.input.next(AbortSignal.any([this.abort.signal,AbortSignal.timeout(35_000)]));}
        catch(error){if(!this.abort.signal.aborted&&error instanceof DOMException&&error.name==="TimeoutError")break;throw error;}
        if(!pcm)break;
        if(meanSquare(pcm)>=300**2){speech.push(pcm);bytes+=pcm.length;voiced+=pcm.length;silent=0;lastVoice=Date.now();}
        else if(speech.length){speech.push(pcm);bytes+=pcm.length;silent+=pcm.length;}
        if(!speech.length&&Date.now()-lastVoice>30_000)break;
        if(!speech.length||(silent<12800&&bytes<240000))continue;
        const utterance=concat(speech),enough=voiced>=4800;
        speech=[];bytes=voiced=silent=0;
        if(!enough)continue;
        this.busy=true;
        try{
          let heard:string;
          try {
            const signal=this.abort.signal, pcm=upsample8kTo16k(utterance);
            let recognized:string|undefined;
            if (microsoftKey) {
              try {
                const result=await transcribeMicrosoft(microsoftKey,wav(pcm,16000),"wav",signal,{language:"he"});
                recognized=result.text;
                await progress.logDiagnostic("service-faq",this.start.callId,"microsoft_transcription",{
                  surface:"service",elapsed_ms:result.elapsedMs,has_speech:!!result.text,cost_usd:result.costUsd,
                }).catch(()=>{});
              } catch {
                signal.throwIfAborted();
                microsoftKey=undefined;
                await progress.logDiagnostic("service-faq",this.start.callId,"microsoft_transcription_fallback",{surface:"service"}).catch(()=>{});
              }
            }
            heard=recognized ?? await whisperTurn(this.env.AI,pcm,signal);
            asrFailures=0;
          }
          catch(error){
            // One slow or failed transcription asks the caller to repeat instead of ending the call.
            if(this.abort.signal.aborted||++asrFailures>=MAX_ASR_FAILURES)throw error;
            console.warn("Service voice ASR retry",{error:error instanceof Error?error.name:"unknown"});
            await this.speak(synth,ASR_RETRY);lastVoice=Date.now();
            continue;
          }
          if(!heard)continue;
          // Keep personal account questions and responses out of CRM audio and model history.
          const personal=await minutes?.answer(heard);
          if(this.abort.signal.aborted)break;
          if(personal){
            turns++;
            await progress.logDiagnostic("service-faq",this.start.callId,"service_answer",{route:"minutes"}).catch(()=>{});
            await this.speak(synth,personal,false);lastVoice=Date.now();
            continue;
          }
          this.recording?.receive(utterance,heard);
          if(estimate && safeTurn(heard,true)){
            for(let i=0;i+FRAME_BYTES<=utterance.length;i+=FRAME_BYTES)
              estimate.listen(utterance.subarray(i,i+FRAME_BYTES),this.abort.signal);
          }
          turns++;
          // Durable intake is awaited before any receipt is spoken. If the
          // caller disconnects while the write completes, the case survives.
          const answer=await conversation.respond(heard);
          if(conversation instanceof ServiceChat)await progress.logDiagnostic("service-faq",this.start.callId,"service_answer",{route:conversation.route}).catch(()=>{});
          if(this.abort.signal.aborted)break;
          if(answer.returnTo)target=answer.returnTo;
          await this.speak(synth,answer.text);lastVoice=Date.now();
          if(answer.returnTo)break;
        }finally{this.busy=false;this.input.discard(()=>true);}
      }
    }catch{
      if(!this.disconnected && (!this.abort.signal.aborted || ["service_lease_lost","service_lease_failed"].includes(this.abort.signal.reason))){
        serviceFailed=true;
        if(!this.abort.signal.aborted)await this.speak(synth,FALLBACK).catch(()=>{});
      }
    }finally{
      if(timeout)clearTimeout(timeout);if(heartbeat)clearInterval(heartbeat);
      if (!this.disconnected && (serviceFailed || ["service_lease_lost","service_lease_failed","invalid_audio"].includes(this.abort.signal.reason))) {
        target="service";
        await b.saveContext(this.start.callId,{service_voice_failed:true}).catch(()=>{});
      }
      this.stop("service_finished");
      if(claimed){
        await progress.releaseCall(this.start.callId,this.ownerId).catch(()=>{});
        // No caller identity, speech, price, or callback details enter logs.
        console.info("Service voice completed",{turns,source:this.admission.source});
      }
      if(!this.disconnected)try{this.socket.send(transferCommand(extensionPath(this.admission.base,target==="sales"?"/3":"/4")));}catch{}
      try{this.socket.close(1000,"service ended");}catch{}
      estimate?.cancel();
      await estimateWrite;
      await this.recording?.finish().catch(()=>console.warn("service_recording_unavailable"));
    }
  }
}
