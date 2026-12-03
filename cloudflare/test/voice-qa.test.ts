import { afterEach, describe, expect, it, vi } from "vitest";
import { CallSession } from "../src/call";
import type { Env } from "../src/env";
import pilot from "../src/pbx-pilot-entry";
import { TutorSession } from "../src/session";
import { knownQACall, qaMix, QA_MAX_MS, registerQACall, reserveQA } from "../src/voice-qa";

const origin = "https://speakcall.app";
const path = "/dashboard/pilot-888/qa";
const token = "a".repeat(64);
const authorization = { Authorization:"Bearer "+token };
const env = (extra:Partial<Env>={}) => ({
  PBX_CASCADE_PILOT:"1", PBX_PILOT_QA_TOKEN:token, PBX_PILOT_ADMIN_TOKEN:"admin",
  TEST_TEACHER_CHANNEL_ID:"test", PBX_PILOT_OPENROUTER_KEY:"llm",
  PBX_PILOT_SONIOX_KEY:"stt", PBX_PILOT_INWORLD_KEY:"tts", ...extra,
}) as Env;
const id = "lab-web-qa-" + "1".repeat(24);
function durableStorage() {
  const values = new Map<string,unknown>();
  const storage = {
    get:async(key:string)=>values.get(key), put:async(key:string,v:unknown)=>{values.set(key,v);},
    transaction:async<T>(fn:(t:unknown)=>Promise<T>)=>fn(storage),
  };
  return storage as unknown as DurableObjectStorage;
}
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("dedicated machine-only 888 QA",()=>{
  it("forwards only trial and exact-ID calls; rejects disabled and ordinary admin access",async()=>{
    const fetch = vi.fn(async (_request:Request)=>new Response("isolated"));
    const calls = {idFromName:vi.fn(),get:()=>({fetch})} as unknown as DurableObjectNamespace;
    const e = env({CALLS:calls});
    const req=(route:string,headers:Record<string,string>=authorization,method="GET")=>
      new Request(origin+route,{method,headers});
    const trial={...authorization,Upgrade:"websocket"};
    expect((await pilot.fetch(req(path+"/trial",trial),env({CALLS:calls,PBX_PILOT_QA_TOKEN:undefined}))).status).toBe(401);
    expect((await pilot.fetch(req(path+"/trial",{Authorization:"Bearer admin",Upgrade:"websocket"}),e)).status).toBe(401);
    expect((await pilot.fetch(req(path+"/trial",trial),env({CALLS:calls,PBX_CASCADE_PILOT:undefined}))).status).toBe(401);
    expect((await pilot.fetch(req(path+"/trial",trial),env({CALLS:calls,PBX_PILOT_ADMIN_TOKEN:token}))).status).toBe(401);
    expect((await pilot.fetch(req(path+"/trial",trial,"POST"),e)).status).toBe(405);
    expect((await pilot.fetch(req(path+"/calls"),e)).status).toBe(400);
    expect((await pilot.fetch(req(path+"/calls?id=phone-call"),e)).status).toBe(400);
    expect((await pilot.fetch(req(path+"/settings"),e)).status).toBe(404);
    expect((await pilot.fetch(req("/dashboard/pilot-888/settings"),e)).status).toBe(503);
    expect((await pilot.fetch(new Request("https://speakool.net"+path+"/trial",{headers:trial}),e)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    expect((await pilot.fetch(req(path+"/trial",trial),e)).status).toBe(200);
    expect(fetch.mock.calls[0][0].url).toBe(origin+"/v1/internal/voice-qa-trial");
    expect((await pilot.fetch(req(path+"/calls?id="+id),e)).status).toBe(200);
    expect(fetch.mock.calls[1][0].url).toBe(origin+"/v1/internal/voice-qa-calls?id="+id);
    expect(fetch.mock.calls[0][0].headers.get("Cookie")).toBeNull();
  });

  it("allows only the exact official isolated Worker hostname in addition to the canonical QA host",async()=>{
    const direct="https://english-teacher-pilot-888.a0527698420.workers.dev";
    const fetch=vi.fn(async (_request:Request)=>new Response("isolated"));
    const calls={idFromName:vi.fn(),get:()=>({fetch})} as unknown as DurableObjectNamespace;
    const e=env({CALLS:calls});
    const trial={...authorization,Upgrade:"websocket"};
    for(const wrong of [
      "http://english-teacher-pilot-888.a0527698420.workers.dev",
      direct+":8443", direct+".example.org",
      "https://english-engine.a0527698420.workers.dev",
      "https://other-worker.a0527698420.workers.dev",
    ]) {
      expect((await pilot.fetch(new Request(wrong+path+"/trial",{headers:trial}),e)).status).toBe(401);
    }
    expect((await pilot.fetch(new Request(direct+path+"/trial",{headers:{Upgrade:"websocket"}}),e)).status).toBe(401);
    expect((await pilot.fetch(new Request(direct+path+"/calls?id=real-phone-id",{headers:authorization}),e)).status).toBe(400);
    expect((await pilot.fetch(new Request(direct+"/dashboard/pilot-888/settings",{headers:authorization}),e)).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    expect((await pilot.fetch(new Request(direct+path+"/trial",{headers:trial}),e)).status).toBe(200);
    expect(fetch.mock.calls[0][0].url).toBe(direct+"/v1/internal/voice-qa-trial");
    expect((await pilot.fetch(new Request(direct+path+"/calls?id="+id,{headers:authorization}),e)).status).toBe(200);
    expect(fetch.mock.calls[1][0].url).toBe(direct+"/v1/internal/voice-qa-calls?id="+id);
  });

  it("enforces a rolling 10-call quota and only remembers server registered QA IDs",async()=>{
    const storage=durableStorage(), now=1_000_000_000;
    for(let i=0;i<10;i++)expect(await reserveQA(storage,now+i)).toBe(true);
    expect(await reserveQA(storage,now+20)).toBe(false);
    expect(await reserveQA(storage,now+86_400_000)).toBe(true);
    expect(await knownQACall(storage,id,now)).toBe(false);
    await registerQACall(storage,id,now);
    expect(await knownQACall(storage,id,now+1)).toBe(true);
    expect(await knownQACall(storage,"lab-web-qa-"+"2".repeat(24),now+1)).toBe(false);
    expect(await knownQACall(storage,"phone-call",now+1)).toBe(false);
    expect(await knownQACall(storage,id,now+7*86_400_000)).toBe(false);
  });

  it("only accepts fixed presets, never arbitrary provider keys or a caller identity",()=>{
    expect(qaMix({preset:"chirp"})).toMatchObject({voice:"chirp-mix-charon",capture:true});
    expect(qaMix({preset:"chirp",caller:"123"})).toBeNull();
    expect(qaMix({preset:"baseline",googleKey:"other"})).toBeNull();
    expect(qaMix({preset:"constructor"})).toBeNull();
    expect(qaMix({model:"any/model"})).toBeNull();
  });

  it("uses server-owned QA IDs, one concurrent trial, hard 120 second stop, and blocks unregistered logs",async()=>{
    vi.useFakeTimers();
    class Socket extends EventTarget { accept=vi.fn(); close=vi.fn(); send=vi.fn(); }
    const server=new Socket();
    vi.stubGlobal("WebSocketPair",class{0=new Socket();1=server;});
    const OriginalResponse=Response;
    vi.stubGlobal("Response",class extends OriginalResponse{
      constructor(body?:BodyInit|null,init?:ResponseInit){super(body,init?.status===101?{status:200}:init);}
    });
    let finish:()=>void=()=>{};
    const run=vi.spyOn(TutorSession.prototype,"run").mockImplementation(()=>new Promise<void>(r=>{finish=r;}));
    const stop=vi.spyOn(TutorSession.prototype,"stop").mockImplementation(()=>finish());
    const storage=durableStorage();
    const jobs:Promise<unknown>[]=[];
    const state={storage,id:{toString:()=>"pilot"},waitUntil:(p:Promise<unknown>)=>jobs.push(p)} as unknown as DurableObjectState;
    const session=new CallSession(state,env());
    const open=()=>session.fetch(new Request(origin+"/v1/internal/voice-qa-trial",{headers:{...authorization,Upgrade:"websocket"}}));
    expect((await session.fetch(new Request(origin+"/v1/internal/voice-qa-calls?id="+id,{headers:authorization}))).status).toBe(404);
    expect((await open()).status).toBe(200);
    expect((await open()).status).toBe(409);
    server.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({preset:"baseline"})}));
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledOnce();
    const start=JSON.parse(run.mock.calls[0][0] as string);
    expect(start.callId).toMatch(/^lab-web-qa-[a-f0-9]{24}$/);
    expect(start).not.toHaveProperty("caller");
    expect(await knownQACall(storage,start.callId)).toBe(true);
    expect(JSON.parse(server.send.mock.calls[0][0])).toEqual({type:"qa_call",callId:start.callId});
    await vi.advanceTimersByTimeAsync(QA_MAX_MS-1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledWith("qa_hard_limit",true);
    expect(server.close).toHaveBeenCalledWith(1008,"qa_hard_limit");
    await Promise.all(jobs);
  });
});
