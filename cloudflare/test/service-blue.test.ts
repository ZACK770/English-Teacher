import {it,expect,vi,afterEach} from "vitest";
import {serviceBlue} from "../src/service-blue";
const env={BLUE_TTS_URL:"https://example.invalid",BLUE_TTS_TOKEN:"test",SERVICE_BLUE_TTS:"on"} as const;
const run=(signal=new AbortController().signal)=>serviceBlue("שלום",env,signal);
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()});
it("defaults to disabled",async()=>{
  const request=vi.fn();vi.stubGlobal("fetch",request);
  expect(await serviceBlue("שלום",{...env,SERVICE_BLUE_TTS:undefined},new AbortController().signal)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
it.each([[200,9600,3200],[503,9600,0],[200,9601,0]])("handles %i with %i bytes",async(status,n,expected)=>{
  vi.stubGlobal("fetch",async()=>new Response(new Uint8Array(n),{status,headers:{"Content-Type":"audio/pcm"}}));
  expect((await run())?.length??0).toBe(expected);
});
it("discards audio on a broken stream",async()=>{
  const read=vi.fn().mockResolvedValueOnce({value:new Uint8Array(9600),done:false}).mockRejectedValueOnce(Error());
  vi.stubGlobal("fetch",async()=>({status:200,headers:new Headers({"Content-Type":"audio/pcm"}),body:{getReader:()=>({read})}}));
  expect(await run()).toBeNull();expect(read).toHaveBeenCalledTimes(2);
});
it("bounds wait and preserves disconnect",async()=>{
  vi.useFakeTimers();
  vi.stubGlobal("fetch",(_:string,{signal}:{signal:AbortSignal})=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error()))));
  const slow=run();await vi.advanceTimersByTimeAsync(2501);expect(await slow).toBeNull();
  const caller=new AbortController();const pending=run(caller.signal);caller.abort();
  await expect(pending).rejects.toThrow();
});
