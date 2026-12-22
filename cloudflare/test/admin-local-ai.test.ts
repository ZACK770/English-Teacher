import {afterEach,expect,it,vi} from "vitest";
import {localChat} from "../src/admin-local-ai";
import type {Env} from "../src/env";
const env={BLUE_TTS_URL:"https://example.test/assistant-blue-v3/speech",BLUE_TTS_TOKEN:"synthetic"} as Env;
const req=(body:unknown)=>new Request("https://speakool.net/v1/admin/local-ai",{method:"POST",body:JSON.stringify(body)});
const messages=[{role:"user",content:"שלום"}];
afterEach(()=>vi.unstubAllGlobals());
it("only streams model text across partial UTF8 events",async()=>{
 const bytes=new TextEncoder().encode('data: {"choices":[{"delta":{"content":"שלום","reasoning_content":"private"}}]}\n\ndata: [DONE]\n\n');
 const mock=vi.fn().mockResolvedValue(new Response(new ReadableStream({start(c){for(const b of bytes)c.enqueue(new Uint8Array([b]));c.close();}}),{headers:{"content-type":"text/event-stream"}}));
 vi.stubGlobal("fetch",mock);
 const result=await localChat(req({messages}),env);
 expect(await result.text()).toBe("שלום");
 const [url,opts]=mock.mock.calls[0];
 expect(url.pathname).toBe("/assistant-blue-v3/local-chat");
 expect(opts.headers.Authorization).not.toContain("synthetic");
 expect(JSON.parse(opts.body)).toMatchObject({stream:true,max_tokens:200});
});
it("rejects instruction overrides, malformed history and excess input",async()=>{
 const mock=vi.fn();vi.stubGlobal("fetch",mock);
 for(const body of [{messages,max_tokens:9999},{messages:[{role:"system",content:"bad"}]},{messages:[...messages,...messages]},{messages:[{role:"user",content:"a".repeat(701)}]}]){
  await expect(localChat(req(body),env)).rejects.toMatchObject({status:422});
 }
 expect(mock).not.toHaveBeenCalled();
});
it("never leaks origin errors",async()=>{
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("private",{status:401})));
 await expect(localChat(req({messages}),env)).rejects.toMatchObject({status:503});
});
it("uses the Workers redirect mode and never follows a gateway redirect with credentials",async()=>{
 const mock=vi.fn().mockResolvedValue(new Response(null,{status:307,headers:{Location:"https://other.example/"}}));
 vi.stubGlobal("fetch",mock);
 await expect(localChat(req({messages}),env)).rejects.toMatchObject({status:503});
 expect(mock).toHaveBeenCalledOnce();
 expect(mock.mock.calls[0][1].redirect).toBe("manual");
});
