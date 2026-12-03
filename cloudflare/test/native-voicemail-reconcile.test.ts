import {describe,it,expect,vi} from "vitest";
import {nativeServiceFolderMatches,nativeServiceMessages,reconcileNativeServiceVoicemail} from "../src/native-voicemail-reconcile";
import type {Env} from "../src/env";
const folder={id:18367,belowExtension:10996,extension:"1",type:"record",trash:0,disabled:0,settings:{target:"here",hangupSave:"yes",recSendEmail:"no"}};
const message={id:1,ivrName:"sample-recorded-file",belowExtension:18367,trash:0,disabled:0,time:"1796000000",details:{phone:"0500000001",callId:"provider-call-1",duration:"5"}};
describe("native voicemail read-only reconciliation gate",()=>{
  it("requires exact verified folder and native recording settings",()=>{
    expect(nativeServiceFolderMatches(folder)).toBe(true);
    expect(nativeServiceFolderMatches({...folder,id:10996})).toBe(false);
    expect(nativeServiceFolderMatches({...folder,settings:{...folder.settings,target:"other"}})).toBe(false);
    expect(nativeServiceFolderMatches({...folder,settings:{...folder.settings,hangupSave:"no"}})).toBe(false);
  });
  it("accepts only actual same-folder recorded metadata, not static prompt assets or trashed/foreign files",()=>{
    const {items,invalid}=nativeServiceMessages([message,message,{...message,trash:1},{...message,id:2,belowExtension:10996,ivrName:"foreign"},{...message,id:3,details:null,ivrName:"static-prompt"}]);
    expect(items).toHaveLength(1);expect(items[0]).toMatchObject({file:"sample-recorded-file",callId:"provider-call-1",duration:5});
    expect(invalid).toBe(2);
    expect(nativeServiceMessages([{...message,id:1510200,name:"speakcall-native-voicemail-48762dc3d9df",details:null}])).toEqual({items:[],invalid:0});
    expect(nativeServiceMessages([{...message,details:{...message.details,duration:"0"}}]).items).toEqual([]);
  });
  it("is default-disabled before reading provider or database",async()=>{
    const fetch=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("unexpected"));
    try{expect(await reconcileNativeServiceVoicemail({} as Env)).toEqual({enabled:false,queued:0,invalid:0});expect(fetch).not.toHaveBeenCalled();}
    finally{fetch.mockRestore();}
  });
});
