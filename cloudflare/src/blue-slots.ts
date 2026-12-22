import type {Env} from "./env";

// Both voice surfaces share ten reservations. One serialized D1 statement
// checks ownership and capacity. Deleting the parent call releases the slot.
export const claimBlueSql = `
INSERT OR IGNORE INTO blue_slots(call_id,owner_id)
SELECT call_id,owner_id FROM active_calls
WHERE call_id=? AND owner_id=? AND lease_expires_at>?
AND (SELECT COUNT(*) FROM blue_slots)<10`;

export async function reserveBlue(env:Env,callId:string,ownerId:string):Promise<boolean>{
  if(!env.BLUE_TTS_URL || !env.BLUE_TTS_TOKEN)return false;
  try{
    const result=await env.DB.prepare(claimBlueSql).bind(callId,ownerId,Date.now()/1000).run();
    return result.meta.changes===1;
  }catch{return false;}
}
