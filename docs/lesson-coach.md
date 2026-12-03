# מנהל שיעורים עצמאי — ניסוי מבוקר

## מטרה והיקף

הסילבוס, בחירת יעדי אוצר המילים, ציוני הידע, התקדמות בין שיעורים, הגדרות המורה האישי והוראות בית הספר נשארים בתוקף. מנהל השיעור אינו מורה חלופי; הוא מסתכל על התמלול ומחזיר הנחיית המשך קצרה במקרה שניתן לזהות. הוא אינו שואל את המורה אם התלמיד הצליח.

הענף מבוסס על `codex/crm-live-teacher` (קוד המסלול המשולב הכולל את שינויי הקטיעות והקול). לא לשנות את עץ הטלפון ואת הגדרות הזיהוי/קטיעה לשם הניסוי.

## נקודת ההתערבות

`CascadeLive.transcription()` מקבל את ה־endpoint הסופי של Soniox. ב־`launch()` המנהל מקבל את דברי התלמיד ואת דברי המורה שהושלמו לפני כן. אם השמע עדיין בתור, נקטע או נחסם, לא מתייחסים לשאלה כאילו התלמיד שמע אותה. המנהל יכול להוסיף הנחיה **רק לבקשת OpenRouter הנוכחית**, לפני ההפקה של התשובה, ולא להפריע לה באמצע. אין שינוי למסלול Gemini Live.

במקרה ברור (כן במקום תרגיל, תגובה חלקית לדוגמה, שתי אי־השלמות רצופות של אותו יעד, תלונה על תקיעות, בקשת הסבר, קצב או משוב) המנהל מחליט מקומית, בלי בקשת רשת נוספת. במקרה לא ברור הוא נמנע מהכרעה. חזרה על ביטוי אינה שליטה; שליפה אחרי רמז מיידי אינה שליפה עצמאית. תשובה לא ברורה אינה כישלון או אפס.

## מצבים

- בלי משתנה או `LESSON_COACH_MODE=off`: אין מעקב או שינוי בפרומפט.
- `LESSON_COACH_MODE=shadow`: המעקב מזהה ומדווח; המודל מקבל את הפרומפט הרגיל.
- `LESSON_COACH_MODE=active`: הנחיה כשהמקרים ברורים; אין מעקף של תוכן, הרשאות, הגדרות התלמיד או כלי השיחה.
- אופציונלי, רק כאשר שמירת תמלילים מותרת: `LESSON_COACH_SEMANTIC_MODEL` הוא מזהה מודל נתמך ב־OpenRouter, ו־`LESSON_COACH_SEMANTIC_MODE=shadow` מפעיל מעריך נפרד למקרים מתאימים שבהם הכללים נמנעו מהכרעה. בצל הוא אינו ממתין לפני תחילת ההפקה. אם יאושר בהמשך מצב `active` גם למעריך, יש מגבלת 700 מ״ש; בהיעדר תשובה תקפה ממשיכים מיידית ללא ההנחיה. אין סיבה להפעיל מצב זה ללא מדידת דיוק, עלות וזמן תגובה במנוע שנבחר. אין העברת תמליל למעריך כששמירת תמליל כבויה.
- הפעלה נוגעת רק לשיעורי בית הספר במסלול המשולב, לא לתרגום, מכירות, תשלום או מסלולי טלפון אחרים.

המעריך מקבל רק זוג תורות קצר והקשר יעד כאשר ידוע; הוא מחזיר קטגוריה ורמת ביטחון בלבד. אין לו כלים, גישה למסד או הרשאות. הקוד לא מוסיף תשובה חופשית של המעריך לפרומפט. סיווג סמנטי עדיין טעון אימות; הוא לא כותב ציוני ידע.

## סילבוס והתאמה אישית

- התיקונים נשמעים בהתאם ל־`correction_policy` ול־`conversation_mode`; שיחה מונחית, משחק תפקידים ותרגול באמצעות שיחה אינם אותו דבר.
- `free` הוא מצב ניתוב ללא קורס מוקצה, לא בחירה בסגנון שיחה חופשית.
- `learner_instructions` הן העדפות שנפתרו בזמן הריצה; הן נפרדות מהטקסט של מנהל בית הספר. `required_template_instructions` הוא שדה נוסף בהגדרות תבנית המורה, בעל קדימות להעדפות האישיות במסגרת מדיניות בית הספר. הוא אינו אכיפת הרשאות בקוד או הבטחה שהמודל לעולם לא יחרוג; כללי התוכן הקיימים נשמרים.
- בחירה רגילה בשלוחה 1 מעדיפה מורה אישי פעיל וזמין לפני בחירות גיבוי ישנות. בחירה מפורשת וקורס מוקצה שומרים על הקדימות הקיימת. אם המורה האישי אינו זמין, הפתיחה תונחה להסביר את הבחירה החלופית. הבחירה הפעילה השמורה אינה נמחקת.
- אין שינוי לבחירת היעדים, `learningTool`, `LearningStore`, מחוון 0/50/100, או בחירת המילים לשיעור הבא. דיווח 100 על יעד שהמנהל ראה בו רק חזרה נרשם כמקרה לבדיקה; אינו דוחה ציון קיים כי המעריך עשוי להחמיץ שימוש עצמאי תקף.
- שינויים שהלומד מבקש במפורש עוברים בכלי ההגדרות הקיים; ההתערבות אינה משנה רמה שמורה בעקבות תצפית. בחירת קול במסלול המשולב עדיין נקבעת במעבדת הקול. הרשאות תבנית לפי קבוצות/לקוחות, נעילת שדות והגבלות נושאים מובנות מקצה לקצה אינן חלק מהשינוי הראשון.

