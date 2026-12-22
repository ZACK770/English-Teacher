import {settings, type Env} from "./env";
import {SPEAKCALL_PHONE} from "./callbacks";
import {CH14_OWNER_PHONE} from "./pbx";
import {isOwnerPrivatePath} from "../../src/pbx-paths";

// Match the fixed SpeakCall root in scripts/private-owner-ivr-plan.py.
// Never follow provider-supplied links or retain a raw provider response.
const ROOT = "10863";
const REPORT = "ivr-route-audit:v1";
const ATTEMPTS = REPORT + ":attempts";
type Row = Record<string, unknown>;
type Route = {path:string; type:string; ownerOnly?:boolean};
const record = (x:unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const empty = (v:unknown) => v == null || v === "" || v === false || v === 0 ||
  (Array.isArray(v) && !v.length) || (record(v) && !Object.keys(v).length);
const kinds = new Set(["menu","api","stream","goTo","audioPlayer","voiceMail","hangup","transfer","simpleMenu","announcement"]);
const kind = (v:unknown) => typeof v === "string" && kinds.has(v) ? v : "unknown";

function verifiedOwner(row:Row): boolean {
  const rules = Array.isArray(row.security) ? row.security : record(row.security) ? Object.values(row.security) : [];
  if (rules.length !== 1 || !record(rules[0])) return false;
  const rule = rules[0];
  const list = Array.isArray(rule.whitelist) ? rule.whitelist : [rule.whitelist];
  if (list.length !== 1 || typeof list[0] !== "string") return false;
  const phone = list[0].trim().replace(/^\+?972/, "0");
  return phone === CH14_OWNER_PHONE && rule.securityType === "whitelist" && empty(rule.whitelistTemplate)
    && empty(rule.foreignAllowed) && rule.securityYes === "enter" && rule.securityNone === "back";
}

async function readRoutes(apiKey:string):Promise<Route[]> {
  const signal = AbortSignal.timeout(25000);
  const get = async (id?:string):Promise<Row> => {
    const url = new URL("https://api.tlivr.com/ivrFilesApi.php");
    url.searchParams.set("apiKey",apiKey);
    url.searchParams.set("action",id ? "folderSettings" : "foldersList");
    if (id) url.searchParams.set("extensionId",id);
    const res = await fetch(url,{method:"GET",redirect:"manual",headers:{Accept:"application/json","User-Agent":"speakcall-callbacks/1.0"},signal});
    if (!res.ok) throw Error();
    const data:unknown = await res.json();
    if (!record(data) || String(data.status).toUpperCase()==="ERROR") throw Error();
    return data;
  };
  const root = (await get())[ROOT];
  if (!record(root) || (root.id != null && String(root.id)!==ROOT)) throw Error();
  const routes:Route[] = [{path:"/",type:kind(root.type)}];
  const seen = new Set<string>();
  let reads = 0;
  async function walk(parent:Row,parentId:string,base:string) {
    if (empty(parent.children)) return;
    if (!record(parent.children) && !Array.isArray(parent.children)) throw Error();
    for (const [key,node] of Object.entries(parent.children)) {
      if (!record(node)) throw Error();
      const id = String(node.id ?? key);
      let details:Row|undefined;
      if (node.extension == null && /^[1-9]\d{0,11}$/.test(id)) {
        if (++reads>40) throw Error();
        details=await get(id);
        if(String(details.id)!==id || String(details.belowExtension)!==parentId) throw Error();
      }
      const digit = String(node.extension ?? details?.extension);
      // Suppress nonnumeric aliases, phone-length strings and arbitrary text.
      if (!/^[0-9]{1,3}$/.test(digit)) {
        if (isOwnerPrivatePath("/",base)) throw Error();
        continue;
      }
      const path = base + "/" + digit;
      if (seen.has(path) || seen.size >= 256 || path.split("/").length>9) throw Error();
      seen.add(path);
      const route:Route = {path,type:kind(details?.type ?? node.type)};
      if (isOwnerPrivatePath("/",path)) {
        if ((!details && ++reads>40) || !/^[1-9]\d{0,11}$/.test(id)) throw Error();
        const row = details ?? await get(id);
        if (String(row.id)!==id || String(row.extension)!==digit || String(row.belowExtension)!==parentId) throw Error();
        route.type = kind(row.type);
        route.ownerOnly = verifiedOwner(row);
      }
      routes.push(route);
      await walk(node,id,path);
    }
  }
  await walk(root,ROOT,"");
  if (!seen.has("/0")) throw Error();
  return routes;
}

export async function auditIvrRoutes(env:Env):Promise<void> {
  if (!env.TLIVR_SYSTEM_API_KEY || !settings(env).systems.some(s=>s.phone===SPEAKCALL_PHONE && s.base==="/")) return;
  const db = env.DB;
  if (await db.prepare("SELECT 1 FROM console_settings WHERE id=?").bind(REPORT).first()) return;
  // Atomic claim before any network I/O. One retry on a later cron tick,
  // even if this invocation is lost. Never store provider errors or credentials.
  const slot = Math.floor(Date.now()/300000);
  const claimed = await db.prepare("INSERT INTO console_settings(id,body) SELECT ?,json_object('count',1,'slot',?) WHERE NOT EXISTS (SELECT 1 FROM console_settings WHERE id=?) " +
    "ON CONFLICT(id) DO UPDATE SET body=json_object('count',2,'slot',?) WHERE json_extract(body,'$.count')=1 AND json_extract(body,'$.slot')<?")
    .bind(ATTEMPTS,slot,REPORT,slot,slot).run();
  if (claimed.meta.changes!==1) return;
  const report = await readRoutes(env.TLIVR_SYSTEM_API_KEY);
  await db.prepare("INSERT OR IGNORE INTO console_settings(id,body) VALUES (?,?)").bind(REPORT,JSON.stringify(report)).run();
}

// When the provider cannot enumerate the tree, verify the private entrance
// independently by its exact path. A failed read is not evidence of access.
export async function checkOwnerEntrance(env:Env) {
  const apiKey=env.TLIVR_SYSTEM_API_KEY;
  if(!apiKey || !settings(env).systems.some(s=>s.phone===SPEAKCALL_PHONE && s.base==="/"))return;
  const id="ivr-owner-entrance:v1";
  const claim=await env.DB.prepare("INSERT OR IGNORE INTO console_settings(id,body) SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM console_settings WHERE id IN (?,?))")
    .bind(id,'{"status":"started"}',REPORT,id).run();
  if(claim.meta.changes!==1)return;
  let status="unavailable";
  try {
    const params=new URLSearchParams({apiKey,action:"folderSettings",path:"/0"});
    const response=await fetch("https://api.tlivr.com/ivrFilesApi.php?"+params,{
      redirect:"manual",signal:AbortSignal.timeout(12000),headers:{Accept:"application/json","User-Agent":"speakcall-callbacks/1.0"}
    });
    if(response.ok){
      const row:unknown=await response.json();
      if(record(row) && String(row.belowExtension)===ROOT && String(row.extension)==="0"){
        status=verifiedOwner(row)?"owner_only":"unverified";
      } else status="unexpected_route";
    } else status="http_"+response.status;
  } catch { /* Do not log URLs or provider data. */ }
  await env.DB.prepare("UPDATE console_settings SET body=? WHERE id=?").bind(JSON.stringify({status}),id).run();
}
