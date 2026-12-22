import {it,expect} from "vitest";
import {teacherPacing} from "../src/teacher-pacing";
import {CascadeLive,type CascadeConfig} from "../src/cascade";
it("holds the tutor without a new exercise or provider request",()=>{
 const engine=new CascadeLive({schoolVad:true} as CascadeConfig,{});
 engine["hear"]("רגע רגע!");
 expect(engine.waitingForLearner(Date.now())).toBe(true);
 expect(engine.tutorBusy()).toBe(false);
 expect(engine.waitingForLearner(Date.now()+16000)).toBe(false);
});
it("distinguishes speech commands from lesson language",()=>{
 expect(teacherPacing("תדברי יותר לאט, בבקשה.")).toBe("slow");
 expect(teacherPacing("בקצב רגיל")).toBe("normal");
 for(const s of ["איך אומרים רגע באנגלית","חכה מה המחיר","wait","לא יותר לאט","תסיים את השיחה"])expect(teacherPacing(s)).toBeUndefined();
});
