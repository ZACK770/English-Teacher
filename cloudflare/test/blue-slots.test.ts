import {expect,it} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {claimBlueSql,reserveBlue} from "../src/blue-slots";
import type {Env} from "../src/env";

it("shares ten slots across 20 calls and reclaims them on hangup or lease cleanup",()=>{
  const db=new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE active_calls(call_id TEXT PRIMARY KEY,owner_id TEXT,lease_expires_at REAL);");
  db.exec(readFileSync("migrations/0041_blue_slots.sql","utf8"));
  const claim=db.prepare(claimBlueSql);
  for(let i=0;i<20;i++)db.prepare("INSERT INTO active_calls VALUES(?,?,100)").run(String(i),"owner");
  expect(claim.run("0","other",0).changes).toBe(0);
  expect(claim.run("0","owner",101).changes).toBe(0);
  for(let i=0;i<20;i++)expect(claim.run(String(i),"owner",0).changes).toBe(i<10?1:0);
  db.exec("DELETE FROM active_calls WHERE call_id='1'");
  expect(claim.run("10","owner",0).changes).toBe(1);
  db.exec("DELETE FROM active_calls");
  expect(db.prepare("select count(*) n from blue_slots").get()?.n).toBe(0);
  db.close();
});
it("fails closed on storage failure",async()=>{
  expect(await reserveBlue({BLUE_TTS_URL:"test",BLUE_TTS_TOKEN:"test"} as Env,"c","o")).toBe(false);
});
