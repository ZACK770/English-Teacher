import {describe,expect,it,vi} from "vitest";
import type {BusinessStore} from "../src/business";
import {salesFaqResponse, FAQ_SALES_PROMPT, FAQ_MENU, FAQ_RETURN} from "../src/ivr-sales-faq";
import {schoolFaqCatalog} from "../src/school-faq";
import {PRICING_PACKAGES} from "../../src/pricing";

const catalog = PRICING_PACKAGES.map(p => p.id === "school-step" ? {...p,minutes:180,monthly_minutes:180} : p);
function setup(menu = "isaacSinglePackage", keys = "0,1,8,9") {
  let saved:Record<string,any> = {};
  let introAvailable = true;
  let order = false;
  const b = {loadContext:async()=>saved,saveContext:async(_:string,v:Record<string,any>)=>{saved={...saved,...v}}} as unknown as BusinessStore;
  const ordinary = vi.fn(async (_p:Record<string,string>)=>({type:"simpleMenu",name:menu,enabledKeys:keys,files:[{fileLink:"https://example.test/catalog.wav"}]}));
  const act = (p:Record<string,string> = {}, person="owner")=>salesFaqResponse(b,"/99",{PBXcallId:"synthetic",...p},person,
    async()=>schoolFaqCatalog(catalog,true,introAvailable),async()=>order,ordinary);
  return {act,ordinary,setAvailable:(value:boolean)=>introAvailable=value,setOrder:(value:boolean)=>order=value};
}

describe("inbound package FAQ keypad",()=>{
  it("adds only a free key and leaves legacy recording and all service keys intact",async()=>{
    const f=setup();
    expect(await f.act()).toMatchObject({enabledKeys:"0,1,8,9,7",files:[{fileLink:"https://example.test/catalog.wav"},{text:FAQ_SALES_PROMPT}]});
    expect(await f.act({isaacSinglePackage:"7"})).toMatchObject({name:"isaacSalesFaq",enabledKeys:"0,1,2,3",files:[{text:FAQ_MENU}]});
    expect(f.ordinary).toHaveBeenCalledTimes(1);
  });
  it("reads fresh eligibility for terms, without creating any purchase",async()=>{
    const f=setup(); await f.act(); await f.act({isaacSinglePackage:"7"});
    const yes=await f.act({isaacSalesFaq:"1"});
    expect(yes.files[0].text).toContain("180 דקות"); expect(yes.files[0].text).toContain("25 שקלים");
    expect(yes.files[1].text).toBe(FAQ_RETURN); expect(yes.enabledKeys).toBe("0,9");
    await f.act({isaacSalesFaqBack:"0"}); f.setAvailable(false);
    expect((await f.act({isaacSalesFaq:"1"})).files[0].text).not.toContain("25 שקלים");
    expect(await f.act({isaacSalesFaqBack:"9"})).toMatchObject({type:"goTo",goTo:"/99/4"});
    expect(f.ordinary).toHaveBeenCalledTimes(1);
  });
  it("returns to the full catalog when entered from single mode's all-packages menu",async()=>{
    const f=setup("isaacPackage","0,1,2,3,4,5,9");
    await f.act({isaacSinglePackage:"9"}); await f.act({isaacSinglePackage:"9",isaacPackage:"7"});
    const back=await f.act({isaacSalesFaq:"0"});
    expect(back.name).toBe("isaacPackage");
    expect(back.removeParams).not.toContain("isaacSinglePackage");
    expect(f.ordinary.mock.calls.at(-1)?.[0]).toMatchObject({isaacSinglePackage:"9"});
  });
  it("does not steal a package-selection key or accept another customer's FAQ state",async()=>{
    const f=setup("isaacPackage","0,1,2,3,4,5,6,7,9");
    expect((await f.act()).files).toEqual([{fileLink:"https://example.test/catalog.wav"}]);
    await f.act({isaacPackage:"7"}); expect(f.ordinary).toHaveBeenCalledTimes(2);
    const g=setup(); await g.act(); await g.act({isaacSinglePackage:"7"},"other");
    expect(g.ordinary).toHaveBeenCalledTimes(2);
  });
  it("does not intercept payment or hangup callbacks even with a stale FAQ state",async()=>{
    const f=setup(); await f.act(); await f.act({isaacSinglePackage:"7"});
    f.setOrder(true); await f.act({isaacSalesFaq:"1",isaacPayStatus:"OK"});
    expect(f.ordinary.mock.calls.at(-1)?.[0]).toMatchObject({isaacPayStatus:"OK"});
    await f.act({PBXcallStatus:"HANGUP"}); expect(f.ordinary.mock.calls.at(-1)?.[0]).toMatchObject({PBXcallStatus:"HANGUP"});
  });
});
