import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {afterEach,expect,it,vi} from "vitest";
import {SPEAKCALL_PHONE} from "../src/callbacks";
import {CH14_OWNER_PHONE} from "../src/pbx";
import type {Env} from "../src/env";
import {auditIvrRoutes,checkOwnerEntrance} from "../src/ivr-route-audit";

const root=readFileSync("../scripts/private-owner-ivr-plan.py","utf8").match(/"root": "(\d+)"/)![1];
const key="ivr-route-audit:v1";
const dbs:DatabaseSync[]=[];
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();for(const d of dbs.splice(0))d.close();});
function fixture(){
  const sql=new DatabaseSync(":memory:");
  dbs.push(sql);
  sql.exec("CREATE TABLE console_settings(id TEXT PRIMARY KEY,body TEXT NOT NULL)");
  const DB={prepare(query:string){
    const statement=sql.prepare(query);
    return {bind:(...args:(string|number)[])=>({
      first:async()=>statement.get(...args),
      run:async()=>({meta:statement.run(...args)}),
    })};
  }} as unknown as Env["DB"];
  const env={DB,TLIVR_SYSTEM_API_KEY:"synthetic",TLIVR_SYSTEM_PHONE:SPEAKCALL_PHONE,TLIVR_PROJECT_PATH:"/"} as Env;
  return {env,sql,read:()=>sql.prepare("SELECT body FROM console_settings WHERE id=?").get(key)?.body};
}
const rule={securityType:"whitelist",securityYes:"enter",securityNone:"back",whitelist:[CH14_OWNER_PHONE],foreignAllowed:false,whitelistTemplate:[]};
const tree={[root]:{type:"menu",children:{
  11:{extension:"0",children:{12:{extension:"2",children:{}}}},
  13:{extension:"1",type:"api",name:"hidden"},
  14:{extension:"0123456789",type:"menu"},
  15:{extension:"3",type:"sensitive"},
}}};
function provider(security:unknown) {
  const mock=vi.fn(async (url:URL,options:RequestInit)=>{
    expect(url.origin+url.pathname).toBe("https://api.tlivr.com/ivrFilesApi.php");
    expect(options).toMatchObject({method:"GET",redirect:"manual",signal:expect.any(AbortSignal)});
    const id=url.searchParams.get("extensionId");
    expect(url.searchParams.get("action")).toBe(id?"folderSettings":"foldersList");
    if(!id)return Response.json(tree);
    expect(["11","12"]).toContain(id);
    return Response.json({id,belowExtension:id==="11"?root:"11",extension:id==="11"?"0":"2",
      security:id==="11"?{s:rule}:security,type:id==="11"?"menu":"stream",settings:{secret:"hidden"}});
  });
  vi.stubGlobal("fetch",mock);
  return mock;
}
it("reports only safe route metadata and audits the private descendants once",async()=>{
  const {env,read}=fixture();
  const mock=provider([{...rule,whitelist:[CH14_OWNER_PHONE,"extra"]}]);
  await Promise.all([auditIvrRoutes(env),auditIvrRoutes(env)]);
  await auditIvrRoutes(env);
  expect(mock).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(read()))).toEqual([{path:"/",type:"menu"},{path:"/0",type:"menu",ownerOnly:true},
    {path:"/0/2",type:"stream",ownerOnly:false},{path:"/1",type:"api"},{path:"/3",type:"unknown"}]);
});
it("requires an exact single fail-closed rule at each child",async()=>{
  for(const security of [[],[rule,rule],[{...rule,foreignAllowed:true}],[{...rule,securityNone:"enter"}],[{...rule,whitelistTemplate:["x"]}]]){
    const {env,read}=fixture();
    provider(security);
    await auditIvrRoutes(env);
    expect(JSON.parse(String(read()))[2].ownerOnly).toBe(false);
  }
});
it("does not follow redirects, limits attempts and skips unrelated systems",async()=>{
  const {env,read}=fixture();
  const mock=vi.fn(async()=>Response.redirect("https://example.org",302));
  vi.stubGlobal("fetch",mock);
  await auditIvrRoutes({...env,TLIVR_SYSTEM_PHONE:"other"});
  await auditIvrRoutes({...env,TLIVR_PROJECT_PATH:"/99"});
  await auditIvrRoutes({...env,TLIVR_SYSTEM_API_KEY:undefined});
  expect(mock).not.toHaveBeenCalled();
  const now=vi.spyOn(Date,"now").mockReturnValue(0);
  await expect(auditIvrRoutes(env)).rejects.toThrow();
  await auditIvrRoutes(env);
  now.mockReturnValue(600000);
  await expect(auditIvrRoutes(env)).rejects.toThrow();
  now.mockReturnValue(1200000);
  await auditIvrRoutes(env);
  expect(mock).toHaveBeenCalledTimes(2);
  expect(read()).toBeUndefined();
});
it("rejects a different provider tree before reading any settings",async()=>{
  const {env,read}=fixture();
  const mock=vi.fn(async()=>Response.json({wrong:{children:{}}}));
  vi.stubGlobal("fetch",mock);
  await expect(auditIvrRoutes(env)).rejects.toThrow();
  expect(mock).toHaveBeenCalledTimes(1);
  expect(read()).toBeUndefined();
});

it("checks only /0 once when the full report is unavailable",async()=>{
 const {env,sql}=fixture();
 const request=vi.fn(async()=>Response.json({extension:"0",belowExtension:root,security:[rule]}));
 vi.stubGlobal("fetch",request);
 await checkOwnerEntrance(env);await checkOwnerEntrance(env);
 expect(request).toHaveBeenCalledOnce();
 expect(sql.prepare("SELECT body FROM console_settings WHERE id='ivr-owner-entrance:v1'").get()?.body).toBe('{"status":"owner_only"}');
});
