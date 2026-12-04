import { describe,it,expect,vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { BusinessStore } from "../src/business";
import { googleSchoolSpeech, schoolVoiceTierForCall } from "../src/school-voice-tiers";

describe("school voice tier entitlement",()=>{
  it("enforces Google-only speech for each effective school mix without changing model, STT or input object",()=>{
    const current={model:"google/gemini-3-flash-preview",voice:"Amos",speech:"inworld" as const,sonioxKey:"synthetic-stt",openrouterKey:"synthetic-model",inworldKey:"synthetic-tts",fallbackGoogleKey:"synthetic-google",speed:1.2,endpointMs:700,temperature:.4,fallbackVoices:[{provider:"soniox" as const,voice:"Adrian" as const}]};
    const effective=googleSchoolSpeech(current);
    expect(effective).toMatchObject({model:current.model,sonioxKey:current.sonioxKey,openrouterKey:current.openrouterKey,endpointMs:700,speed:1.2,temperature:.4,speech:"google",speechLanguage:"mixed",voice:"chirp-mix-charon",googleOnlySpeech:true,googleKey:"synthetic-google",inworldKey:"",fallbackVoices:[{provider:"google",voice:"chirp-mix-orus"}]});
    expect(current).toMatchObject({speech:"inworld",voice:"Amos",inworldKey:"synthetic-tts",fallbackVoices:[{provider:"soniox"}]});
    expect(googleSchoolSpeech({...current,speech:"google",voice:"chirp-mix-orus"})).toMatchObject({voice:"chirp-mix-orus",fallbackVoices:[{provider:"google",voice:"chirp-mix-charon"}]});
  });
  it("requires active unheld real-money school reservation and allows prepaid zero-price later periods",async()=>{
    const db=new DatabaseSync(":memory:");
    try{
      db.exec(`CREATE TABLE sales_receipts(id TEXT,product TEXT,amount_ils INTEGER,subscription_id TEXT,valid_from TEXT,expires_at TEXT,payment_reversed_at TEXT);
        CREATE TABLE subscriptions(id TEXT,status TEXT,access_suspended_at TEXT);
        CREATE TABLE standing_orders(entitlement_id TEXT,state TEXT,last_refusal_at TEXT,first_order_id TEXT);
        CREATE TABLE payment_orders(id TEXT,receipt_id TEXT);
        CREATE TABLE usage_allocations(call_id TEXT,product TEXT,receipt_id TEXT,reserved_seconds INTEGER,billed_seconds INTEGER);
        INSERT INTO subscriptions VALUES ('prepaid','active',NULL),('gift','active',NULL),('paused','paused',NULL),('refusal','active',NULL),('reversed-historical','active',NULL);
        INSERT INTO standing_orders VALUES ('refusal','past_due','2026-12-01',NULL);
        INSERT INTO sales_receipts VALUES
        ('purchase','school',59,NULL,'2026-12-01','2027-01-01',NULL),('gift','school',0,'gift','2026-12-01','2027-01-01',NULL),
        ('expired','school',59,NULL,'2026-10-01','2026-11-01',NULL),('future','school',59,NULL,'2026-12-31','2027-01-31',NULL),
        ('reversed','school',59,NULL,'2026-12-01','2027-01-01','2026-12-02'),('paused','school',59,'paused','2026-12-01','2027-01-01',NULL),
        ('refusal','school',59,'refusal','2026-12-01','2027-01-01',NULL),('other','translator',59,NULL,'2026-12-01','2027-01-01',NULL),
        ('prepaid-1','school',354,'prepaid','2026-11-01','2026-12-01',NULL),('prepaid-2','school',0,'prepaid','2026-12-01','2027-01-01',NULL),
        ('reversed-1','school',354,'reversed-historical','2026-11-01','2026-12-01','2026-11-30'),('reversed-2','school',0,'reversed-historical','2026-12-01','2027-01-01',NULL);
        INSERT INTO usage_allocations SELECT id,product,id,120,NULL FROM sales_receipts;
        INSERT INTO usage_allocations VALUES ('free','school',NULL,120,NULL),('empty','school','purchase',0,NULL),('finished','school','purchase',120,60);`);
      const adapter={prepare:(sql:string)=>({bind:(...args:string[])=>({first:async()=>db.prepare(sql).get(...args)??null})})} as unknown as D1Database;
      const store=new BusinessStore(adapter);
      const at="2026-12-03";
      expect(await store.hasPaidSchoolReservation("purchase",at)).toBe(true);
      expect(await store.hasPaidSchoolReservation("prepaid-2",at)).toBe(true);
      for(const call of ["gift","expired","future","reversed","paused","refusal","other","free","empty","finished","reversed-2","missing"])
        expect(await store.hasPaidSchoolReservation(call,at),call).toBe(false);
      expect(await store.hasPaidSchoolReservation("purchase","2027-01-01")).toBe(false);
    }finally{db.close();}
  });
  it("uses paid only for real reserved purchase and preserves special modes",async()=>{
    const exceptions={ad:false,offer:false,qa:false}, paid=vi.fn(async()=>true), gift=vi.fn(async()=>false);
    expect(await schoolVoiceTierForCall("paid",exceptions,paid)).toBe("paid");
    expect(await schoolVoiceTierForCall("paid",exceptions,gift)).toBe("interest");
    expect(await schoolVoiceTierForCall("free",exceptions,paid)).toBe("interest");
    expect(await schoolVoiceTierForCall("paid", {...exceptions,ad:true},paid)).toBe("interest");
    expect(await schoolVoiceTierForCall("paid", {...exceptions,offer:true},paid)).toBeNull();
    expect(await schoolVoiceTierForCall("paid", {...exceptions,qa:true},paid)).toBeNull();
    for(const mode of ["basic","pilot","unrestricted","busy","blocked","payment_failed"])
      expect(await schoolVoiceTierForCall(mode,exceptions,paid)).toBeNull();
    expect(await schoolVoiceTierForCall("paid",exceptions,async()=>{throw Error("db error");})).toBe("interest");
    expect(paid).toHaveBeenCalledOnce();
  });
});
