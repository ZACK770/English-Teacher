import {describe,it,expect} from "vitest";
import {OWNER_PRIVATE_MENU_PATH,OWNER_PRIVATE_RADIO_PATH,OWNER_PRIVATE_ASSISTANT_PATH,OWNER_PRIVATE_PILOT_PATH,isOwnerPrivatePath} from "../../src/pbx-paths";
import {IVRCopySchema,ivrResponse} from "../src/pbx";
describe("staged native owner menu boundaries",()=>{
  it("reserves only the exact private subtree; shared router/ad/pilot and back stay distinct",()=>{
    expect([OWNER_PRIVATE_MENU_PATH,OWNER_PRIVATE_RADIO_PATH,OWNER_PRIVATE_ASSISTANT_PATH,OWNER_PRIVATE_PILOT_PATH]).toEqual(["/0","/0/1","/0/2","/0/3"]);
    for(const p of ["/0","/0/0","/0/1","/0/2","/0/3","/0/9/1"])expect(isOwnerPrivatePath("/",p)).toBe(true);
    for(const p of ["/","/00","/01","/2","/7","/8","/9","/14","/50","/888"])expect(isOwnerPrivatePath("/",p)).toBe(false);
    expect(isOwnerPrivatePath("/99","/99/0/1")).toBe(true);
    expect(isOwnerPrivatePath("/99","/0/1")).toBe(false);
  });
  it("public personal area's zero returns to the root, not private key zero",()=>{
    const copy=IVRCopySchema.parse({});
    expect(ivrResponse("options",{isaacOptions:"0"},copy,"/")).toMatchObject({type:"goTo",goTo:"/"});
    expect(ivrResponse("languages",{isaacLanguage:"0"},copy,"/")).toMatchObject({type:"goTo",goTo:"/"});
  });
});
