import { describe,it,expect,vi } from 'vitest';
import { channelFallbackPcm, YiddishChannel, yiddishPreview, yiddishVoices } from '../src/yiddish-channel';
import { b64encode, wav } from '../src/audio';
import type { Env } from '../src/env';
import pilot from '../src/pbx-pilot-entry';
const env={YIDDISH_TOOLS_API_KEY:'test-secret',PBX_PILOT_OPENROUTER_KEY:'test-model',YIDDISH_CHANNEL_TOKEN:'test-token'} as Env;
describe('isolated Yiddish channel',()=>{
 it('has all nineteen voice choices',()=>expect(yiddishVoices).toHaveLength(19));
 it('persists only channel settings without returning the token',async()=>{
  const values=new Map();const channel=new YiddishChannel({storage:{get:async(k:string)=>values.get(k),put:async(k:string,v:unknown)=>values.set(k,v)}} as unknown as DurableObjectState,env);
  const result=await channel.fetch(new Request('https://internal.invalid/settings',{method:'PUT',body:JSON.stringify({voice:'mottel',token:'new-secret-token',speechKey:'private-speech-key',modelKey:'private-model-key'})}));expect(result.status).toBe(200);expect(await result.json()).toMatchObject({voice:'mottel',configured:true});
  const read=await channel.fetch(new Request('https://internal.invalid/settings'));const snapshot=await read.text();expect(snapshot).not.toContain('new-secret-token');expect(snapshot).not.toContain('private-speech-key');expect(snapshot).not.toContain('private-model-key');expect(JSON.parse(snapshot)).toMatchObject({speechKeySaved:true,modelKeySaved:true});await channel.fetch(new Request('https://internal.invalid/settings',{method:'PUT',body:JSON.stringify({voice:'shimi'})}));expect(values.get('config')).toMatchObject({voice:'shimi',token:'new-secret-token',speechKey:'private-speech-key',modelKey:'private-model-key'});
  expect((await channel.fetch(new Request('https://internal.invalid/settings',{method:'PUT',body:JSON.stringify({voice:'unknown'})}))).status).toBe(400);
 });
 it('persists ordered fallback voices only for the selected channel and restores the unset state',async()=>{
  const make=()=>{const values=new Map();return new YiddishChannel({storage:{get:async(k:string)=>values.get(k),put:async(k:string,v:unknown)=>values.set(k,v)}} as unknown as DurableObjectState,env);};
  const first=make(), second=make();
  const url='https://internal.invalid/settings';
  const voices=[{provider:'soniox',voice:'Adrian'},{provider:'google',voice:'he-IL-Standard-B'}];
  const save=(body:object)=>first.fetch(new Request(url,{method:'PUT',body:JSON.stringify(body)}));
  expect((await save({fallbackVoices:[{provider:'invalid',voice:'Adrian'}]})).status).toBe(400);
  expect(await (await save({fallbackVoices:voices})).json()).toMatchObject({fallbackVoices:voices,voice:'avrumi'});
  expect(await (await first.fetch(new Request(url))).json()).toMatchObject({fallbackVoices:voices});
  expect(await (await second.fetch(new Request(url))).json()).not.toHaveProperty('fallbackVoices');
  expect(await (await save({rollback:true})).json()).not.toHaveProperty('fallbackVoices');
 });
 it('marks a partial reply incomplete and switches providers only for the next reply',async()=>{
  const pcm=Uint8Array.of(1,0,2,0);
  const partial=JSON.stringify({result:{audioContent:b64encode(pcm)}})+'\n'+JSON.stringify({error:true})+'\n';
  const mock=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(partial)).mockResolvedValueOnce(new Response(pcm));
  const config={speech:'inworld',voice:'Amos',fallbackVoices:[{provider:'soniox',voice:'Adrian'}]} satisfies Parameters<typeof channelFallbackPcm>[1];
  const route={index:-1}, incomplete=vi.fn();
  const read=async()=>{
   const frames=[];
   for await(const frame of channelFallbackPcm({...env,PBX_PILOT_INWORLD_KEY:'mock-primary',PBX_PILOT_SONIOX_KEY:'mock-backup'},config,'שלום',new AbortController().signal,route,()=>{},incomplete))frames.push(frame);
   return frames;
  };
  try{
   expect(await read()).toEqual([pcm]);
   expect(incomplete).toHaveBeenCalledOnce();
   expect(mock).toHaveBeenCalledOnce();
   expect(await read()).toEqual([pcm]);
   expect(mock.mock.calls[1][0]).toBe('https://tts-rt.soniox.com/tts');
   expect(incomplete).toHaveBeenCalledOnce();
  }finally{mock.mockRestore();}
 });
 it('clones a channel configuration without its phone token, once',async()=>{const mk=()=>{const values=new Map();return {values,channel:new YiddishChannel({storage:{get:async(k:string)=>values.get(k),put:async(k:string,v:unknown)=>values.set(k,v)}} as unknown as DurableObjectState,env)};};const source=mk(),target=mk();source.values.set('config',{voice:'avrumi',token:'secret-token-123',endpointMs:900,interruption:'adaptive_clear'});const exported=await source.channel.fetch(new Request('https://internal.invalid/export-config?channel=src-test'));const body=await exported.text();expect(body).not.toContain('secret-token-123');const put=()=>target.channel.fetch(new Request('https://internal.invalid/import-config',{method:'PUT',body}));expect((await put()).status).toBe(200);expect(target.values.get('config')).toEqual({voice:'avrumi',stt:'yiddish-tools',endpointMs:900,interruption:'adaptive_clear'});expect((await put()).status).toBe(409);});
 it('creates a new independent channel in the registry',async()=>{const values=new Map();const channel=new YiddishChannel({storage:{get:async(k:string)=>values.get(k),put:async(k:string,v:unknown)=>values.set(k,v)}} as unknown as DurableObjectState,env);const response=await channel.fetch(new Request('https://internal.invalid/registry',{method:'POST',body:JSON.stringify({id:'new-test',name:'New Test'})}));expect(await response.json()).toMatchObject({channels:[{id:'yiddish',name:'יידיש'},{id:'new-test',name:'New Test'}]});});
 it('requires the admin session for configuration',async()=>{const response=await pilot.fetch(new Request('https://speakcall.app/dashboard/pilot-888/yiddish-settings'),{ADMIN_DB:{} as D1Database} as unknown as Env);expect(response.status).toBe(401);});
 it('returns browser-playable WAV without embedding provider credentials',async()=>{
  const mock=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(wav(new Uint8Array(480),24000),{headers:{'Content-Type':'audio/wav'}}));
  try{const response=await yiddishPreview(env,'שלום עליכם','avrumi');const text=await response.json();expect(text).toMatchObject({mime:'audio/wav'});expect(JSON.stringify(text)).not.toContain('test-secret');expect(mock).toHaveBeenCalledOnce();}finally{mock.mockRestore();}
 });
});
