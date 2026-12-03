import { describe,it,expect,vi } from "vitest";
import type { Env } from "../src/env";
import type { BusinessStore } from "../src/business";
import { CH14_OWNER_PHONE } from "../src/pbx";
import { allowedCanaryCaller,canaryMode,distinctCanaryChannel,issueCanaryAdmission,validCanaryAdmission } from "../src/router-canary";

describe("optional shared /777 admission",()=>{
  it("defaults off and requires a distinct configured channel plus explicit caller",()=>{
    expect(canaryMode({} as Env)).toBe("off");
    expect(distinctCanaryChannel({TLIVR_ROUTER_CANARY_CHANNEL:"regular"} as Env,["regular"])).toBeUndefined();
    expect(distinctCanaryChannel({TLIVR_ROUTER_CANARY_CHANNEL:"test",TEST_TEACHER_CHANNEL_ID:"test"} as Env,["regular"])).toBeUndefined();
    expect(distinctCanaryChannel({TLIVR_ROUTER_CANARY_CHANNEL:"dedicated"} as Env,["regular"])).toBe("dedicated");
    expect(allowedCanaryCaller({} as Env,CH14_OWNER_PHONE,CH14_OWNER_PHONE)).toBe(true);
    expect(allowedCanaryCaller({} as Env,"0500000001",CH14_OWNER_PHONE)).toBe(false);
    expect(allowedCanaryCaller({QA_PHONE_TRIAL_CALLER:"0500000001"} as Env,"+972500000001",CH14_OWNER_PHONE)).toBe(true);
  });
  it("binds admission to mode, call customer, caller and profile, and expires",async()=>{
    let context:Record<string,any>={selected_bot:"student"};
    const fake={loadContext:async()=>context,saveContext:vi.fn(async(_id:string,v:object)=>{context={...context,...v};}),
      customerForCall:async(id:string)=>id==="authorized"?"learner-a":null} as unknown as BusinessStore;
    const at=100000;
    expect(await issueCanaryAdmission(fake,"authorized","learner-a","0500000001","shadow",at)).toBe(true);
    expect(await validCanaryAdmission(fake,"authorized","+972500000001",context,"shadow",at)).toBe(true);
    expect(await validCanaryAdmission(fake,"authorized","0500000001",context,"on",at)).toBe(false);
    expect(await issueCanaryAdmission(fake,"authorized","learner-a","0500000001","on",at)).toBe(true);
    expect(await validCanaryAdmission(fake,"authorized","0500000001",context,"on",at)).toBe(true);
    expect(await validCanaryAdmission(fake,"other","0500000001",context,"on",at)).toBe(false);
    expect(await validCanaryAdmission(fake,"authorized","0500000002",context,"on",at)).toBe(false);
    expect(await validCanaryAdmission(fake,"authorized","0500000001",{...context,selected_bot:"translator"},"on",at)).toBe(false);
    expect(await validCanaryAdmission(fake,"authorized","0500000001",context,"on",at+301000)).toBe(false);
  });
});
