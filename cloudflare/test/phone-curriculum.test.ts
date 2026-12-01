import { expect, it } from "vitest";
import { selectPhoneCurriculum, type CurriculumHistory } from "../src/phone-curriculum";
import { vocabularyCatalog } from "../src/learning";
const DAY=86_400_000;

it("covers an entire 1,000-word bank even when short calls yield no assessments",()=>{
  const pool=vocabularyCatalog.filter(t=>t.domain==="everyday").slice(0,1000);
  const history=new Map<string,CurriculumHistory>();
  for(let call=0;call<250;call++){
    const time=Date.UTC(2026,0,1)+call*DAY;
    const selection=selectPhoneCurriculum(pool,history,6,"beginner",time);
    expect(new Set(selection.vocabulary.map(t=>t.id)).size).toBe(6);
    expect(selection.review_vocabulary_ids).toEqual([]);
    for(const t of selection.vocabulary){
      const h=history.get(t.id);
      history.set(t.id,{assigned:(h?.assigned??0)+1,last_assigned:new Date(time).toISOString()});
    }
  }
  expect(history.size).toBe(1000);
  expect([...history.values()].every(h=>h.score===undefined&&h.attempts===undefined)).toBe(true);
});

it("reserves weak retry and independent confirmation opportunities without drilling recent known words",()=>{
  const pool=vocabularyCatalog.filter(t=>t.domain==="everyday"&&t.level==="beginner").slice(0,30);
  const [weak,confirm,known,assignedOnly]=pool;
  const now=Date.UTC(2026,3,3), old=new Date(now-2*DAY).toISOString(), today=new Date(now).toISOString();
  const history=new Map<string,CurriculumHistory>([
    [weak.id,{score:50,attempts:1,assigned:1,last_practiced:old}],
    [confirm.id,{score:100,attempts:1,independent_calls:1,last_practiced:old}],
    [known.id,{score:100,attempts:2,independent_calls:2,last_practiced:today}],
    [assignedOnly.id,{assigned:1,last_assigned:today}],
  ]);
  const p=selectPhoneCurriculum(pool,history,6,"beginner",now);
  expect(p.review_vocabulary_ids).toEqual([weak.id,confirm.id]);
  expect(p.vocabulary).toHaveLength(6);
  expect(p.vocabulary.map(t=>t.id)).not.toContain(known.id);
  expect(p.vocabulary.map(t=>t.id)).not.toContain(assignedOnly.id);
  expect(p.vocabulary.filter(t=>!history.has(t.id))).toHaveLength(4);
});

it("does not invent more drill targets when every word has recent independent evidence",()=>{
  const pool=vocabularyCatalog.slice(0,3),now=Date.now();
  const h=new Map(pool.map(t=>[t.id,{score:100,independent_calls:2,attempts:2,last_practiced:new Date(now).toISOString()}]));
  expect(selectPhoneCurriculum(pool,h,6,"beginner",now).vocabulary).toEqual([]);
  expect(selectPhoneCurriculum(pool,h,6,"beginner",now+15*DAY).vocabulary).toHaveLength(3);
});
