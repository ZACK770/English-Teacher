import {z} from "zod";
import {type Env, HttpError, sha256Hex} from "./env";

const messages=z.array(z.discriminatedUnion("role",[
  z.object({role:z.literal("user"),content:z.string().trim().min(1).max(700)}).strict(),
  z.object({role:z.literal("assistant"),content:z.string().trim().min(1).max(1200)}).strict()
])).min(1).max(9).refine(items=>items.length%2===1 && items.every((t,i)=>t.role===(i%2?"assistant":"user")));
const schema=z.object({messages}).strict();

export async function localChat(request:Request,env:Env):Promise<Response>{
  if(request.method!=="POST")throw new HttpError(405,"POST required");
  const parsed=schema.safeParse(await request.json().catch(()=>null));
  if(!parsed.success)throw new HttpError(422,"הודעת הצ׳אט אינה תקינה");
  if(!env.BLUE_TTS_URL || !env.BLUE_TTS_TOKEN)throw new HttpError(503,"המנוע המקומי אינו מוגדר");
  const url=new URL(env.BLUE_TTS_URL);
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/assistant-blue-v3/speech")
    throw new HttpError(503,"כתובת המנוע אינה זמינה");
  url.pathname="/assistant-blue-v3/local-chat";
  const turns=parsed.data.messages;
  while(turns.length>1 && turns.reduce((sum,m)=>sum+m.content.length,0)>2900)turns.splice(0,2);
  const key=await sha256Hex("local-chat-v1:"+env.BLUE_TTS_TOKEN.trim());
  const cancel=new AbortController();
  // workerd rejects redirect:"error" before opening a connection. Return 3xx
  // to the non-OK check below without forwarding the gateway credential.
  const response=await fetch(url,{method:"POST",redirect:"manual",
    signal:AbortSignal.any([request.signal,AbortSignal.timeout(145000),cancel.signal]),
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify({stream:true,max_tokens:200,temperature:0.25,top_p:0.85,
      messages:[{role:"system",content:"You are a helpful conversational assistant. Reply concisely in the user's language. For Hebrew questions use natural Hebrew. Use English when requested. Never switch to unrelated languages. You are a standalone test model with no access to customer accounts or tools."},...turns]})
  }).catch(()=>null);
  if(!response?.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")){
    await response?.body?.cancel().catch(()=>{});
    throw new HttpError(503,"המנוע המקומי לא השיב. נסו שוב בעוד רגע.");
  }
  const decoder=new TextDecoder(), encoder=new TextEncoder();
  let pending="",ended=false;
  const stream=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(bytes,controller){
      pending+=decoder.decode(bytes,{stream:true});
      const lines=pending.split("\n");
      pending=lines.pop()??"";
      for(const line of lines){
        if(!line.startsWith("data:"))continue;
        const data=line.slice(5).trim();
        if(data==="[DONE]"){ended=true;continue;}
        const event=JSON.parse(data);
        if(event.error)throw Error("model error");
        const delta=event.choices?.[0]?.delta?.content;
        if(typeof delta==="string" && delta)controller.enqueue(encoder.encode(delta));
      }
    },
    flush(){if(!ended)throw Error("incomplete response");}
  }));
  return new Response(stream,{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"private, no-store, no-transform","X-Content-Type-Options":"nosniff"}});
}
