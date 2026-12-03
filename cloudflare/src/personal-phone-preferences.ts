import type { IVRResponse } from "./pbx";
import { BusinessStore } from "./business";
import { extensionPath } from "./env";
import { PlanSchema, resolveLessonChoices, syncActiveTeacher, teachersKind, TeacherSchema } from "./learner";
import { vocabularyCatalog, type LessonPlan } from "./learning";
import { isProDomain, isProLevel, resolveFreeSelection } from "./pro-access";
import { allowedSchoolTarget } from "./school-scope";

import { PERSONAL_LEARNING_PROMPT,PERSONAL_NO_TEACHER,LEVEL_SAVED,TOPIC_SAVED,CHOICE_UNAVAILABLE,LEVEL_BACK,TOPIC_BACK,TOPIC_NEXT,TOPIC_PREVIOUS,ROOT,LEVEL,TOPIC,PERSONAL_LEARNING_PARAMS } from "./personal-phone-copy";
export * from "./personal-phone-copy";
const numbers=["","אחת","שתיים","שלוש","ארבע","חמש","שש","שבע","שמונה"];
const levels:Record<LessonPlan["level"],string>={beginner:"לרמה בסיסית",intermediate:"לרמת ביניים",fluent:"לרמה מתקדמת"};
// Same actual public curriculum domains as the learner portal, with concise
// spoken labels. Free entitlement is derived from the same shared guard.
const topics=[
  ["recommended","לנושא מומלץ"],["everyday","לחיי היום יום"],["property","לנדל״ן"],
  ["travel","לטיולים בחו״ל"],["business","לעבודה ועסקים"],["career","לקריירה"],["school","לבית ספר"],["academic","ללימודים"],
  ["flights","לטיסות"],["medicine","לרפואה"],["cars","לרכב"],
] as const;
type Stage="root"|"level"|"topic";
type State={customerId:string;stage:Stage;keys:Record<string,string>;page:number};
const stageName=(stage:Stage)=>stage==="root"?ROOT:stage==="level"?LEVEL:TOPIC;
const validState=(raw:any,cid:string):raw is State=>raw?.customerId===cid&&["root","level","topic"].includes(raw.stage)&&
  raw.keys&&typeof raw.keys==="object"&&Number.isInteger(raw.page)&&raw.page>=0;
const mapping=(pairs:readonly (readonly [string,string])[])=>Object.fromEntries(pairs.map(([id],i)=>[String(i+1),id]));
function prompt(name:string,text:string,keys:string[],prefix=""):IVRResponse {
  // Clear all menu fields as the provider chains callbacks. A stale field from
  // an earlier screen cannot select a value on the next screen.
  return {type:"simpleMenu",name,enabledKeys:keys.join(","),times:2,timeout:7,errorReturn:"ERROR",post:true,
    // A fixed confirmation/rejection and the current menu are independently
    // matched against exact approved recordings; the spoken order is unchanged.
    files:[...(prefix?[{text:prefix}]:[]),{text}],removeParams:PERSONAL_LEARNING_PARAMS};
}
function renderPair(pair:readonly [string,string],i:number){return pair[1]+" הקישו "+numbers[i+1]+".";}
function permittedLevel(value:string,paid:boolean):value is LessonPlan["level"] {
  return Object.hasOwn(levels,value)&&(paid||!isProLevel(value));
}
async function permittedTopics(b:BusinessStore,cid:string,paid:boolean) {
  const p=await b.loadContext("preferences:"+cid);
  const active=TeacherSchema.safeParse(await b.record(teachersKind(cid),p.active_teacher||""));
  const selected=resolveLessonChoices(p,String(p.teacher_bot||p.selected_bot||"isaac-basic"),active.success?active.data:null).level;
  const effective=resolveFreeSelection("recommended",selected,paid).level;
  const rank:Record<string,number>={beginner:0,intermediate:1,fluent:2};
  return topics.filter(([id])=>id==="recommended"||((paid||!isProDomain(id))&&
    vocabularyCatalog.some(t=>t.domain===id&&rank[t.level]<=rank[effective]&&allowedSchoolTarget(t))));
}
async function persistDirection(b:BusinessStore,cid:string,changes:Record<string,unknown>) {
  // Update the actual active teacher as well as global preferences (the active
  // teacher has priority at lesson compilation). An explicit topic selection
  // switches to ordinary curriculum rather than a previously selected custom
  // material/grammar activity, without deleting the material or enrollment.
  await syncActiveTeacher(b,cid,changes);
  await b.savePreference(cid,{...changes,mode:"free"});
}

