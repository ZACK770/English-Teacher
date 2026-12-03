import { describe,it,expect } from "vitest";
import { allowedPilotPhone } from "../src/pilot-access";
import { CH14_OWNER_PHONE } from "../src/pbx";

describe("private telephone voice lab",()=>{
  it("allows only the existing owner by default",()=>{
    expect(allowedPilotPhone({},CH14_OWNER_PHONE,CH14_OWNER_PHONE)).toBe(true);
    expect(allowedPilotPhone({},"+972"+CH14_OWNER_PHONE.slice(1),CH14_OWNER_PHONE)).toBe(true);
    expect(allowedPilotPhone({},"0500000002",CH14_OWNER_PHONE)).toBe(false);
    expect(allowedPilotPhone({},"private",CH14_OWNER_PHONE)).toBe(false);
  });
  it("allows explicitly configured callers, canonicalizes numbers, never expands invalid values",()=>{
    const config={QA_PHONE_TRIAL_CALLER:"0500000001",PBX_PILOT_ALLOWED_CALLERS:"050-0000003, +972500000004\n*, private"};
    for(const phone of ["0500000001","0500000003","0500000004"])expect(allowedPilotPhone(config,phone,CH14_OWNER_PHONE)).toBe(true);
    for(const phone of ["0500000002","0500000005","", "anonymous","*"])expect(allowedPilotPhone(config,phone,CH14_OWNER_PHONE)).toBe(false);
  });
});