## מדידה ובדיקות

דוח סקירת השיחות הקיים מציג אירועי `lesson_coach_turn`, `lesson_coach_semantic` לפי יום, גרסת מורה, גרסת מנהל, מודל ומצב, תצפיות/הנחיות שנשלחו וזמן ההערכה. `unknown` אינו הצלחה או כישלון. שליחת הנחיה אינה ראיה שהמורה ביצע אותה. אין שינוי אוטומטי של פרומפטים.

- `cd cloudflare && npm run typecheck && npm test`
- `npm run build` בשורש
- `node --experimental-transform-types scripts/lesson-coach-replay.mjs <local-snapshot.json>` — הרצה חוזרת של תמלילים ויעדים ממקורות מקומיים בהיתר. מציגה נתונים מצטברים בלבד; לא משחזרת שמע, קטיעות או ביטחון ASR.
- בדיקות היחידה/אינטגרציה מדמות Soniox endpoints, OpenRouter והפקת קול, כולל מנגנון הקטיעות המקורי. בדיקה חיה של Soniox/OpenRouter/TTS עדיין נדרשת במעבדה מבודדת.
- לפני שימוש חי: להתחיל בצל, לבדוק מדגם תמלילים אנושי מול התצפיות, לבדוק את התנהגות המורה על התרחישים מול גרסת ביקורת, ולמדוד זמן תגובה/קטיעה, כיסוי יעדים ותוצאות למידה חוזרות. יש לשמור על הפרדה בין גרסת Worker, גרסת תבנית, מודל הקול וגרסת מנהל השיעור.

### Transcript v5 — exit repeated sentence demands

When scene coaching is enabled and two consecutive completed tutor turns explicitly request the same quoted multiword English phrase without a matching learner transcript, the local coach requests a new short conversational question based on the latest learner message. This also handles phrases outside the assigned vocabulary. It deliberately returns `unknown` with `change_exercise`: differing text can be a legitimate answer or ASR noise, not a failed knowledge attempt. Never change a score, drop an assigned target, or override explicit service requests; interrupted and distinct demands reset the detector. No additional network call. The rule is not enabled for imitation-only guarding.

Replay on 10 recent phone transcripts (99 learner turns) found two interventions in the same observed repetition loop. Synthetic model tests showed the original Gemini 2.5 Flash sometimes ignored even the revised directive, so this is not proof of live recovery; evaluate the candidate on isolated calls, including Gemini 3 Flash if available. No production change is included here.

### Telephone clarification and conversational success — December 3 campaign audit

For active English telephone curriculum only, distinguish a request to hear a question
from a request to understand it. Clarify its actual meaning once; if that explanation
fails, offer a different, short clue rather than repeating a lecture or moving to an
unrelated target. A bare acknowledgement after an open question or a connection
check is not proof of success. A real yes/no answer, known prompted target and
explicit stop/service request keep their existing behavior.

Explicit temporary requests for a different permitted **English practice activity**
can open a learner-led exchange before formal level promotion. Neither the saved
level nor the assigned curriculum/assessment eligibility changes. A single
independent structurally rich English sentence can justify one more natural,
challenging follow-up without certifying fluency. For a handful of clearly
identified, simple phone exchanges the coach uses the existing short local
`recovery_reply` pipeline instead of another model round-trip. This includes known
meaning/hearing repairs, uncertain acknowledgement/connection checks and simple
new-scene requests. A supplied role-play choice can complete the scene action
("Here is your soup. Anything else?") rather than praise or drill the recognized
word; this is not an independent-word score. Independently chosen answers continue
through normal assessment.

An aggregate read-only audit of 47 English teacher segments, December 3,
13:30–14:45 Israel, reconstructed 405 teacher turns from 1,825 transcript
fragments (mean 23.5 words, median 22; 151 over 25 words). Among 359 paired learner
turns, 13 contained high-confidence confusion words; three were followed by
repeat-instruction markers, three by high lexical overlap, and three by explicit
clarification markers. Six of 27 bare acknowledgements were followed by generic
opening praise. These are heuristic flags, not ground truth about the learner.

Separate fabricated A/B text replay used the same nine invented scenarios and
current system/coach builders, with real Gemini 3 Flash for the baseline
and the candidate's actual local recovery on matched cases. The candidate
produced 6.4 words on average versus 42.2 in the baseline (nine examples);
all nine candidate replies were under 15 words and matched the expected
repair, topic switch, level-appropriate response or scene action. This is
selected high-confidence coverage, not a claim about every live call or accent.
A prompt-only first iteration failed several cases, which is why the local
recoveries are narrow and deterministic. No personal transcript was submitted
to the provider. Re-run the unit/integration tests and actual isolated QA
before changing live settings.
