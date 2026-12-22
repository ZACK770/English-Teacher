import {expect,it,vi} from "vitest";
import {VoiceOption} from "../src/voice-option";
import type {SchoolBlue} from "../src/school-blue";
const config:SchoolBlue={blueUrl:"https://mock.invalid/tts",blueToken:"token",blueVoice:"daniel",failed:false};
const frame=new Uint8Array(new Int16Array(160).fill(3000).buffer);
it.each([200,204,503])("sends one bounded check and consumes the offer once (%s)",async status=>{
 const request=vi.fn(async(_url:string,init:RequestInit)=>{
  expect((init.body as Uint8Array).length).toBe(7680);
  expect(init.redirect).toBe("manual");
  return new Response(null,{status,headers:{"Content-Length":"0"}});
 });
 const option=new VoiceOption({...config},request as typeof fetch);
 const signal=new AbortController().signal;
 for(let i=0;i<100;i++)option.listen(frame,signal);
 await Promise.resolve();
 expect(request).toHaveBeenCalledTimes(1);
 expect(option.take()).toBe(status===200);
 expect(option.take()).toBe(false);
});
it("skips silence, past choices and failed speech",()=>{
 const request=vi.fn();
 const signal=new AbortController().signal;
 for (const blue of [{...config,chosen:true},{...config,failed:true},config]){
  const opt=new VoiceOption(blue,request);
  for(let i=0;i<55;i++)opt.listen(blue===config?new Uint8Array(320):frame,signal);
 }
 expect(request).not.toHaveBeenCalled();
});
