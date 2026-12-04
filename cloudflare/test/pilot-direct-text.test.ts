import { expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { cascadeForMix, pilotDefaults } from "../src/voice-mix";
import { pilotDirectReply } from "../src/pilot-direct-text";
import { SessionMeter } from "../src/meter";

it("normalizes saved 3 Flash model but retains voice and STT; requires private binding not Router", async () => {
  const fetch = vi.fn(async () => new Response("data: [DONE]"));
  const env = { PBX_CASCADE_PILOT:"1", SPEAKCALL_DIRECT_TEXT:"on", PBX_PILOT_SONIOX_KEY:"stt", PBX_PILOT_INWORLD_KEY:"speech", DIRECT_GEMINI_TEXT:{fetch} } as unknown as Env;
  const saved = {model:"google/gemini-3-flash-preview",voice:"Amos",speed:1.2};
  expect(pilotDefaults(env).model).toBe("google/gemini-2.5-flash-lite");
  expect(cascadeForMix(env,saved)).toMatchObject({model:"google/gemini-2.5-flash-lite",voice:"Amos",speed:1.2,sonioxKey:"stt",inworldKey:"speech",openrouterKey:""});
  expect(cascadeForMix({...env,DIRECT_GEMINI_TEXT:undefined},saved)).toBeNull();
  await pilotDirectReply(env,{messages:[{role:"user",content:"test"}]},new AbortController().signal);
  const req=(fetch.mock.calls as unknown as [Request][])[0][0];
  expect(await req.json()).toMatchObject({model:"gemini-2.5-flash-lite"});
  expect(req.headers.has("Authorization")).toBe(false);
});

it("marks direct provider cost as estimate, not reported invoice",()=>{
  const meter=new SessionMeter(); meter.useCascade();
  meter.recordUsage({cascade_llm_usd:0.002,cascade_llm_cost_basis:"gemini_usage_metadata_estimate",cascade_input_tokens:12,cascade_output_tokens:4});
  expect(meter.cascadeCosts()).toMatchObject({llm_estimated_usd:0.002,llm_reported_usd:0,total:0.002});
});
