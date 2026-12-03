import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LessonRecapContent } from "../../src/components/portal/LessonRecapContent";

const lesson={started_at:"2026-12-03T12:00:00Z",learner_turns:2,tutor_turns:3,topic:"everyday"};
const words=[{id:"water",text:"water",meaning_he:"מים",status:"independent",assigned:true},
  {id:"tea",text:"tea",meaning_he:"תה",status:"assisted",assigned:true},
  {id:"milk",text:"milk",meaning_he:"חלב",status:"mentioned",assigned:true},
  {id:"soup",text:"soup",meaning_he:"מרק",status:"not_assessed",assigned:true}];
const evidence={independent:1,assisted:1,review:0,mentioned:1,not_assessed:1};
const render=recap=>renderToStaticMarkup(React.createElement(LessonRecapContent,{recap:{version:1,lesson,words,evidence,...recap}}));
describe("learner lesson recap template",()=>{
  it("uses human wording, separates practice evidence from unchecked vocabulary, and makes preparation a concrete recall activity",()=>{
    const html=render({prep:{kind:"new_candidates",topic:"everyday",level:"beginner",items:[{id:"coffee",text:"coffee",meaning_he:"קפה"}]}});
    expect(html).toContain("המילים מהשיחה שלך");expect(html).toContain("לקראת האימון הבא");
    expect(html).toContain("אמרת בעצמך");expect(html).toContain("תרגלת עם רמז או עזרה");
    const assessed=html.indexOf("מילים וביטויים שאמרת או תרגלת"),unchecked=html.indexOf("מילים וביטויים שהמורה הציג"),prep=html.indexOf("לקראת האימון הבא");
    expect(assessed).toBeLessThan(html.indexOf(">water</strong>"));expect(html.indexOf(">tea</strong>")).toBeLessThan(unchecked);
    expect(unchecked).toBeLessThan(html.indexOf(">milk</strong>"));expect(html.indexOf(">soup</strong>")).toBeLessThan(prep);
    expect(html).toContain("מילים חדשות שאפשר להכיר מראש");expect(html).toContain("נסו לומר את המילה באנגלית, ואז לחצו כדי לגלות את התשובה.");
    expect(html).toMatch(/<details[^>]*lr-prep-card/);expect(html).toContain('dir="ltr">coffee');
    expect(html).not.toMatch(/מדברים, זוכרים|קטלוג|התחייבות לתכנית|לא נמלא ציונים/);
  });
  it("labels actual lexical use separately, shows source example and exercise, and displays a course theme with no invented items",()=>{
    const html=render({words:[{id:"appointment",text:"appointment",meaning_he:"פגישה",status:"learner_used",assigned:false,usage_en:"I have an appointment.",exercise_he:"אמרו משפט קצר.",observed:{learner:true,teacher:false,assessed:false}}],evidence:{independent:0,assisted:0,review:0,learner_used:1,mentioned:0,not_assessed:0},prep:{kind:"planned",theme_he:"קורס — פגישה",items:[],topic:null,level:null}});
    expect(html).toContain("השתמשת במילה בשיחה");expect(html).not.toContain("אמרת בעצמך");
    expect(html).toContain('dir="ltr">I have an appointment.');expect(html).toContain("אמרו משפט קצר.");
    expect(html).toContain("נושא השיחה הבאה: קורס — פגישה");expect(html).not.toContain("עוד לא נקבע נושא");
  });
  it("labels review fallback distinctly and does not celebrate missing evidence",()=>{
    const html=render({lesson:{...lesson,learner_turns:0},words:[],evidence:{independent:0,assisted:0,review:0,mentioned:0,not_assessed:0},prep:{kind:"review_fallback",topic:null,level:null,items:[{id:"water",text:"water",meaning_he:"מים"}]}});
    expect(html).toContain("לא הצלחנו לזהות תגובה שלך בשיחה הזאת");expect(html).toContain("הפעם לא נשמרו מילים לחזרה.");
    expect(html).toContain("אפשר לחזור על כמה מילים מהשיחה הקודמת");expect(html).not.toContain("מילים חדשות שאפשר להכיר מראש");expect(html).not.toContain("אמרת בעצמך");
  });
});
