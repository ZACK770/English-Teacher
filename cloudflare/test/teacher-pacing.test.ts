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
it("recognizes requests embedded in feedback without treating translation exercises as commands",()=>{
 for(const s of ["אני לא מבין, תדבר לאט, פחות מילים", "תגיד לי רק את ה-2 המילים הראשונות, לאט, ואחרי זה אני אנסה", "לאט, אתה אומר את זה מהר. לאט, לאט", "אני לא מבחין בין מילה למילה, יותר, יותר לאט", "לאט!", "תדברי קצת יותר לאט, אני מתקשה"])
   expect(teacherPacing(s),s).toBe("slow");
 for(const s of ["איך אומרים תדבר לאט באנגלית", "אל תדבר לאט", "לא צריך לדבר לאט", "הוא הולך לאט", "הוא הולך לאט לאט", "אמרתי לו תדבר לאט", "תרגם לאט לאט", "לא יותר לאט"])
   expect(teacherPacing(s),s).toBeUndefined();
});
