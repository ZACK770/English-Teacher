import {BLUE_VOICES, isBlueVoice} from "../src/blue-voices";
import {DatabaseSync} from "node:sqlite";
import {afterEach, expect, it} from "vitest";
import type {Env} from "../src/env";
import {loadTeacherVoice, saveTeacherVoice} from "../src/teacher-voice-store";

const opened: DatabaseSync[] = [];
afterEach(() => { for (const sql of opened.splice(0)) sql.close(); });
function fixture() {
  const sql = new DatabaseSync(":memory:");
  opened.push(sql);
  sql.exec("CREATE TABLE console_settings(id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  const db = {prepare(query: string) {
    const statement = sql.prepare(query);
    return {bind: (...args: string[]) => ({
      first: async () => statement.get(...args),
      run: async () => ({meta: statement.run(...args)}),
    })};
  }} as unknown as Env["DB"];
  return {db, sql};
}

it("isolates shared bots by account and preserves other profile choices and learner settings", async () => {
  const {db, sql} = fixture();
  sql.prepare("INSERT INTO console_settings VALUES(?,?)").run("ivr:preferences:account-a", '{"pace":"slow"}');
  await saveTeacherVoice(db, "account-a", "isaac-basic", "noa");
  expect(await loadTeacherVoice(db, "account-b", "isaac-basic")).toBeUndefined();
  expect(await loadTeacherVoice(db, "account-a", "isaac-advanced")).toBeUndefined();
  await saveTeacherVoice(db, "account-b", "isaac-basic", "noa");
  await saveTeacherVoice(db, "account-a", "isaac-advanced", "noa");
  await saveTeacherVoice(db, "account-a", "isaac-basic", "daniel");
  expect(await loadTeacherVoice(db, "account-b", "isaac-basic")).toBe("noa");
  expect(await loadTeacherVoice(db, "account-a", "isaac-advanced")).toBe("noa");
  expect(await loadTeacherVoice(db, "account-a", "isaac-basic")).toBe("daniel");
  const row = sql.prepare("SELECT body FROM console_settings WHERE id=?").get("ivr:preferences:account-a");
  expect(JSON.parse(String(row?.body))).toEqual({pace:"slow", teacher_voices:{"isaac-basic":"daniel","isaac-advanced":"noa"}});
});

it("round-trips every supported Blue voice and rejects untrusted IDs without changing the selection", async () => {
  const {db} = fixture();
  expect(BLUE_VOICES).toEqual({
    noa:"נועה", daniel:"דניאל", adam:"אדם", david:"דוד",
    jonathan:"יונתן", ethan:"איתן", michael:"מיכאל", ariel:"אריאל",
    maya:"מאיה",shira:"שירה",tamar:"תמר",sara:"שרה",yael:"יעל",emma:"אמה",lily:"לילי",
  });
  for (const id of Object.keys(BLUE_VOICES)) {
    if (!isBlueVoice(id)) throw new Error("catalog voice rejected");
    await saveTeacherVoice(db, "account-a", "basic", id);
    expect(await loadTeacherVoice(db, "account-a", "basic")).toBe(id);
  }
  for (const value of ["constructor", "__proto__", "toString", "Noa", "adam ", "אדם", null, undefined, ["noa"], {}]) {
    expect(isBlueVoice(value)).toBe(false);
    await saveTeacherVoice(db, "account-a", "basic", value as never);
  }
  expect(await loadTeacherVoice(db, "account-a", "basic")).toBe("lily");
});

it("never persists an unscoped, anonymous or phone-based choice", async () => {
  const {db, sql} = fixture();
  for (const invalid of ["", "anonymous-123", "shared", "default", "private", "guest", "0500000000", "+12345678900", 'x".y']) {
    await saveTeacherVoice(db, invalid, "isaac-basic", "noa");
    await saveTeacherVoice(db, "account-a", invalid, "noa");
    expect(await loadTeacherVoice(db, invalid, "isaac-basic")).toBeUndefined();
    expect(await loadTeacherVoice(db, "account-a", invalid)).toBeUndefined();
  }
  expect(sql.prepare("SELECT count(*) AS n FROM console_settings").get()?.n).toBe(0);
});

it("tolerates invalid data on read and reports failed writes without replacing invalid settings", async () => {
  const {db, sql} = fixture();
  for (const body of ['{"teacher_voices":{"basic":"other"}}', '{"teacher_voices":false}', "broken"]) {
    sql.prepare("INSERT OR REPLACE INTO console_settings VALUES(?,?)").run("ivr:preferences:account-a", body);
    expect(await loadTeacherVoice(db, "account-a", "basic")).toBeUndefined();
  }
  await expect(saveTeacherVoice(db, "account-a", "basic", "noa")).rejects.toThrow();
  expect(sql.prepare("SELECT body FROM console_settings").get()?.body).toBe("broken");
  sql.exec("DROP TABLE console_settings");
  expect(await loadTeacherVoice(db, "account-a", "basic")).toBeUndefined();
  await expect(saveTeacherVoice(db, "account-a", "basic", "noa")).rejects.toThrow();
});

it("stores only the model estimate separately from chosen teacher", async()=>{
  const {saveVoiceEstimate}=await import("../src/teacher-voice-store");
  const {db,sql}=fixture();
  await saveTeacherVoice(db,"account-a","basic","noa");
  await saveVoiceEstimate(db,"account-a","basic","male");
  await saveVoiceEstimate(db,"anonymous-x","basic","female");
  expect(sql.prepare("SELECT json_extract(body,'$.voice_estimate') AS value FROM console_settings").all()).toEqual([{value:"male"}]);
  expect(await loadTeacherVoice(db,"account-a","basic")).toBe("noa");
});
