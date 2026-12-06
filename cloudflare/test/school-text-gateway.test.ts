import { it, expect, vi } from "vitest";
import { handleSchoolTextGateway } from "../src/school-text-gateway";
import type { Env } from "../src/env";
const request=(body:any)=> new Request("https://internal.invalid/reply",{method:"POST",body:JSON.stringify(body)});
it("restricts private gateway to bounded model and input; no caller-supplied secret",async()=>{
  const provider=vi.fn() as unknown as typeof fetch;
  const env={} as Env;
  for(const body of [{model:"gemini-3-flash-preview",input:{messages:[]}},{model:"gemini-2.5-flash-lite",key:"foreign",input:{messages:[]}},{model:"gemini-2.5-flash-lite",input:{messages:[{role:"developer"}]}}]) {
    expect((await handleSchoolTextGateway(request(body),env,provider)).status).toBe(400);
  }
  expect((await handleSchoolTextGateway(new Request("https://internal.invalid/other"),env,provider)).status).toBe(404);
  expect(provider).not.toHaveBeenCalled();
});
it("uses default existing direct key and budget via service capability, preserving tools response",async()=>{
  const guard=vi.fn(async()=>Response.json({}));
  const env={GEMINI_API_KEY:"synthetic",GEMINI_BUDGET:{getByName:()=>({fetch:guard})}} as unknown as Env;
  const provider=vi.fn(async()=>Response.json({candidates:[{content:{parts:[{text:"Bicycle."}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:5}})) as unknown as typeof fetch;
  const response=await handleSchoolTextGateway(request({model:"gemini-2.5-flash-lite",input:{messages:[{role:"user",content:"Spell bicycle"}]}}),env,provider);
  expect(response.ok).toBe(true);expect(await response.text()).toContain("Bicycle.");expect(guard).toHaveBeenCalledTimes(2);expect(provider).toHaveBeenCalledOnce();
});
