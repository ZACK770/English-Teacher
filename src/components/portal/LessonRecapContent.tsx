import React, { useId } from "react";
import { recapStatusLabels, RECAP_NO_PREP_COPY, type LessonRecap, type PrepWord, type RecapWord } from "../../lessonRecap";
import "./lesson-recap.css";

function PrepCard({ word }: { word: PrepWord }) {
  if (!word.meaning_he) return <div className="lr-prep-card"><strong dir="ltr">{word.text}</strong><span>קראו את המילה בקול. האם אתם זוכרים מה פירושה? לא נשמר פירוש עברי.</span>{word.usage_en && <span dir="ltr">{word.usage_en}</span>}{word.exercise_he && <span>{word.exercise_he}</span>}</div>;
  return <details className="lr-prep-card"><summary><strong dir="auto">{word.meaning_he}</strong><span>נסו לומר את המילה באנגלית, ואז לחצו כדי לגלות את התשובה.</span></summary><div className="lr-answer" dir="ltr">{word.text}</div>{word.usage_en && <p className="lr-example" dir="ltr">{word.usage_en}</p>}{word.exercise_he && <p className="lr-exercise">{word.exercise_he}</p>}</details>;
}

function WordGroup({ title, words }: { title: string; words: RecapWord[] }) {
  if (!words.length) return null;
  return <section className="lr-word-group"><h4>{title}</h4><ul className="lr-word-list" aria-label={title}>{words.map(word => <li key={word.id}><div className="lr-word"><strong dir="ltr">{word.text}</strong>{word.meaning_he && <span dir="auto">{word.meaning_he}</span>}
    {word.status!=="not_assessed"&&word.usage_en&&<span className="lr-example" dir="ltr">{word.usage_en}</span>}
    {word.status!=="not_assessed"&&word.exercise_he&&<details className="lr-word-practice"><summary>תרגול קצר</summary><span>{word.exercise_he}</span></details>}
    </div><span className={"lr-status lr-" + word.status}>{recapStatusLabels[word.status]}</span></li>)}</ul></section>;
}

/** Reusable, deterministic learner-facing recap. No model guesses, points or prices. */
export function LessonRecapContent({ recap }: { recap: LessonRecap }) {
  const heading = useId();
  const date = new Date(recap.lesson.started_at);
  const dateLabel = Number.isFinite(date.getTime()) ? date.toLocaleDateString("he-IL", { day: "numeric", month: "long", timeZone: "Asia/Jerusalem" }) : "";
  const { evidence, words, prep } = recap;
  return <section className="lr-content" aria-labelledby={heading}>
    <header className="lr-header"><h3 id={heading}>המילים מהשיחה שלך</h3>{dateLabel && <span className="lr-date">{dateLabel}</span>}</header>
    {!recap.lesson.learner_turns ? <p className="lr-note">לא הצלחנו לזהות תגובה שלך בשיחה הזאת.</p> : <p className="lr-note">מילים וביטויים מהשיחה: מה שאמרת, מה שתרגלת ומה שהמורה הציג. גם מילה שנאמרה פעם אחת עדיין אינה הוכחת שליטה.</p>}
    {!!words.length ? <><div className="lr-evidence" aria-label="מה תועד בשיעור">
      {evidence.independent > 0 && <span className="lr-count lr-independent"><strong>{evidence.independent}</strong> אמרת בעצמך</span>}
      {evidence.assisted > 0 && <span className="lr-count"><strong>{evidence.assisted}</strong> עם רמז או עזרה</span>}
      {evidence.review > 0 && <span className="lr-count"><strong>{evidence.review}</strong> לניסיון חוזר</span>}
      {(evidence.learner_used??0)>0 && <span className="lr-count"><strong>{evidence.learner_used}</strong> השתמשת בשיחה</span>}
      {evidence.mentioned > 0 && <span className="lr-count"><strong>{evidence.mentioned}</strong> המורה הציג</span>}
    </div><WordGroup title="מילים וביטויים שאמרת או תרגלת" words={words.filter(w => w.status === "independent" || w.status === "assisted" || w.status === "review" || w.status === "learner_used")} />
      <WordGroup title="מילים וביטויים שהמורה הציג" words={words.filter(w => w.status === "mentioned")} />
      {!!words.filter(w=>w.status==="not_assessed").length && <details className="lr-unassessed"><summary>מילים שתוכננו ועוד לא נבדקו</summary><WordGroup title="מילים שעוד לא בדקנו" words={words.filter(w=>w.status==="not_assessed")} /></details>}</> : <p className="lr-note">הפעם לא נשמרו מילים לחזרה.</p>}
    <div className="lr-prep"><h4>לקראת האימון הבא</h4>
      {prep.kind === "planned" ? <p>{prep.theme_he ? "נושא השיחה הבאה: "+prep.theme_he : "מילים להכנת התרגול הבא."}</p> : prep.kind === "new_candidates" ? <p>מילים חדשות שאפשר להכיר מראש (הצעה, לא תכנית שנקבעה).</p> : prep.kind === "review_fallback" ? <p>אפשר לחזור על כמה מילים מהשיחה הקודמת.</p> : <p>{RECAP_NO_PREP_COPY}</p>}
      {prep.exercise_he&&<p>{prep.exercise_he}</p>}
      {!!prep.items.length && <div className="lr-prep-grid">{prep.items.map(word => <PrepCard key={word.id} word={word} />)}</div>}
    </div>
  </section>;
}
