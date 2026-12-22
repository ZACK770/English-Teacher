import { URL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { encodeUlaw } from "../src/recordings";
import { ServiceRecording } from "../src/service-recording";
import type { ServiceVoiceAdmission } from "../src/service-voice-admission";

const admission: ServiceVoiceAdmission = {
  customerId:"owner", callerHash:"synthetic", base:"/", source:"service", expires:Date.now()+60000, runs:1, state:"consumed",
};
let sql: DatabaseSync, env: Env;
const objects = new Map<string,Uint8Array>();
const pcm = (sample: number) => new Uint8Array(new Int16Array(4000).fill(sample).buffer);
const rows = () => sql.prepare("SELECT * FROM call_recordings ORDER BY call_id").all();

beforeEach(() => {
  sql = new DatabaseSync(":memory:");
  objects.clear();
  sql.exec(readFileSync(new URL("../migrations/0024_call_recordings.sql",import.meta.url),"utf8"));
  sql.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY);
    CREATE TABLE call_customers(call_id TEXT PRIMARY KEY, customer_id TEXT, channel TEXT);
    INSERT INTO customers VALUES ('owner');
    INSERT INTO call_customers VALUES ('pbx','owner','phone');`);
  env = {
    RECORD_PHONE_CALLS:"1",
    DB:{prepare:(query:string)=>({bind:(...args:string[])=>({
      first:async()=>sql.prepare(query).get(...args), run:async()=>sql.prepare(query).run(...args),
    })})},
    VOICEMAIL_AUDIO:{
      put:vi.fn(async (k:string,data:Uint8Array)=>objects.set(k,data.slice())),
      delete:vi.fn(async (k:string)=>objects.delete(k)),
    },
  } as unknown as Env;
});
afterEach(()=>sql.close());

function sample(a:ServiceVoiceAdmission=admission) {
  const r=new ServiceRecording(env,"pbx",a);
  r.send(pcm(1000),"שלום, איך אפשר לעזור?");
  r.receive(pcm(-1000),"כמה עולה מנוי?");
  r.send(pcm(500),"מנוי סטארט עולה 59 שקלים לחודש.");
  return r;
}

describe("service assistant CRM audio",()=>{
  it("stores played and recognized audio in order, without a fabricated lesson",async()=>{
    const r=sample();
    await Promise.all([r.finish(),r.finish()]);
    expect(rows()).toMatchObject([{call_id:"service-faq:1:pbx",profile_id:"service-faq",customer_id:"owner",bytes:12000,duration_ms:1500}]);
    const bytes=objects.get(String(rows()[0].r2_key))!;
    for(const [i,s] of [1000,-1000,500].entries())
      expect(bytes.subarray(i*4000,(i+1)*4000).every(x=>x===encodeUlaw(s))).toBe(true);
    expect(env.VOICEMAIL_AUDIO!.put).toHaveBeenCalledTimes(1);
  });
  it("keeps both visits independent and cannot overwrite a lesson or a prior recording",async()=>{
    sql.exec("INSERT INTO call_recordings VALUES('pbx','lesson','owner','lesson-key',8000,1000,'now')");
    await sample().finish();
    await sample().finish();
    await sample({...admission,source:"sales",runs:2}).finish();
    expect(rows().map(r=>r.call_id)).toEqual(["pbx","service-faq:1:pbx","service-faq:2:pbx"]);
    expect(rows()[0].r2_key).toBe("lesson-key");
    expect(objects.size).toBe(2);
  });
  it("drops payment details, spoken digits, contact data and empty ASR turns",async()=>{
    const r=sample();
    for (const text of ["","מספר כרטיס האשראי שלי","אחת שתיים שלוש","הקוד 123","my number is four five six","פרטים user@example.test","המספר ٤١١١ ١١١١ ١١١١ ١١١١"])
      r.receive(pcm(2500),text);
    r.send(pcm(2500),"המספר שלך הוא 4111 1111 1111 1111");
    r.send(pcm(2500),"קוד אימות 123");
    await r.finish();
    expect(rows()[0].bytes).toBe(12000);
    expect([...objects.values()][0].includes(encodeUlaw(2500))).toBe(false);
  });
  it("requires explicit recording opt-in, consumed admission and a matching verified phone customer",async()=>{
    for (const change of [{customerId:"other"},{customerId:"anonymous-1"},{state:"pending" as const},{runs:0}])
      await sample({...admission,...change}).finish();
    env.RECORD_PHONE_CALLS="0";
    await sample().finish();
    env.RECORD_PHONE_CALLS="1";
    const r=sample();
    sql.exec("UPDATE call_customers SET channel='web'");
    await r.finish();
    expect(rows()).toEqual([]);
    expect(env.VOICEMAIL_AUDIO!.put).not.toHaveBeenCalled();
  });
});