export async function personalLearningResponse(b:BusinessStore,cid:string,callId:string,p:Record<string,string>,base:string,teacherAvailable:boolean,
  startLesson:()=>Promise<IVRResponse>):Promise<IVRResponse> {
  if(p.PBXcallStatus==="HANGUP")return {type:"hangup"};
  const current=(await b.loadContext(callId)).personal_learning_menu;
  const state=validState(current,cid)?current:null;
  const goBack=async()=>{await b.saveContext(callId,{personal_learning_menu:null});return {type:"goTo",goTo:extensionPath(base,"/2"),removeParams:PERSONAL_LEARNING_PARAMS};};
  const paid=await b.hasPaidAccess(cid);
  const showRoot=async(prefix="")=>{
    const keys=teacherAvailable?{"1":"level","2":"topic","3":"start"}:{};
    await b.saveContext(callId,{personal_learning_menu:{customerId:cid,stage:"root",keys,page:0}});
    return prompt(ROOT,teacherAvailable?PERSONAL_LEARNING_PROMPT:PERSONAL_NO_TEACHER,teacherAvailable?["0","1","2","3"]:["0"],prefix);
  };
  const showLevel=async(prefix="")=>{
    const pairs=Object.entries(levels).filter(([id])=>permittedLevel(id,paid));
    const keys=mapping(pairs);
    await b.saveContext(callId,{personal_learning_menu:{customerId:cid,stage:"level",keys,page:0}});
    return prompt(LEVEL,pairs.map(renderPair).join(" ")+" "+LEVEL_BACK,["0",...Object.keys(keys)],prefix);
  };
  const showTopic=async(page=0,prefix="")=>{
    const choices=await permittedTopics(b,cid,paid), multiple=choices.length>8;
    const pageno=multiple&&page>0?1:0, pageChoices=choices.slice(pageno*8,pageno*8+8);
    const keys=mapping(pageChoices);
    await b.saveContext(callId,{personal_learning_menu:{customerId:cid,stage:"topic",keys,page:pageno}});
    return prompt(TOPIC,pageChoices.map(renderPair).join(" ")+(multiple?" "+(pageno?TOPIC_PREVIOUS:TOPIC_NEXT):"")+" "+TOPIC_BACK,
      ["0",...Object.keys(keys),...(multiple?["9"]:[])],prefix);
  };
  // Never accept a forged/stale selection that was not offered for the same
  // verified caller and call. Older isaacMode inputs simply open new menu.
  if(!state)return showRoot();
  const choice=p[stageName(state.stage)];
  if(choice==="ERROR"){await b.saveContext(callId,{personal_learning_menu:null});return {type:"hangup"};}
  if(state.stage==="root"){
    if(choice==="0")return goBack();
    if(!teacherAvailable)return showRoot();
    if(state.keys[choice]==="level")return showLevel();
    if(state.keys[choice]==="topic")return showTopic();
    if(state.keys[choice]==="start"){
      await b.saveContext(callId,{personal_learning_menu:null});
      const result=await startLesson();
      return {...result,removeParams:[...new Set([...(result.removeParams??[]),...PERSONAL_LEARNING_PARAMS])]};
    }
    return showRoot();
  }
  if(choice==="0")return showRoot();
  if(!teacherAvailable)return showRoot();
  if(state.stage==="level"){
    const level=state.keys[choice];
    if(!level)return showLevel();
    if(!permittedLevel(level,paid))return showLevel(CHOICE_UNAVAILABLE);
    await persistDirection(b,cid,{level});
    return showRoot(LEVEL_SAVED);
  }
  if(choice==="9"){
    const available=await permittedTopics(b,cid,paid);
    return showTopic(available.length>8?1-state.page:0);
  }
  const topic=state.keys[choice];
  if(!topic)return showTopic(state.page);
  const available=await permittedTopics(b,cid,paid);
  if(!PlanSchema.shape.topic.safeParse(topic).success||!available.some(([id])=>id===topic))return showTopic(0,CHOICE_UNAVAILABLE);
  await persistDirection(b,cid,{topic,material_id:"",track:"recommended"});
  return showRoot(TOPIC_SAVED);
}
