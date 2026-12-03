import React, { useId } from "react";
import { recapStatusLabels, type LessonRecap, type PrepWord, type RecapWord } from "../../lessonRecap";
import "./lesson-recap.css";

function PrepCard({ word }: { word: PrepWord }) {
  if (!word.meaning_he) return <div className="lr-prep-card"><strong dir="ltr">{word.text}</strong><span>קראו את המילה בקול. האם אתם זוכרים מה פירושה? לא נשמר פירוש עברי.</span></div>;
  return <details className="lr-prep-card"><summary><strong dir="auto">{word.meaning_he}</strong><span>נסו לומר את המילה באנגלית, ואז לחצו כדי לגלות את התשובה.</span></summary><div className="lr-answer" dir="ltr">{word.text}</div></details>;
}

function WordGroup({ title, words }: { title: string; words: RecapWord[] }) {
  if (!words.length) return null;
  return <section className="lr-word-group"><h4>{title}</h4><ul className="lr-word-list" aria-label={title}>{words.map(word => <li key={word.id}><div className="lr-word"><strong dir="ltr">{word.text}</strong>{word.meaning_he && <span dir="auto">{word.meaning_he}</span>}</div><span className={"lr-status lr-" + word.status}>{recapStatusLabels[word.status]}</span></li>)}</ul></section>;
}

/** Reusable, deterministic learner-facing recap. No model guesses, points or prices. */
export function LessonRecapContent({ recap }: { recap: LessonRecap }) {
  const heading = useId();
  const date = new Date(recap.lesson.started_at);
  const dateLabel = Number.isFinite(date.getTime()) ? date.toLocaleDateString("he-IL", { day: "numeric", month: "long", timeZone: "Asia/Jerusalem" }) : "";
  const { evidence, words, prep } = recap;
  return <section className="lr-content" aria-labelledby={heading}>
    <header className="lr-header"><h3 id={heading}>המילים מהשיחה שלך</h3>{dateLabel && <span className="lr-date">{dateLabel}</span>}</header>
    {!recap.lesson.learner_turns ? <p className="lr-note">לא הצלחנו לזהות תגובה שלך בשיחה הזאת.</p> : <p className="lr-note">מילים שאמרת בעצמך, מילים עם רמז ומילים שעוד לא בדקנו.</p>}
    {!!words.length ? <><div className="lr-evidence" aria-label="מה תועד בשיעור">
      {evidence.independent > 0 && <span className="lr-count lr-independent"><strong>{evidence.independent}</strong> אמרת בעצמך</span>}
      {evidence.assisted > 0 && <span className="lr-count"><strong>{evidence.assisted}</strong> עם רמז או עזרה</span>}
      {evidence.review > 0 && <span className="lr-count"><strong>{evidence.review}</strong> לניסיון חוזר</span>}
      {evidence.mentioned + evidence.not_assessed > 0 && <span className="lr-count"><strong>{evidence.mentioned + evidence.not_assessed}</strong> ללא הערכה</span>}
    </div><WordGroup title="מילים שתרגלת" words={words.filter(w => w.status === "independent" || w.status === "assisted" || w.status === "review")} /><WordGroup title="מילים נוספות שעוד לא בדקנו" words={words.filter(w => w.status === "mentioned" || w.status === "not_assessed")} /></> : <p className="lr-note">הפעם לא נשמרו מילים לחזרה.</p>}
    <div className="lr-prep"><h4>לקראת האימון הבא</h4>
      {prep.kind === "new_candidates" ? <p>מילים חדשות שאפשר להכיר מראש.</p> : prep.kind === "review_fallback" ? <p>אפשר לחזור על כמה מילים מהשיחה הקודמת.</p> : <p>הפעם לא נשמרו מילים לחזרה.</p>}
      {!!prep.items.length && <div className="lr-prep-grid">{prep.items.map(word => <PrepCard key={word.id} word={word} />)}</div>}
    </div>
  </section>;
}
