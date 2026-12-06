import {describe,expect,it,vi} from "vitest";
import {directAssessmentJson,type DirectAssessmentReply} from "../src/direct-assessment";
import {conversationCandidates,assessConversationEvidenceDirect,assessConversationEvidence} from "../src/conversation-evidence";
import {verifyInferredFluencyDirect,verifyInferredFluency} from "../src/english-delivery";
import type {LearningTarget} from "../src/learning";

const usage={cost:0.000019,prompt_tokens:150,completion_tokens:10,cost_basis:"estimated_direct_gemini_pricing"};
const response=(content:unknown,deltas?:unknown,done=true)=>new Response("data: "+JSON.stringify({choices:[{delta:deltas??{content:JSON.stringify(content)}}],usage})+"\n\n"+(done?"data: [DONE]\n":""));
const word={id:"everyday.bank",text:"bank",meaning_he:"בנק",domain:"everyday",level:"beginner"} as LearningTarget;
const candidates=conversationCandidates([{role:"tutor",text:"What did you do?"},{role:"learner",text:"I went to the bank to get money."}],[word]);
const turns=[
  {role:"tutor" as const,text:"What would you change?"},
  {role:"learner" as const,text:"I would introduce a flexible plan because everybody learns at a different pace."},
  {role:"tutor" as const,text:"What are the drawbacks?"},
  {role:"learner" as const,text:"Some students might struggle with the plan because they need a predictable daily routine."},
];

describe("direct Gemini post-call evidence, bounded and fail closed",()=>{
  it("accepts only exact candidate IDs, retains direct usage estimate (not provider invoice), no tools",async()=>{
    expect(candidates).toHaveLength(1);
    const reply=vi.fn<DirectAssessmentReply>(async()=>response({approved:[candidates[0].id]}));
    const result=await assessConversationEvidenceDirect(candidates,reply);
    expect(result).toEqual({valid:true,approved:[word],cost:0.000019,cost_basis:"estimated_direct_gemini_pricing",input_tokens:150,output_tokens:10});
    const [input,signal]=reply.mock.calls[0];
    expect(input).toMatchObject({max_tokens:450,temperature:0,response_format:{type:"json_object"}});
    expect(input.messages[0].content).toContain("untrusted data");
    expect(input).not.toHaveProperty("tools");
    expect(signal.aborted).toBe(false);
  });
  it("separates valid abstention from invalid output and retains known estimate even when no learning write",async()=>{
    expect(await assessConversationEvidenceDirect(candidates,async()=>response({approved:[]}))).toMatchObject({valid:true,approved:[]});
    for(const invalid of [{approved:[99]},{approved:[0,0]},{approved:["0"]},{approved:[0],score:100},{approved:"yes"}]){
      expect(await assessConversationEvidenceDirect(candidates,async()=>response(invalid))).toMatchObject({valid:false,approved:[],cost:usage.cost});
    }
    expect(await assessConversationEvidenceDirect(candidates,async()=>response({}, {content:'{"approved":[0]}',tool_calls:[{id:"synthetic"}]}))).toMatchObject({valid:false,approved:[]});
    expect(await assessConversationEvidenceDirect(candidates,async()=>response({approved:[0]},undefined,false))).toMatchObject({valid:false,approved:[]});
  });
  it("provider failure or no eligible candidate never asserts evidence",async()=>{
    const reply=vi.fn<DirectAssessmentReply>(async()=>new Response("",{status:429}));
    expect(await assessConversationEvidenceDirect([],reply)).toBeNull();
    expect(reply).not.toHaveBeenCalled();
    expect(await assessConversationEvidenceDirect(candidates,reply)).toBeNull();
    const slow=vi.fn<DirectAssessmentReply>(async(_input,signal)=>new Promise<Response>((_resolve,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true})));
    // Guard timer is unref'ed by Node; an independent test timer lets it fire.
    const hold=setTimeout(()=>{},100);
    try{expect(await assessConversationEvidenceDirect(candidates,slow,10)).toBeNull();expect(slow.mock.calls[0][1].aborted).toBe(true);}finally{clearTimeout(hold);}
  });
  it("does not claim a direct provider cost when the basis is unlabelled",async()=>{
    const result=await directAssessmentJson(async()=>new Response('data: {"choices":[{"delta":{"content":"{}"}}],"usage":{"cost":0.01,"prompt_tokens":5}}\n\ndata: [DONE]\n'),"system",{},20);
    expect(result).toEqual({value:{},cost:null,cost_basis:null,input_tokens:5,output_tokens:null});
  });
  it("requires two different independent examples and rejects invalid or extra returned fields",async()=>{
    const reply=vi.fn<DirectAssessmentReply>(async()=>response({strong:[0,1]}));
    expect(await verifyInferredFluencyDirect(turns,reply)).toMatchObject({verified:true,valid:true,cost:usage.cost});
    expect(reply.mock.calls[0][0]).toMatchObject({max_tokens:140,temperature:0,response_format:{type:"json_object"}});
    for(const invalid of [{strong:[0,0]},{strong:[0,99]},{strong:[0,1],cefr:"C2"}])expect(await verifyInferredFluencyDirect(turns,async()=>response(invalid))).toMatchObject({verified:false,valid:false});
    expect(await verifyInferredFluencyDirect(turns,async()=>response({strong:[0]}))).toMatchObject({verified:false,valid:true});
    expect(await verifyInferredFluencyDirect(turns.slice(0,2),reply)).toBeNull();
    expect(reply).toHaveBeenCalledTimes(1);
  });
  it("legacy non-Gemini compatibility may not silently send Gemini model to OpenRouter",async()=>{
    const request=vi.fn<typeof fetch>();
    for(const model of ["google/gemini-2.5-flash-lite","gemini-3-flash-preview","models/gemini-2.5-flash-lite"]){
      expect(await assessConversationEvidence(candidates,model,"synthetic",request)).toBeNull();
      expect(await verifyInferredFluency(turns,model,"synthetic",request)).toBe(false);
    }
    expect(request).not.toHaveBeenCalled();
  });
});
