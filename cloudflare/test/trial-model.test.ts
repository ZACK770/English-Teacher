import {expect,it} from "vitest";
import {trialEnabled,modelRoute,trialModel} from "../src/trial-model";
import type {CascadeConfig} from "../src/cascade";
it("never changes paid, direct, test, offer or non-English calls",()=>{
 const normal={offer:false,qa:false,test:false,direct:false};
 expect(trialEnabled("free","en",true,normal)).toBe(true);
 for(const mode of ["paid","pilot","unrestricted","basic","blocked"])expect(trialEnabled(mode,"en",true,normal)).toBe(false);
 for(const k of Object.keys(normal))expect(trialEnabled("free","en",true,{...normal,[k]:true})).toBe(false);
 expect(trialEnabled("free","es",true,normal)).toBe(false);
 expect(trialEnabled("free","en",false,normal)).toBe(false);
});
it("caps input and output per million only on Gemini's primary trial route",()=>{
 expect(trialModel).toBe("google/gemini-3-flash-preview");
 const config={trialRoute:true,model:trialModel} as CascadeConfig;
 expect(modelRoute(config,true)).toMatchObject({reasoning:{enabled:false},provider:{require_parameters:true,max_price:{prompt:0.50,completion:3.00}}});
 for(const route of [modelRoute(config,false),modelRoute({...config,trialRoute:false},true)])
   expect(route).toEqual({provider:{sort:"latency",allow_fallbacks:true}});
});
