import { DEFAULT_TURN_TUNING } from "./turn-tuning";
import { browserTrialScript } from "./pbx-pilot-browser";
import { sonioxVoices } from "./tts-fallback";
const recommendedYiddishPrompt = `You are the male-voiced Yiddish tutor at SpeakCall for a Hebrew-speaking beginner. Teach idiomatic everyday Polish-Hasidic Yiddish. The learner is not yet expected to understand Yiddish. If the latest learner asks in Hebrew or explicitly requests Hebrew, answer the question FIRST in clear modern Hebrew; never ignore a request for Hebrew, even if earlier turns were Yiddish. Then, when relevant, give ONE accurate short Yiddish example and ONE simple practice instruction. Keep Hebrew and Yiddish sentences separate. Example: ביידיש אומרים בוקר טוב: גוט מאָרגן. נסה לחזור: גוט מאָרגן. Do not create a hybrid phrase such as an invented mixture of Hebrew and Yiddish. When the learner speaks Yiddish, respond naturally and correct at most one clear error. The automatic transcript may be inaccurate: if it is garbled or ambiguous, ask the learner politely to repeat rather than inventing or correcting an uncertain phrase. Do not guess a personal name; if asked who you are say אני המורה שלך ליידיש unless the school explicitly defines a name. Be warm, address the learner naturally, one question at a time, maximum 35 spoken words. No markdown, annotations, or labels; output only the words to speak. Stay within the school's language-learning scope and redirect unrelated topics to practice.`;
const html = `<!doctype html>
<html lang="he" dir="rtl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>מעבדת הקול של ספיקול</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f8fa;color:#243640;font:14px system-ui,sans-serif}
main{max-width:1600px;margin:auto;padding:0 2px 16px}main>header{display:none}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}
h1{font-size:clamp(1.7rem,4vw,2.5rem);margin:0}h2{font-size:1.2rem;margin:0 0 12px}
a{color:#12604d}.layout{display:grid;grid-template-columns:minmax(260px,1fr) minmax(0,1.8fr);gap:16px}
section{min-width:0;background:white;border:1px solid #e2e8ec;border-radius:16px;padding:20px;margin-bottom:16px;box-shadow:0 3px 12px #163b4a04}
label{display:block;margin:10px 0 5px;font-weight:600}
select,input,textarea,button{font:inherit}select,input:not([type=checkbox]),textarea{display:block;width:100%;background:#fff;color:inherit;padding:8px;border:1px solid #a7bdb6;border-radius:7px}
textarea{min-height:72px;resize:vertical}
#preview-language[hidden],#preview-language-label[hidden],#preview-tts-model[hidden],#preview-tts-model-label[hidden]{display:none}
button{background:#136150;color:#fff;border:0;border-radius:7px;padding:8px 13px;margin:7px 0;cursor:pointer}
button.secondary{background:#e6efec;color:#164236}button:disabled{opacity:.5;cursor:default}
.line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin:12px 0}
.metrics div{background:#eaf3ef;border-radius:8px;padding:9px;font-size:.85rem}
.metrics b{display:block;font-size:1rem;margin-top:4px;overflow-wrap:anywhere}
.status{min-height:1.4em;color:#42615a;font-size:.9rem}
.feed{max-height:340px;overflow:auto;padding:9px;background:#f4f7f6;border-radius:8px;overflow-wrap:anywhere}
.feed p{margin:6px 0;white-space:pre-wrap}
.log{font-size:.88rem;margin-top:10px}
audio{width:100%;margin-top:8px}
#comparison{white-space:pre-line}#turn-metrics{display:block;padding:12px;background:#eaf3ef;border-radius:10px}
fieldset{border:1px solid #e2e8ec;border-radius:12px;margin:16px 0;padding:14px}fieldset:disabled{opacity:.55}legend{font-weight:700}output{float:left;color:#147d72;font-variant-numeric:tabular-nums}input[type=range]{accent-color:#147d72;padding:4px!important;direction:ltr}fieldset .status{margin:4px 0 14px;font-size:12px}
[hidden]{display:none!important}.layout{display:block}.channel-shell,.workspace-head{padding:18px 22px}.channel-top{display:flex;align-items:center;justify-content:space-between;gap:12px}.muted{font-size:13px;color:#657583;margin:6px 0 12px}.eyebrow{font-size:12px;font-weight:700;color:#147d72;margin-bottom:5px}.channel-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(142px,1fr));gap:12px}.channel-card{display:flex;flex-direction:column;align-items:flex-start;gap:5px;text-align:right;background:#f8fafb;color:#243640;border:1px solid #e2e8ec;padding:15px;border-radius:12px;margin:0}.channel-card[aria-pressed="true"]{background:#e6f4ef;border:2px solid #147d72;padding:14px;color:#125c4d}.channel-card strong{font-size:16px}.channel-card small{color:#657583}.tab-bar{display:flex;flex-wrap:wrap;gap:8px;border-bottom:1px solid #e2e8ec;margin:12px 0 -18px;padding-bottom:12px}.tab-bar button{background:#f0f4f3;color:#334c45;margin:0;border-radius:8px;padding:9px 16px}.tab-bar button[aria-selected="true"]{background:#136150;color:white}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.input-action{display:flex;gap:8px;align-items:center}.input-action button{white-space:nowrap}.table-scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:right;padding:12px;border-bottom:1px solid #e2e8ec;white-space:nowrap}th{background:#f6f8fa;color:#526573}#channel-status:empty,#access:empty{display:none}#create-panel{margin-top:15px;padding:14px;background:#f6f8fa;border-radius:10px}#channel-connect-panel,#channel-teacher-panel,#channel-preview-panel{max-width:980px;margin-inline:auto}.live-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.live-badge{font-weight:700;border-radius:30px;padding:8px 12px;background:#edf1f2;color:#687784}.live-badge.active{background:#dff5e9;color:#126b47}.live-stack{display:grid;gap:12px;margin-top:16px}.live-turn{border:1px solid #dee6ea;border-radius:12px;background:#fafcfc;padding:14px}.live-turn-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}.pipeline{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.pipeline-stage{background:white;border:1px solid #e2e8ec;padding:12px;border-radius:9px;min-width:0}.pipeline-stage strong{display:block;font-size:13px;color:#12604d;margin-bottom:5px}.pipeline-stage small{display:block;color:#657583;margin-bottom:8px;overflow-wrap:anywhere}.pipeline-stage p{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;margin:4px 0}.pipeline-shadow{margin-top:10px;padding:11px;background:#fff9e9;border:1px solid #eee5c8;border-radius:8px}.pipeline-shadow p{white-space:pre-wrap;margin:5px 0}.live-options{padding:12px;border-radius:10px;background:#f6f8fa;margin:14px 0}.live-options .line{align-items:center;margin:6px 0}.live-empty{border:1px dashed #cbd6dc;padding:20px;border-radius:12px;color:#657583}.live-player{padding:10px;background:#eff7f3;border-radius:10px;margin:10px 0}.live-timing{font-size:13px;color:#657583}.stage-error{color:#ae3b25}.model-compare-output{display:grid;gap:12px;margin-top:12px}.model-compare-output .pipeline-stage{border-color:#d5e3dd}.live-header-info{font-size:13px;line-height:1.7;color:#526573;overflow-wrap:anywhere}textarea{line-height:1.5}.workspace-head h2{font-size:22px}.workspace-head .muted{margin:0}.channel-top h2{margin:0}
@media(max-width:780px){.pipeline{grid-template-columns:1fr}.layout{grid-template-columns:1fr}.form-grid{grid-template-columns:1fr}main{padding:8px}}
</style>
<main>
<header><h1>מעבדת הקול של ספיקול</h1><a href="/dashboard">ממשק הניהול</a></header>
<div id="access" class="status" role="status"></div>
<section class="channel-shell"><div class="channel-top"><div><h2>מנהל ערוצי הקול</h2><p class="muted">בחר ערוץ כדי לנהל את החיבור, המורה והבדיקות שלו.</p></div><button class="secondary" id="toggle-create">+ ערוץ חדש</button></div><div id="channel-cards" class="channel-cards" aria-label="ערוצים"></div><div id="create-panel" hidden><div class="form-grid"><div><label for="new-channel-name">שם הערוץ</label><input id="new-channel-name" maxlength="60"></div><div><label for="new-channel-id">מזהה באנגלית</label><input id="new-channel-id" dir="ltr" maxlength="40" placeholder="yiddish-test"></div><div><label for="new-channel-from">התחל מהעתק של</label><select id="new-channel-from"></select><p class="muted">מועתקים התמהיל, ה-VAD, המודל, הקול וההנחיות. טוקן הטלפון לא מועתק.</p></div></div><button id="create-channel">צור ערוץ</button></div><div id="created-links" hidden><strong>הערוץ מוכן. הקישורים שלו:</strong><label for="created-page">קישור לניהול הערוץ</label><div class="input-action"><input id="created-page" dir="ltr" readonly><button class="secondary" id="copy-created-page">העתק</button></div><label for="created-wss">כתובת WSS לטכנוליין</label><div class="input-action"><input id="created-wss" dir="ltr" readonly><button class="secondary" id="copy-created-wss">העתק</button></div></div><p id="channel-status" class="status"></p></section>
<section class="workspace-head"><div class="eyebrow">הערוץ הנבחר</div><h2 id="active-channel-title">יידיש</h2><p id="active-channel-description" class="muted"></p><nav id="channel-tabs" class="tab-bar" aria-label="מסכי הערוץ"></nav></section>
<div id="yiddish-panel" hidden>
<section id="channel-live-panel" hidden><div class="live-heading"><div><h2>אבחון שיחה בזמן אמת</h2><p class="muted">המסלול בפועל: שמע התלמיד ← תמלול ← תשובת המורה ← טקסט להקראה.</p></div><span id="live-badge" class="live-badge">ממתין לשיחה</span></div><div id="live-config" class="live-header-info"></div><p id="live-current-phase" class="status" aria-live="polite"></p><div class="live-options"><strong>הגדרות האבחון לחיוג הבא</strong><label class="line"><input id="live-capture" type="checkbox"> הצג ושמור טקסט של תמלול, תשובה והקראה</label><label class="line"><input id="live-compare" type="checkbox"> השווה שני מנועי תמלול במקביל, בלי לעכב את תשובת המורה</label><label class="line"><input id="live-audio-opt" type="checkbox"> אפשר להאזין לשמע המקורי של 3 תורי בדיקה אחרונים (זמני, לא נשמר בהיסטוריה)</label><p class="muted">השוואה במקביל צורכת קרדיטים נוספים; התמלול החלופי מוצג לאבחון בלבד ואינו משנה את התשובה. שמע זמני זמין עד 10 דקות. ההגדרות נכנסות לתוקף בחיוג הבא.</p><button id="live-options-save" disabled>שמור אפשרויות אבחון</button><span id="live-options-status" class="status"></span></div><div id="live-player" class="live-player" hidden><div class="line"><strong id="live-player-label"></strong><button class="secondary" id="live-player-close">סגור נגן</button></div><audio id="live-turn-audio" controls preload="metadata"></audio></div><div class="line"><button id="recommend-yiddish-config" class="secondary">הצג שיפור מוצע לתמלול ולמורה</button></div><div id="live-turns" class="live-stack" aria-live="polite"><div class="live-empty">חייג לערוץ. התמלול ותשובת המורה יופיעו כאן ברגע שמתקבלים.</div></div></section>
<section id="channel-connect-panel"><h2>חיבור לטלפון ולספקים</h2><p class="muted">הפרטים נשמרים לערוץ הנבחר בלבד. אין צורך בפריסה מחדש.</p><label for="yiddish-wss">כתובת WSS לטכנוליין</label><div class="input-action"><input id="yiddish-wss" dir="ltr" readonly><button id="copy-yiddish-wss" class="secondary">העתק</button></div><label for="yiddish-channel-token">מזהה הערוץ בטכנוליין (token)</label><input id="yiddish-channel-token" type="password" autocomplete="off"><label for="yiddish-speech-key">מפתח API של Yiddish Tools</label><input id="yiddish-speech-key" type="password" autocomplete="off"><p class="muted">המפתח שהעתקת מאתר Yiddish Tools. הוא משמש להקראה ולתמלול.</p><label for="channel-inworld-key">מפתח Inworld (כאשר נבחר Inworld)</label><input id="channel-inworld-key" type="password" autocomplete="off"><label for="channel-google-key">מפתח Google Cloud Text-to-Speech (כאשר נבחר Google)</label><input id="channel-google-key" type="password" autocomplete="off"><label for="yiddish-model-key">מפתח OpenRouter</label><input id="yiddish-model-key" type="password" autocomplete="off"><p class="muted">אפשר להשאיר ריק אם מפתח השרת תקין. שדה ריק אינו מוחק ערך שמור.</p><button id="model-status-check" class="secondary">בדוק חיבור ומגבלת OpenRouter</button><p id="model-status-result" class="status"></p><div class="line"><button id="channel-connect-save" disabled>שמור חיבורים</button><button class="secondary" id="go-channel-preview">לבדיקת הקול ←</button></div><p id="channel-connect-status" class="status" role="status"></p></section>
<section id="channel-teacher-panel" hidden><h2>המורה בטלפון</h2><p class="muted">השינויים יחולו בחיוג הבא לערוץ הנבחר.</p><div class="form-grid"><div><label for="yiddish-model">מודל המורה · OpenRouter</label><select id="yiddish-model"><option value="google/gemini-2.5-flash">Gemini 2.5 Flash</option><option value="google/gemini-3-flash-preview">Gemini 3 Flash</option><option value="google/gemini-3.1-flash-lite">Gemini 3.1 Flash-Lite</option><option value="google/gemini-2.5-flash-lite">Gemini 2.5 Flash-Lite</option><option value="openai/gpt-4.1-mini">GPT-4.1 mini</option><option value="qwen/qwen3-235b-a22b-2507">Qwen 3 235B</option><option value="openai/gpt-4.1">GPT-4.1 · מלא</option><option value="anthropic/claude-sonnet-4.6">Claude Sonnet 4.6</option></select></div><div><label for="channel-speech">מנוע הקראה בטלפון</label><select id="channel-speech"><option value="yiddish">Yiddish Tools</option><option value="inworld">Inworld</option><option value="google">Google Standard / WaveNet</option></select><label for="yiddish-voice">קול בטלפון</label><select id="yiddish-voice"></select><div id="channel-inworld-options" hidden><label for="channel-inworld-language">שפת Inworld</label><select id="channel-inworld-language"><option value="auto">אוטומטי</option><option value="ydd">יידיש מזרחית</option><option value="yi">יידיש כללית</option><option value="he">עברית</option><option value="en">אנגלית</option></select><label for="channel-inworld-model">מודל הקראה</label><select id="channel-inworld-model"><option value="inworld-tts-2-flash">TTS-2 Flash</option><option value="inworld-tts-2">TTS-2</option></select></div></div></div><label for="channel-stt">זיהוי דיבור של התלמיד (STT)</label><select id="channel-stt"><option value="yiddish-tools">Yiddish Tools · תמלול יידיש, אטי</option><option value="gemini">Gemini 3 Flash Preview · עברית ויידיש</option><option value="gpt4o-transcribe">GPT-4o Transcribe · מנוע STT ייעודי (ניסיוני)</option><option value="whisper-turbo">Whisper Large V3 Turbo · מנוע STT ייעודי (ניסיוני)</option></select><p class="muted">בחירה זו משנה את התמלול בלבד, לא את הקול או את מודל המורה.</p><label for="yiddish-prompt">הנחיות המורה</label><textarea id="yiddish-prompt" maxlength="6000" rows="7"></textarea><button id="use-recommended-prompt" class="secondary">הצג הנחיה מוצעת למורה ביידיש</button><label for="yiddish-greeting">משפט פתיחה</label><textarea id="yiddish-greeting" maxlength="500"></textarea><label for="channel-interruption">קטיעות בטלפון</label><select id="channel-interruption"><option value="adaptive">מאוזן · השהיה ובדיקת צליל</option><option value="observe">תצפית בלבד</option><option value="legacy">קטיעה מיידית לפי עוצמה</option><option value="adaptive_clear">השהיה וקטיעה + ניקוי בטכנוליין (ניסיוני)</option></select><fieldset><legend>כוונון זיהוי דיבור</legend><p class="muted">המחוונים זהים ל־888. בתמלול לפי תור האימות נשען על עוצמת ומשך הצליל, ללא מילים חלקיות.</p><label for="channel-energyThreshold">סף עוצמה <output id="channel-energyThreshold-value"></output></label><input id="channel-energyThreshold" type="range" min="400" max="4000" step="100"><label for="channel-minSoundMs">משך צליל לפני השהיה <output id="channel-minSoundMs-value"></output></label><input id="channel-minSoundMs" type="range" min="200" max="1200" step="50"><label for="channel-resumeSilenceMs">שקט לפני חזרה לדיבור <output id="channel-resumeSilenceMs-value"></output></label><input id="channel-resumeSilenceMs" type="range" min="200" max="1000" step="20"><button class="secondary" id="channel-reset-tuning">חזור לערכים המומלצים</button></fieldset><label for="channel-endpoint">שתיקה לזיהוי סוף תור</label><select id="channel-endpoint"><option value="500">500 ms</option><option value="700">700 ms</option><option value="1000">1,000 ms</option><option value="1500">1,500 ms</option></select><label class="line"><input id="channel-capture" type="checkbox"> שמור תמלול של שיחות הבדיקה בהיסטוריית הערוץ</label><div class="line"><button id="yiddish-save" disabled>שמור הגדרות מורה</button><button class="secondary" id="channel-rollback" disabled>חזור לגרסה הקודמת</button><button class="secondary" id="channel-export">יצא תמהיל</button></div><p id="teacher-status" class="status" role="status"></p></section>
<section id="channel-preview-panel" hidden><h2>בדיקת הקראה בדפדפן</h2><p class="muted">הבדיקה משתמשת במפתחות השמורים בערוץ הזה. היא לא משנה את קול הטלפון עד שתבחר לשמור אותו.</p><label for="channel-test-speech">ספק הקראה לבדיקה</label><select id="channel-test-speech"><option value="yiddish">Yiddish Tools</option><option value="inworld">Inworld</option><option value="google">Google Standard / WaveNet</option></select><label for="channel-test-voice">קול להשוואה</label><select id="channel-test-voice"></select><label for="channel-sample">טקסט להקראה</label><textarea id="channel-sample" maxlength="1000">שלום עליכם! ווי גייט עס דיר היינט?</textarea><div class="line"><button id="yiddish-listen">הפק ונגן שמע</button><button id="choose-phone-voice" class="secondary">בחר קול זה לטלפון</button></div><p id="yiddish-status" class="status" role="status"></p><audio id="channel-audio" controls preload="metadata" hidden></audio><a id="channel-download" download="speakcall-yiddish.wav" hidden>הורד קובץ WAV</a><hr><h2>השוואת תמלול</h2><p class="muted">בחר הקלטה של עד 12 שניות בדיבור בעברית, ביידיש או בשתיהן. המנועים שבחרת יקבלו אותו שמע טלפוני.</p><label for="stt-sample-file">קובץ שמע</label><input type="file" accept="audio/*,.wav,.mp3" id="stt-sample-file"><div class="line" id="stt-test-options"><label><input type="checkbox" value="gemini" checked> Gemini</label><label><input type="checkbox" value="yiddish-tools" checked> Yiddish Tools</label><label><input type="checkbox" value="gpt4o-transcribe" checked> GPT-4o Transcribe</label><label><input type="checkbox" value="whisper-turbo" checked> Whisper Turbo</label></div><button id="stt-compare">השווה תמלול וזמן תגובה</button><div id="stt-compare-result" class="feed" aria-live="polite"></div><hr><h2>השוואת מוח המורה</h2><p class="muted">שלח בדיוק אותו תמלול למודלים שונים והשווה את התשובה הכתובה. אין שינוי בהגדרות הערוץ עד שתשמור.</p><label for="model-test-text">הטקסט כפי שהתלמיד תומלל</label><textarea id="model-test-text" maxlength="1000">איך אומרים ביידיש ״אני רוצה לשתות כוס מים״?</textarea><label class="line"><input id="model-test-recommended" type="checkbox"> בדוק עם הנחיית המורה המוצעת ליידיש (במקום ההנחיה השמורה)</label><div class="line" id="model-test-options"><label><input type="checkbox" value="google/gemini-2.5-flash" checked> Gemini 2.5 Flash</label><label><input type="checkbox" value="openai/gpt-4.1-mini"> GPT-4.1 mini</label><label><input type="checkbox" value="qwen/qwen3-235b-a22b-2507"> Qwen</label><label><input type="checkbox" value="openai/gpt-4.1" checked> GPT-4.1 מלא</label><label><input type="checkbox" value="anthropic/claude-sonnet-4.6" checked> Claude Sonnet 4.6</label></div><button id="model-test-run">השווה תשובות כתובות</button><p id="model-test-status" class="status"></p><div id="model-test-results" class="model-compare-output"></div></section>
<section id="channel-calls-panel" hidden><div class="channel-top"><h2>שיחות בערוץ</h2><button id="reload-channel-calls" class="secondary">רענן</button></div><p id="channel-calls-status" class="status"></p><div class="table-scroll"><table><thead><tr><th>זמן</th><th>משך</th><th>שמע ראשון בפתיחה</th><th>זמן תגובה לתלמיד</th><th>תמלול / מודל / קול</th><th>קול</th><th>תורים</th><th>סיום</th></tr></thead><tbody id="channel-calls-rows"></tbody></table></div><label for="channel-call-select">שיחה להצגה</label><select id="channel-call-select"><option value="">עקוב אחרי השיחה האחרונה</option></select><div class="metrics"><div>מודל וקול<b id="channel-call-config">—</b></div><div>טוקנים · קלט / פלט<b id="channel-call-tokens">—</b></div><div>עלות בדולרים<b id="channel-call-cost">—</b></div><div>שמע ראשון בפתיחה<b id="channel-call-latency">—</b></div></div><p id="channel-cost-detail" class="muted"></p><h2>מדדי קטיעה ותגובה</h2><div id="channel-turn-metrics" class="metrics"></div><p id="channel-call-tuning" class="muted"></p><label for="channel-call-compare">השווה מול שיחה</label><select id="channel-call-compare"><option value="">בחר שיחה שהסתיימה</option></select><div id="channel-comparison" class="status"></div><h2>תמלול</h2><div id="channel-transcript" class="feed" role="log"></div><h2 style="margin-top:16px">אירועים</h2><div id="channel-events" class="feed log" role="log"></div><p class="muted">תמלול ומדדים מפורטים נשמרים משיחות חדשות בלבד. אין ערבוב עם היסטוריית שלוחה 888.</p></section>
</div>
<div class="layout" id="english-layout" hidden>
<div>
<section id="english-settings-panel" hidden>
<h2>טיוטת תמהיל הקול</h2>
<p class="status">אותה טיוטה משמשת לדגימה, לשיחת המיקרופון ולשמירה לחיוג הבא ל־888.</p>
<p class="status">מנוע תמלול: Soniox · מנוע שיחה: <span id="english-model-provider">OpenRouter</span>. שיחות המורה בשלוחות 1 ו־888 משתמשות בתמהיל Cascade. הפורטל מנוהל בנפרד.</p>
<label for="model">מודל המורה</label><select id="model" disabled></select>
<div class="line"><button type="button" class="secondary" id="preset-budget" disabled>חסכוני · WaveNet</button><button type="button" class="secondary" id="preset-balanced" disabled>מאוזן · Soniox</button><button type="button" class="secondary" id="preset-premium" disabled>פרימיום · Inworld TTS-2</button><button type="button" class="secondary" id="preset-chirp" disabled>Chirp 3 HD · דו־לשוני</button></div>
<p class="muted">בחירת תמהיל ממלאת את הטופס בלבד. שמור ואז חייג 888.</p>
<label for="speech">מנוע הקראה</label>
<select id="speech" disabled><option value="inworld">Inworld</option><option value="google">Google Standard / WaveNet / Chirp 3 HD</option><option value="soniox">Soniox TTS</option></select>
<div id="phone-inworld" hidden><label for="phone-inworld-model">מודל Inworld לשיחה חיה</label><select id="phone-inworld-model"><option value="inworld-tts-2-flash">TTS-2 Flash</option><option value="inworld-tts-2">TTS-2 מלא</option></select>
<label for="phone-inworld-language">שפת ההקראה</label><select id="phone-inworld-language"><option value="auto">אוטומטי</option><option value="he">עברית</option><option value="en">אנגלית</option><option value="mixed">דו־לשוני (TTS-2 מלא)</option></select></div>
<label for="voice">קול</label><select id="voice" disabled></select>
<div id="phone-google" hidden>
<label for="phone-google-key">מפתח Google לטלפון</label>
<input id="phone-google-key" type="password" autocomplete="off" placeholder="הדבק פעם אחת את מפתח Google Cloud">
</div>
<p id="chirp-note" class="muted" hidden>Chirp 3 HD · זמין רק ב־888 · אומדן $30 למיליון תווים · מהירות ברירת המחדל של הקול.</p>
<label for="speed">מהירות הקראה · רגיל 1.0</label><input type="number" id="speed" min="0.5" max="1.5" step="0.05" disabled>
<label for="temperature">טמפרטורת מודל · ריק משתמש בברירת המחדל</label><input type="number" id="temperature" min="0" max="2" step="0.05" disabled>
<label for="languages">רמזי שפה לתמלול · למשל he, en · ריק יורש מהתבנית</label><input id="languages" dir="ltr" maxlength="48" disabled>
<label for="interruption">קטיעת דיבור בשיחה חיה</label>
<select id="interruption" disabled>
<option value="adaptive">מאוזן · זיהוי מילה או צליל רציף לפי המחוונים</option>
<option value="observe">תצפית בלבד עד סוף תור</option>
<option value="legacy">קטיעה מיידית לפי עוצמה</option>
<option value="adaptive_clear">השהיה וחידוש + ניקוי בטכנוליין (ניסיוני)</option>
</select>
<fieldset id="tuning-fields" disabled>
<legend>כוונון זיהוי דיבור</legend>
<p class="status">חל על מצבי הקטיעה המאוזנים בתמהיל. שינוי חל בחיוג הבא ל־888 לאחר שמירה; לשלוחה 1 יש להחיל את התמהיל השמור.</p>
<label for="energyThreshold">סף עוצמה <output id="energyThreshold-value"></output></label>
<input id="energyThreshold" type="range" min="400" max="4000" step="100" aria-describedby="energy-help">
<p id="energy-help" class="status">גבוה יותר מתעלם מרעשים חלשים, אך עלול לפספס דיבור חלש. יחידות עוצמה דיגיטליות, לא דציבלים.</p>
<label for="minSoundMs">משך צליל לפני השהיה <output id="minSoundMs-value"></output></label>
<input id="minSoundMs" type="range" min="200" max="1200" step="50" aria-describedby="sound-help">
<p id="sound-help" class="status">ארוך יותר מסנן נשיפות ורעשים קצרים. מילה שזוהתה בתמלול יכולה לקטוע מוקדם יותר.</p>
<label for="resumeSilenceMs">שקט לפני חזרה לדיבור <output id="resumeSilenceMs-value"></output></label>
<input id="resumeSilenceMs" type="range" min="200" max="1000" step="20" aria-describedby="resume-help">
<p id="resume-help" class="status">זמן ההמתנה אחרי שהרעש נחלש, אם לא זוהתה מילה. נמוך יותר חוזר מהר. ההשהיה מוגבלת בכל מקרה ל־1,100 מילישניות.</p>
<button id="reset-tuning" class="secondary" type="button">חזור לערכים המומלצים</button>
</fieldset>
<label for="endpoint">שתיקה לזיהוי סוף תור</label>
<select id="endpoint" disabled><option value="">לפי הגדרת המורה</option><option value="500">500 ms</option><option value="700">700 ms</option><option value="1000">1,000 ms</option><option value="1500">1,500 ms</option></select>
<p class="status">שתיקה ארוכה יותר מאפשרת לחשוב באמצע משפט, אך מאריכה את ההמתנה לתשובת המורה.</p>
<label class="line"><input id="capture" type="checkbox" disabled> תמלול שיחות הבדיקה והצגתן בהיסטוריה</label>
<label for="coach">מאמן השיעור (חוקים, בלי השהיה)</label>
<select id="coach" disabled><option value="off">כבוי</option><option value="shadow">צל: רק רושם מה היה עושה</option><option value="active">פעיל: שולח הנחיות למורה</option></select>
<label for="semantic">המנהל הסמנטי (מודל נוסף, עד 700ms השהיה במצב פעיל)</label>
<select id="semantic" disabled><option value="off">כבוי</option><option value="shadow">צל: רק רושם מה היה עושה</option><option value="active">פעיל: שולח הנחיות למורה</option></select>
<p class="status">המנהל הסמנטי פועל רק כשהמאמן לא כבוי, ורק כששמירת התמלולים מותרת לתלמיד.</p>
<div class="line"><button id="save" disabled>שמור לחיוג הבא</button><button class="secondary" id="rollback" disabled>חזור לגרסה הקודמת</button></div>
<div id="settings-status" class="status" role="status"></div>
<button class="secondary" id="export" disabled>יצא תמהיל שמור לשלוחה 1</button>
<div id="export-status" class="status" role="status"></div>
<div id="handoff" hidden>
<label for="handoff-data">תמהיל להעברה למתכנת</label>
<textarea id="handoff-data" readonly dir="ltr" rows="8"></textarea>
<button class="secondary" id="copy-handoff">העתק תמהיל</button>
<button class="secondary" id="download-handoff">הורד JSON</button>
</div>
</section>
<section id="school-panel" hidden>
<h2>מורה בשלוחה 1</h2>
<p id="school-status" class="status" role="status"></p>
<p class="status">ההחלה מוגבלת לכניסה הראשית לבית הספר, לא למורה אישי מסוים. הנחיות ותלמידים נשארים ללא שינוי.</p>
<details><summary>תמהיל מבוקש מול התמהיל הצפוי אחרי החלה</summary><dl>
<dt>טיוטה מבוקשת</dt><dd id="school-draft" dir="auto"></dd>
<dt>תמהיל צפוי עכשיו</dt><dd id="school-effective" dir="auto"></dd>
<dt>תמהיל צפוי אחרי החלת התמהיל השמור</dt><dd id="school-after" dir="auto"></dd>
</dl>
<p class="status">זמינות הספקים נבדקת לפי החיבורים המוגדרים, לא באמצעות חיוג. אם התמהיל לא זמין, שיחת מורה בכניסה הראשית תשמיע הודעת תקלה.</p></details>
<button id="school-promote" disabled>החל את התמהיל השמור על שלוחה 1</button>
<button id="school-rollback" class="secondary" disabled>שחזר את התמהיל הקודם בשלוחה 1</button>
<fieldset id="school-tiers"><legend>תמהיל נפרד למתעניינים ולמשלמים</legend>
<p class="muted">שמור כל תמהיל אחרי בדיקה בחיוג 888. החלוקה כבויה כברירת מחדל; שמירת תמהיל לבדה אינה משנה את שלוחה 1. הפעלה נפרדת תחיל את החלוקה רק מהחיוג הבא, ולא על תרגום בסיסי או שיחות חריגות.</p>
<p id="tier-status" class="status" role="status"></p>
<p><strong>מתעניינים / ללא חיוב אמיתי</strong></p><p id="tier-interest" class="muted"></p>
<div class="line"><button class="secondary" id="tier-save-interest" disabled>שמור את 888 למתעניינים</button><button class="secondary" id="tier-test-interest" disabled>הפעל ב־888 לבדיקה</button></div>
<p><strong>לקוחות ששילמו בפועל</strong></p><p id="tier-paid" class="muted"></p>
<div class="line"><button class="secondary" id="tier-save-paid" disabled>שמור את 888 למשלמים</button><button class="secondary" id="tier-test-paid" disabled>הפעל ב־888 לבדיקה</button></div>
<div class="line"><button id="tier-enable" disabled>הפעל חלוקה בשלוחה 1</button><button id="tier-disable" class="secondary" disabled>כבה וחזור לברירת המחדל</button></div>
</fieldset>
</section>
<section id="english-preview-panel" hidden>
<h2>בדיקה בדפדפן</h2>
<button id="trial-toggle" disabled>התחל שיחת ניסיון במיקרופון</button>
<p id="trial-status" class="status" role="status">שיחת הניסיון משתמשת במנוע, בקול ובכוונון של הטיוטה, בלי לשמור אותם ל־888.</p>
<details><summary>בדיקת רכיב בודד</summary>
<p class="status">דגימת טקסט או קול אינה שיחה: אין בה תמלול, זיהוי סוף תור או קטיעות. צליל היסוס אינו ממומש במנועי המעבדה.</p>
<label for="mode">מה לבדוק</label>
<select id="mode"><option value="model">תשובת המודל שבטיוטה</option><option value="speech">דגימת הקול שבטיוטה</option></select>
<label for="preview-language" id="preview-language-label" hidden>שפת ההקראה (לבדיקה בלבד)</label>
<select id="preview-language" hidden><option value="auto">זיהוי אוטומטי</option><option value="mixed">דו־לשוני (TTS-2 מלא)</option><option value="ydd">יידיש מזרחית (ydd)</option><option value="yi">יידיש כללית (yi)</option><option value="he">עברית</option><option value="en">אנגלית</option></select>
<label for="preview-tts-model" id="preview-tts-model-label" hidden>מודל Inworld (לבדיקה בלבד)</label>
<select id="preview-tts-model" hidden><option value="inworld-tts-2-flash">TTS-2 Flash</option><option value="inworld-tts-2">TTS-2</option></select>
<label for="key">מפתח ספק</label><input id="key" type="password" autocomplete="off" placeholder="אופציונלי · החיבור הקיים כבר מוגדר">
<label for="prompt" id="prompt-label">הנחיות לניסוי</label><textarea id="prompt">אתה מורה לאנגלית. תן תיקון קצר, ואז בקש מהלומד לנסות שוב.</textarea>
<label for="sample">טקסט לבדיקה</label><textarea id="sample" maxlength="1000">Yesterday I go to the store.</textarea>
<button id="preview" disabled>הפעל בדיקה</button>
<div id="preview-status" class="status" role="status"></div>
<div id="answer" dir="auto"></div><audio id="audio" controls preload="metadata" hidden></audio><a id="preview-download" hidden>הורד קובץ שמע</a>
</details>
</section>
</div>
<section id="english-calls-panel" hidden>
<h2>שיחה חיה והיסטוריית ניסויים · דפדפן ו־888</h2>
<p class="status">ההשוואה כוללת מדדים ותמלול אם הופעל. אין הקלטת שיחה זמינה בסביבת 888 המבודדת.</p>
<label for="calls">שיחה</label><select id="calls"><option value="">עקוב אחרי השיחה האחרונה</option></select>
<div id="live-status" class="status" role="status"></div>
<div class="metrics">
<div>מודל וקול<b id="active-config">—</b></div>
<div>טוקנים · קלט / פלט<b id="tokens">—</b></div>
<div>עלות בדולרים<b id="cost">—</b></div>
<div>מתחילת השיחה עד שמע ראשון לקו<b id="latency">—</b></div>
</div>
<div id="cost-detail" class="status"></div>
<div id="summary" class="status"></div>
<h2>מדדי קטיעה ותגובה</h2><div id="turn-metrics" class="metrics" aria-live="polite"></div>
<p class="status">חזרה לדיבור מציינת השהיה ללא אישור דיבור מהתמלול. מספר נמוך יותר לבדו אינו מעיד על שיחה טובה יותר.</p>
<div id="call-tuning" class="status"></div>
<label for="compare">השווה מול שיחה</label><select id="compare"><option value="">בחר שיחה שהסתיימה</option></select>
<div id="comparison" class="status" role="status"></div>
<h2>תמלול</h2>
<div id="transcript" class="feed" role="log"></div>
<h2 style="margin-top:16px">אירועים וכלי מורה</h2>
<div id="events" class="feed log" role="log"></div>
</section>
</div>
</main>
<script>
const $ = id => document.getElementById(id);
const base = '/dashboard/pilot-888/';
const tuningDefaults = ${JSON.stringify(DEFAULT_TURN_TUNING)};
const recommendedYiddishPrompt = ${JSON.stringify(recommendedYiddishPrompt)};
const tuningKeys = Object.keys(tuningDefaults);
const sonioxVoices = ${JSON.stringify(sonioxVoices)};
function readDraft() {
  return {
    model:$('model').value, voice:$('voice').value, capture:$('capture').checked, speech:$('speech').value,
    inworldModel:$('phone-inworld-model')?.value||'inworld-tts-2-flash',speechLanguage:$('phone-inworld-language')?.value||'auto',
    coach:$('coach').value, semantic:$('semantic').value,
    tuning:readTuning(), interruption:$('interruption').value, endpointMs:$('endpoint').value ? Number($('endpoint').value) : null,
    speed:Number($('speed').value || 1), temperature:$('temperature').value === '' ? null : Number($('temperature').value),
    languages:$('languages').value.split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  };
}
function draftChanged() {
  const draft = readDraft(), active = version.active;
  return (draft.speech === 'google' && $('phone-google-key').value.trim() !== '') ||
    ['model','voice','speech','interruption','capture','coach','semantic','speed'].some(key => draft[key] !== active[key]) ||
    draft.inworldModel !== (active.inworldModel||'inworld-tts-2-flash') || draft.speechLanguage !== (active.speechLanguage||'auto') ||
    draft.endpointMs !== (active.endpointMs ?? null) || draft.temperature !== (active.temperature ?? null) ||
    JSON.stringify(draft.languages) !== JSON.stringify(active.languages ?? []) || tuningChanged();
}
function readTuning() { return Object.fromEntries(tuningKeys.map(key => [key, Number($(key).value)])); }
function setTuning(values) {
  for (const key of tuningKeys) { $(key).value = values?.[key] ?? tuningDefaults[key]; showTuningValue(key); }
}
function showTuningValue(key) { $(key + '-value').textContent = $(key).value + (key === 'energyThreshold' ? '' : ' ms'); }
function enableTuning() { $('tuning-fields').disabled = !version || !['adaptive','adaptive_clear'].includes($('interruption').value); }
function tuningChanged() { return tuningKeys.some(key => readTuning()[key] !== (version.active.tuning?.[key] ?? tuningDefaults[key])); }
function measurementText(measurements, summary) {
  if (!measurements?.events_count) return 'אין מדידות שמורות';
  const rate = summary?.duration_seconds ? (measurements.interruptions * 60 / summary.duration_seconds).toFixed(2) : null;
  return measurements.pauses + ' השהיות · ' + measurements.resumes + ' חזרות · ' + measurements.interruptions + ' קטיעות' +
    (rate === null ? '' : ' · ' + rate + ' קטיעות לדקה') +
    (measurements.response_ms == null ? '' : ' · תגובה ממוצעת ' + Math.round(measurements.response_ms) + ' ms');
}
function configurationText(row) {
  let settings; try { settings = JSON.parse(row?.details_json || '{}'); } catch { return 'הגדרות השיחה אינן זמינות'; }
  if (!settings.tuning) return 'המחוונים לא תועדו בשיחה זו';
  return 'בשיחה זו: סף ' + settings.tuning.energyThreshold + ' · צליל רציף ' + settings.tuning.minSoundMs +
    ' ms · חזרה אחרי ' + settings.tuning.resumeSilenceMs + ' ms · סוף תור ' + settings.endpoint_ms + ' ms' +
    (settings.speed == null ? '' : ' · מהירות ' + settings.speed) +
    (settings.temperature == null ? '' : ' · טמפרטורה ' + settings.temperature) +
    (settings.language_hints?.length ? ' · שפות ' + settings.language_hints.join(', ') : '');
}
let currentMeasurements, comparisonMeasurements, comparisonConfiguration;
let catalog, version, lastSummary, comparisonSummary, selectedCall = '', lastEvent = 0, lastTurn = 0, captureEnabled, polling = false, authorized = false;
const money = value => '$' + Number(value).toFixed(5);
const date = value => new Date(value).toLocaleString('he-IL',{timeZone:'Asia/Jerusalem'});
const write = (id, text) => { $(id).textContent = text; };
async function api(path, method = 'GET', body) {
  const response = await fetch(base + path, { method, cache: 'no-store',
    headers: body ? {'Content-Type':'application/json'} : undefined,
    body: body ? JSON.stringify(body) : undefined });
  if (response.status === 401) throw new Error('כדי לטעון נתונים, התחבר פעם אחת לחשבון הניהול הרגיל של ספיקול באותו אתר.');
  if (response.status === 403) throw new Error('המעבדה זמינה בחשבון בעלים.');
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || ('הפעולה נכשלה (' + response.status + ').'));
  }
  return response.json();
}
function options(id, entries, selected) {
  $(id).replaceChildren(...entries.map(item => new Option(item.name, item.id)));
  if (selected && !entries.some(item => item.id === selected)) $(id).add(new Option(selected + ' · הגדרה שמורה', selected));
  if (selected) $(id).value = selected;
}
const isChirpVoice = voice => voice.includes("-Chirp3-HD-") || voice.startsWith("chirp-mix-");
function fallbackEditor(panel, initial, save) {
  panel.querySelector('.fallback-editor')?.remove();
  const list = [...(initial ?? [])];
  const editor = document.createElement('fieldset');
  editor.className = 'fallback-editor';
  const legend = document.createElement('legend');
  legend.textContent = 'קולות גיבוי · לפי סדר הניסיון';
  const status = document.createElement('p');
  status.setAttribute('role','status');
  const voice = document.createElement('select');
  voice.setAttribute('aria-label','קול גיבוי חדש');
  const choices = [
    ...sonioxVoices.map(voice => ({provider:'soniox',voice,label:'Soniox · '+voice})),
    ...catalog.voices.google.filter(item => !isChirpVoice(item.id)).map(item => ({provider:'google',voice:item.id,label:'Google · '+item.name})),
  ];
  voice.replaceChildren(...choices.map((item, i) => new Option(item.label, String(i))));
  const same = (a,b) => a.provider === b.provider && a.voice === b.voice;
  const rows = document.createElement('ol');
  const button = (label, action) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.onclick = action;
    return node;
  };
  const add = button('הוסף קול גיבוי', () => {
    const selected = choices[Number(voice.value)];
    if (list.length >= 4 || list.some(item => same(item, selected))) return;
    list.push({provider:selected.provider,voice:selected.voice});
    render();
  });
  function render() {
    add.disabled = list.length >= 4;
    rows.replaceChildren(...list.map((item,i) => {
      const row = document.createElement('li');
      const move = delta => { [list[i],list[i+delta]] = [list[i+delta],list[i]]; render(); };
      const up = button('העלה', () => move(-1));
      const down = button('הורד', () => move(1));
      up.disabled = i === 0;
      down.disabled = i === list.length - 1;
      row.append(choices.find(choice => same(item,choice))?.label || item.voice, up, down,
        button('הסר', () => { list.splice(i,1); render(); }));
      return row;
    }));
  }
  const persist = async value => {
    editor.disabled = true;
    try {
      await save(value);
      if (value === null) { list.length = 0; render(); }
      status.textContent = value === null ? 'התנהגות ברירת המחדל שוחזרה.' : 'נשמר לחיוג הבא.';
    } catch (error) { status.textContent = error.message; }
    finally { editor.disabled = false; }
  };
  status.textContent = initial == null ? 'התנהגות ברירת המחדל פעילה.' : initial.length ? 'רשימת הגיבוי השמורה.' : 'גיבויים כבויים.';
  editor.append(legend, rows, voice, add, button('שמור גיבויים', () => persist([...list])),
    button('שחזר ברירת מחדל', () => persist(null)), status);
  panel.append(editor);
  render();
}
function englishFallbackEditors() {
  const save = mode => async fallbackVoices => Object.assign(version, await api('settings','PUT',{production:mode,fallbackVoices}));
  fallbackEditor($('school-panel'), version.productionFallbackVoices, save('fallbacks'));
  fallbackEditor($('english-settings-panel'), version.active.fallbackVoices, save('pilot-fallbacks'));
}
function showChirpNote() {
  const chirp = $('speech').value === 'google' && isChirpVoice($('voice').value);
  $('chirp-note').hidden = !chirp;
  $('speed').disabled = chirp || !version;
}
function phoneVoices(selected) {
  const speech = $('speech').value;
  options('voice', catalog.voices[speech], selected);
  showChirpNote();
  $('phone-google').hidden = speech !== 'google';
  $('phone-inworld').hidden=speech!=='inworld';
  $('phone-google-key').placeholder = version.googleConfigured ? 'מפתח כבר שמור · השאר ריק כדי להשתמש בו' : 'הדבק פעם אחת את מפתח Google Cloud';
}
function mixText(mix) {
  const tuning = mix.tuning ?? tuningDefaults;
  return [
    'Soniox + ' + (catalog?.directText?'Google Gemini Direct':'OpenRouter') + ' + ' + (mix.speech === 'google' ? 'Google' : mix.speech==='soniox' ? 'Soniox TTS' : 'Inworld '+(mix.inworldModel||'inworld-tts-2-flash')+' / '+(mix.speechLanguage||'auto')),
    mix.model + ' / ' + mix.voice, 'מהירות ' + (mix.speech === 'google' && isChirpVoice(mix.voice) ? 'ברירת הספק' : mix.speed),
    'טמפרטורה ' + (mix.temperature ?? 'מהתבנית / ספק'),
    'רמזי שפה ' + (mix.languages?.length ? mix.languages.join(', ') : 'מהתבנית / עברית ואנגלית'),
    'קטיעה ' + mix.interruption, 'סוף תור ' + (mix.endpointMs ? mix.endpointMs + ' ms' : 'מהתבנית'),
    'כוונון ' + [tuning.energyThreshold, tuning.minSoundMs, tuning.resumeSilenceMs].join(' / '),
  ].join(' · ');
}
function currentSchoolMix() {
  const { production, productionEffective } = version;
  return productionEffective ? mixText(productionEffective) : production ? 'חסר חיבור לספק בתמהיל שפורסם' : 'לא הוחל תמהיל';
}
function afterSchoolApply() {
  return version.activeEffective
    ? mixText(version.activeEffective) + ' · שיחות במכסת הבסיס בשלוחה 1 ממשיכות להשתמש בתרגום הבסיסי של Gemini, לא ב־Cascade.'
    : 'לא ניתן להחיל · חסר חיבור לספק בתמהיל השמור ל־888';
}
function showSchool() {
  const { production, productionEffective, productionCanRollback } = version;
  showSchoolDraft();
  write('school-effective', currentSchoolMix());
  write('school-after', afterSchoolApply());
  write('school-status', productionEffective ? 'תמהיל Cascade מוגדר לשלוחה 1.' : production ? 'התמהיל שפורסם אינו זמין.' : 'לא הוחל תמהיל על שלוחה 1.');
  $('school-promote').disabled = false;
  $('school-rollback').disabled = !productionCanRollback;
  englishFallbackEditors();
  showTiers();
}
function showTiers() {
  const tiers=version.productionTiers||{enabled:false};
  for(const tier of ['interest','paid']){
    write('tier-'+tier,tiers[tier]?mixText(tiers[tier]):'טרם נשמר תמהיל.');
    $('tier-save-'+tier).disabled=Boolean(tiers.enabled)||!version.activeEffective;
    $('tier-test-'+tier).disabled=!tiers[tier];
  }
  $('tier-enable').disabled=Boolean(tiers.enabled)||!tiers.interest||!tiers.paid||!version.productionEffective;
  $('tier-disable').disabled=!tiers.enabled;
  write('tier-status',tiers.enabled?'החלוקה פעילה מהחיוג הבא.':'החלוקה כבויה; תמהיל ברירת המחדל של שלוחה 1 לא השתנה.');
}
async function tierAction(mode,tier){
  const tiers=version.productionTiers||{enabled:false};
  try{
    if(mode==='tier-save'&&draftChanged()){write('tier-status','שמור את הטיוטה ל־888 ובדוק אותה לפני שמירת הקהל.');return;}
    if(mode==='tier-enable'&&!confirm('להפעיל את שני התמהילים השמורים בשלוחה 1 מהחיוג הבא? יש לבדוק את שניהם בפועל ב־888 לפני ההפעלה.'))return;
    if(mode==='tier-disable'&&!confirm('לכבות את החלוקה ולחזור לתמהיל ברירת המחדל מהחיוג הבא?'))return;
    const result=await api('settings','PUT',{production:mode,tier,expectedMix:mode==='tier-save'?version.active:undefined,expectedTiers:mode==='tier-enable'?tiers:undefined});
    Object.assign(version,result);showSchool();
  }catch(error){write('tier-status',error.message);}
}
async function testTier(tier){
  const mix=version.productionTiers?.[tier];
  if(!mix||!confirm('להעביר את התמהיל השמור ל־888 בלבד, לצורך חיוג בדיקה? שלוחה 1 לא תשתנה.'))return;
  try{
    const result=await api('settings','PUT',{...mix,capture:version.active.capture,coach:version.active.coach,semantic:version.active.semantic});
    applySettings(result);selectChannel('888');write('settings-status','התמהיל השמור מוכן לחיוג־בדיקה ב־888 בלבד.');
  }catch(error){write('tier-status',error.message);}
}
function showSchoolDraft() {
  if (version) write('school-draft', mixText(readDraft()));
}
function applySettings(result) {
  version = {...version, ...result};
  options('model', catalog.models, result.active.model);
  $('speech').value = result.active.speech || 'inworld';
  $('phone-inworld-model').value=result.active.inworldModel||'inworld-tts-2-flash';
  $('phone-inworld-language').value=result.active.speechLanguage||'auto';
  phoneVoices(result.active.voice);
  $('capture').checked = Boolean(result.active.capture);
  $('coach').value = result.active.coach || 'active';
  $('semantic').value = result.active.semantic || 'off';
  $('interruption').value = result.active.interruption || 'adaptive';
  $('endpoint').value = result.active.endpointMs ?? '';
  $('speed').value = result.active.speed;
  $('temperature').value = result.active.temperature ?? '';
  $('languages').value = (result.active.languages ?? []).join(', ');
  setTuning(result.active.tuning); enableTuning();
  for (const id of ['model','speech','voice','interruption','endpoint','speed','temperature','languages','capture','coach','semantic','save','export','trial-toggle','preset-budget','preset-balanced','preset-premium','preset-chirp']) $(id).disabled = false;
  showChirpNote();
  $('rollback').disabled = !result.previous;
  showSchool();
}
async function save(rollback) {
  $('save').disabled = $('rollback').disabled = true;
  try {
    applySettings(await api('settings', 'PUT', rollback ? {rollback:true} : {
      ...readDraft(),
      googleKey:$('speech').value === 'google' ? $('phone-google-key').value : undefined }));
    $('phone-google-key').value = '';
    $('handoff').hidden = true;
    write('export-status', '');
    write('settings-status', (rollback ? 'הגרסה הקודמת שוחזרה. ' : 'הגרסה נשמרה. ') + 'השינוי יחול בחיוג הבא.');
  } catch (error) {
    write('settings-status', error.message);
    $('save').disabled = false;
    $('rollback').disabled = !version.previous;
  }
}
function updatePreview() {
  const isModel = $('mode').value === 'model';
  const isInworld = !isModel && $('speech').value === 'inworld';
  for (const id of ['preview-language','preview-language-label','preview-tts-model','preview-tts-model-label']) $(id).hidden = !isInworld;
  $('key').value = '';
  $('key').disabled = isModel && !!catalog?.directText;
  $('key').placeholder = isModel || $('speech').value !== 'google' ? 'אופציונלי · חיבור הספק המוגדר בשרת' : 'מפתח Google לדגימה, אם לא הוגדר בשרת';
  $('prompt').hidden = $('prompt-label').hidden = !isModel;
}
function resetAudio(audioId,linkId){const audio=$(audioId),link=$(linkId);audio.pause();if(audio.dataset.url){URL.revokeObjectURL(audio.dataset.url);delete audio.dataset.url;}audio.removeAttribute('src');audio.hidden=true;link.removeAttribute('href');link.hidden=true;}
async function presentAudio(data,audioId,linkId,statusId){
  if(!data.audio)throw new Error('לא התקבלו נתוני שמע');resetAudio(audioId,linkId);
  const audio=$(audioId),link=$(linkId);const mime=data.mime||'audio/mpeg';const raw=atob(data.audio);const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));if(bytes.length<44)throw new Error('קובץ השמע שהתקבל ריק');
  const url=URL.createObjectURL(new Blob([bytes],{type:mime}));audio.dataset.url=url;audio.hidden=false;link.href=url;link.download='speakcall-preview.'+(mime==='audio/wav'?'wav':'mp3');link.hidden=false;
  const ready=new Promise((resolve,reject)=>{const cleanup=()=>{clearTimeout(timer);audio.removeEventListener('loadedmetadata',ok);audio.removeEventListener('error',fail);};const ok=()=>{cleanup();resolve();};const fail=()=>{cleanup();reject(new Error('הדפדפן לא הצליח לפענח את השמע. ניתן להוריד את הקובץ.'));};const timer=setTimeout(fail,7000);audio.addEventListener('loadedmetadata',ok,{once:true});audio.addEventListener('error',fail,{once:true});});
  audio.src=url;audio.load();await ready;
  const duration=Number.isFinite(audio.duration)?audio.duration:data.durationSeconds;
  write(statusId,'שמע מוכן · '+(duration?duration.toFixed(1)+' שניות · ':'')+data.ms+' ms'+(typeof data.estimatedCostUsd==='number'?' · אומדן $'+data.estimatedCostUsd.toFixed(6):'')+' · לחץ על נגן או הורד את הקובץ');
  try{await audio.play();}catch{ /* Safari/Chrome may require a second deliberate click. */ }
}
async function preview() {
  $('preview').disabled = true;
  write('preview-status', 'מחכה לתשובה מהספק…');
  write('answer', '');
  resetAudio('audio','preview-download');
  try {
    const draft = readDraft();
    const mode = $('mode').value === 'model' ? 'model' : draft.speech;
    const key = $('key').value || (mode === 'google' ? $('phone-google-key').value : '');
    const data = await api('preview', 'POST', { ...draft, mode, key, text:$('sample').value, prompt:$('prompt').value,
      ...(mode === 'inworld' ? { language:$('preview-language').value, ttsModel:$('preview-tts-model').value } : {}) });
    write('preview-status', data.ms + ' אלפיות שנייה' + (data.usage ?
      ' · קלט ' + (data.usage.prompt_tokens ?? '—') + ' · פלט ' + (data.usage.completion_tokens ?? '—') +
      (typeof data.usage.cost === 'number' ? ' · ' + money(data.usage.cost) : '') :
      data.characters ? ' · ' + data.characters + ' תווים' : ''));
    if (data.text) write('answer', data.text);
    if (data.audio) {if(mode==='yiddish'&&enteredKey){$('key').value='';$('yiddish-speech-key').placeholder='מפתח שמור · ריק לשמירתו';}await presentAudio(data,'audio','preview-download','preview-status');}
  } catch (error) { write('preview-status', error.message); }
  finally { $('preview').disabled = false; }
}
function append(id, text, direction) {
  const box = $(id);
  const follow = box.scrollHeight - box.clientHeight - box.scrollTop < 30;
  if (direction === 'output' && box.lastElementChild?.dataset.direction === direction) {
    box.lastElementChild.append(text);
  } else {
    const line = document.createElement('p');
    line.dir = 'auto';
    line.dataset.direction = direction || '';
    line.textContent = (direction ? (direction === 'input' ? 'לומד · ' : 'מורה · ') : '') + text;
    box.append(line);
  }
  if (follow) box.scrollTop = box.scrollHeight;
}
const eventLabels = {
  session_started:'תחילת שיחה', access_checked:'בדיקת גישה', learning_plan_ready:'תוכנית שיעור נטענה',
  cascade_connect_started:'חיבור למנוע הקול', greeting_sent:'פתיחה נשלחה למודל', first_pbx_audio:'שמע ראשון מהקו',
  first_gemini_audio:'שמע מהספק', first_audio_sent_to_phone:'שמע ראשון נשלח לקו', tutor_interrupted:'המורה נקטע',
  tutor_turn_complete:'המורה סיים תור', ai_connection_closed:'החיבור למורה נסגר',
  audio_queue_at_end:'מצב תור השמע בסיום', session_saved:'השיחה נשמרה',
  pilot_interruption_candidate:'חשד לקטיעה', pilot_interruption_resumed:'המשך אחרי חשד לקטיעה',
  pilot_turn_to_audio:'מסוף תור שזוהה עד שמע לקו',
  cascade_usage:'נתוני עלות סופיים', pilot_usage:'שימוש במודל התקבל', pilot_tool:'כלי מורה',
  lesson_coach_turn:'מאמן השיעור', lesson_coach_semantic:'המנהל הסמנטי', lesson_coach_score_check:'בדיקת ציון ע״י המאמן'
};
const coachOutcomes = {
  unknown:'לא זוהה תרגיל ברור', service_request:'בקשת שירות', help:'ביקש הסבר', stuck:'התלונן על תקיעות', too_easy:'ביקש אתגר',
  pace_request:'ביקש לשנות קצב', name_correction:'תיקן את שמו', feedback_request:'ביקש משוב', ack_only:'הסכים בלי לנסות',
  partial_repeat:'חזר חלקית', mismatched_repeat:'חזר על מילה אחרת', unmatched_repeat:'לא חזר על המבוקש', repeated:'חזר נכון אחרי המורה',
  assisted_word:'אמר את המילה בעזרת רמז', independent_word:'אמר את המילה לבד',
  correct:'תשובה נכונה', partial:'תשובה חלקית', mismatch:'תשובה לא מתאימה', unclear:'לא ברור', not_exercise:'לא תשובה לתרגיל', unavailable:'לא ענה בזמן'
};
const coachActions = {
  none:'לא התערב', explain:'הורה להסביר', change_exercise:'הורה להחליף תרגיל', raise_challenge:'הורה להעלות רמה', slow_down:'הורה להאט',
  apologize:'הורה להתנצל על השם', give_feedback:'הורה לתת משוב', elicit_attempt:'הורה לעודד ניסיון', scaffold:'הורה לתת רמז',
  independent_use:'הורה לבקש שימוש עצמאי', next_target:'הורה להתקדם למילה הבאה'
};
function coachText(name, d) {
  if (name === 'lesson_coach_turn') return ' · תור ' + d.turn + ' · ' + (d.mode === 'shadow' ? 'צל' : 'פעיל') + ' · ' +
    (coachOutcomes[d.outcome] || d.outcome) + ' · ' + (coachActions[d.action] || d.action) +
    (d.target_id ? ' · מילה: ' + d.target_id.split('.').slice(1).join('.').replace(/-/g, ' ') : '') +
    (d.unsuccessful_attempts ? ' · ניסיונות שלא הצליחו: ' + d.unsuccessful_attempts : '') +
    (d.applied ? ' · ההנחיה נשלחה למורה' : d.action !== 'none' ? ' · לא נשלח (מצב צל)' : '') +
    (d.directive ? (d.applied ? ' · הנחיה שנשלחה: ' : ' · הנחיה שהייתה נשלחת: ') + d.directive : '');
  if (name === 'lesson_coach_semantic') return ' · תור ' + d.turn + ' · ' + (d.mode === 'shadow' ? 'צל' : 'פעיל') + ' · ' + (coachOutcomes[d.outcome] || d.outcome) +
    ' · ביטחון ' + (d.confidence === 'high' ? 'גבוה' : d.confidence === 'medium' ? 'בינוני' : 'נמוך') + (d.applied ? ' · ההנחיה נשלחה למורה' : ' · לא שינה את התשובה') + (d.directive ? ' · הנחיה: ' + d.directive : '');
  if (name === 'lesson_coach_score_check') return ' · ' + (d.repetition_only_100 ? d.repetition_only_100 + ' מילים שקיבלו 100 על חזרה בלבד ולכן לא נספרו' : 'הציון נבדק');
  return '';
}
function showComparison() {
  const baseline = comparisonSummary;
  if (!baseline) { write('comparison', comparisonMeasurements ? measurementText(comparisonMeasurements, null) : ''); return; }
  const delta = lastSummary ? lastSummary.estimated_cost_usd - baseline.estimated_cost_usd : null;
  write('comparison', 'שיחת ההשוואה · ' + (baseline.model || 'מודל לא נרשם') +
    ' · ' + baseline.duration_seconds + ' שניות · ' + baseline.input_text_tokens + ' / ' + baseline.output_text_tokens +
    ' טוקנים · ' + money(baseline.estimated_cost_usd) +
    (baseline.duration_seconds ? ' · ' + money(baseline.estimated_cost_usd * 3600 / baseline.duration_seconds) + ' לשעה' : '') +
    (delta === null ? '' : ' · הפרש בעלות הכוללת של השיחה הנבחרת ' + (delta < 0 ? '−' : '+') + money(Math.abs(delta))) + String.fromCharCode(10) + measurementText(comparisonMeasurements, baseline) + String.fromCharCode(10) + configurationText(comparisonConfiguration));
}
async function compare() {
  comparisonSummary = null; comparisonMeasurements = null; comparisonConfiguration = null;
  const id = $('compare').value;
  showComparison();
  if (!id) return;
  try {
    const result = await api('calls?id=' + encodeURIComponent(id) + '&after=9007199254740991&afterTurn=9007199254740991');
    if ($('compare').value !== id) return;
    comparisonSummary = result.summary; comparisonMeasurements = result.measurements; comparisonConfiguration = result.configuration;
    showComparison();
    if (!comparisonSummary) write('comparison', 'לא נשמר סיכום לשיחה זו.');
  } catch (error) { write('comparison', error.message); }
}
async function refresh() {
  if (!authorized || polling || document.hidden) return;
  polling = true;
  try {
    const {calls} = await api('calls');
    const pinned = $('calls').value;
    if (document.activeElement !== $('calls')) {
      options('calls', [{id:'',name:'עקוב אחרי השיחה האחרונה'}, ...calls.map(call => ({
        id:call.call_id, name:(call.call_id.startsWith('lab-web-') ? 'דפדפן · ' : '888 · ') + date(call.started_at) + (call.ended ? ' · הסתיימה' : ' · טרם תועד סיום')
      }))], pinned);
    }
    if (document.activeElement !== $('compare')) {
      options('compare', [{id:'',name:'בחר שיחה שהסתיימה'}, ...calls.filter(call => call.duration_seconds !== null).map(call => ({
        id:call.call_id, name:(call.call_id.startsWith('lab-web-') ? 'דפדפן · ' : '888 · ') + date(call.started_at) + (call.model ? ' · ' + call.model : '')
      }))], $('compare').value);
    }
    const call = calls.find(item => item.call_id === pinned) ?? calls[0];
    if (!call) { write('live-status', 'ממתין לחיוג ל־888.'); return; }
    if (selectedCall !== call.call_id) {
      selectedCall = call.call_id;
      lastEvent = lastTurn = 0;
      captureEnabled = undefined;
      lastSummary = null;
      showComparison();
      for (const id of ['transcript','events','summary','cost-detail','turn-metrics','call-tuning']) write(id, '');
      for (const id of ['active-config','cost','tokens','latency']) write(id, '—');
    }
    const result = await api('calls?id=' + encodeURIComponent(selectedCall) + '&after=' + lastEvent + '&afterTurn=' + lastTurn);
    currentMeasurements = result.measurements;
    write('turn-metrics', measurementText(currentMeasurements, result.summary));
    write('call-tuning', configurationText(result.configuration));
    write('live-status', (call.ended ? 'שיחה שהסתיימה' : 'טרם תועד סיום') + ' · ' + date(call.started_at));
    for (const event of result.events) {
      lastEvent = event.id;
      let details = {};
      try { details = JSON.parse(event.details_json); } catch {}
      if (event.event_name === 'session_started') {
        captureEnabled = details.transcript_enabled;
        if (details.model) write('active-config', details.model + ' / ' + [details.speech, details.voice].filter(Boolean).join(' · '));
      }
      if (event.event_name === 'first_audio_sent_to_phone') write('latency', Math.round(event.since_call_start_ms) + ' ms');
      if (event.event_name === 'pilot_usage') write('tokens', details.input + ' / ' + details.output);
      if (event.event_name === 'pilot_usage' || event.event_name === 'cascade_usage') {
        write('cost', money(details.total));
        write('cost-detail', (typeof details.llm_estimated_usd==='number'?'מודל משוער ' + money(details.llm_estimated_usd):'מודל מדווח ' + money(details.llm_reported_usd)) +
          ' · תמלול משוער ' + money(details.stt_estimated_usd) + ' · הקראה משוערת ' + money(details.tts_estimated_usd));
      }
      append('events', Math.round(event.since_call_start_ms) + ' ms · ' +
        (eventLabels[event.event_name] || event.event_name) +
        (details.name ? ' · ' + details.name + (details.saved ? ' · נשמר' : ' · לא נשמר') : '') +
        (typeof details.elapsed_ms === 'number' ? ' · ' + Math.round(details.elapsed_ms) + ' ms' : '') +
        (typeof details.candidate_ms === 'number' ? ' · אישור אחרי ' + details.candidate_ms + ' ms' : '') +
        (details.clear_sent ? ' · נשלחה פקודת ניקוי לטכנוליין' : '') + coachText(event.event_name, details));
    }
    for (const turn of result.turns) {
      if (lastTurn === 0) write('transcript', '');
      lastTurn = turn.id;
      append('transcript', turn.text, turn.direction);
    }
    if (!lastTurn) write('transcript', captureEnabled ? 'ממתין לתמלול.' : 'אין תמלול שמור לשיחה הזאת.');
    if (result.summary) {
      const s = lastSummary = result.summary;
      showComparison();
      if ($('active-config').textContent === '—' && s.model) write('active-config', s.model);
      write('tokens', s.input_text_tokens + ' / ' + s.output_text_tokens);
      write('cost', money(s.estimated_cost_usd) + (s.duration_seconds ? ' · ' + money(s.estimated_cost_usd * 3600 / s.duration_seconds) + ' לשעה' : ''));
      write('summary', [s.duration_seconds + ' שניות', s.learner_turns + ' תורי לומד', s.tutor_turns + ' תורי מורה',
        s.summary_he, s.success_he, s.next_step_he].filter(Boolean).join(' · '));
    }
  } catch (error) { write('live-status', error.message); }
  finally { polling = false; }
}
$('export').onclick = async () => {
  if (draftChanged()) {
    write('export-status', 'שמור את השינויים לפני הייצוא.');
    return;
  }
  $('export').disabled = true;
  try {
    $('handoff-data').value = JSON.stringify(await api('settings?export=1'), null, 2);
    $('handoff').hidden = false;
    write('export-status', 'התמהיל מוכן להעתקה או להורדה.');
  } catch (error) { write('export-status', error.message); }
  finally { $('export').disabled = false; }
};
$('copy-handoff').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('handoff-data').value);
    write('export-status', 'התמהיל הועתק.');
  } catch {
    $('handoff-data').select();
    write('export-status', 'התמהיל סומן. אפשר להעתיק או להוריד כקובץ.');
  }
};
$('download-handoff').onclick = () => {
  const url = URL.createObjectURL(new Blob([$('handoff-data').value], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'speakcall-888-to-1.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('voice').addEventListener('change', showChirpNote);
$('speech').onchange = () => {
  phoneVoices($('speech').value === (version.active.speech || 'inworld') ? version.active.voice : undefined);
  showSchoolDraft();
  updatePreview();
};
${browserTrialScript}
$('trial-toggle').onclick = toggleTrial;
async function school(mode) {
  if (mode === 'cascade' && draftChanged()) { write('school-status','שמרו את הטיוטה ל־888 לפני החלה על שלוחה 1.'); return; }
  const action = mode === 'cascade' ? 'להחיל את התמהיל השמור ל־888' : 'לשחזר את התמהיל הקודם';
  const newline = String.fromCharCode(10);
  const details = mode === 'rollback' ? '' : newline + 'עכשיו: ' + currentSchoolMix() +
    newline + 'אחרי החלה: ' + afterSchoolApply();
  if (!confirm('האם ' + action + ' בכניסה הראשית של שלוחה 1? השינוי יחול מהחיוג הבא.' + details)) return;
  $('school-promote').disabled = $('school-rollback').disabled = true;
  try {
    const result = await api('settings', 'PUT', {production:mode, expectedMix:mode === 'cascade' ? version.active : undefined});
    Object.assign(version, result);
    showSchool();
    write('school-status', $('school-status').textContent + ' · מהחיוג הבא');
  } catch (error) {
    showSchool();
    write('school-status', error.message);
  }
}
for (const key of tuningKeys) $(key).oninput = () => showTuningValue(key);
$('interruption').onchange = enableTuning;
$('reset-tuning').onclick = () => { setTuning(tuningDefaults); showSchoolDraft(); write('settings-status','הערכים המומלצים הוצגו. לחץ שמור לחיוג הבא כדי להחיל.'); };
$('school-promote').onclick = () => school('cascade');
$('school-rollback').onclick = () => school('rollback');
for(const tier of ['interest','paid']){
  $('tier-save-'+tier).onclick=()=>tierAction('tier-save',tier);
  $('tier-test-'+tier).onclick=()=>testTier(tier);
}
$('tier-enable').onclick=()=>tierAction('tier-enable');
$('tier-disable').onclick=()=>tierAction('tier-disable');
for (const id of ['model','speech','voice','speed','temperature','languages','interruption','endpoint','phone-inworld-model','phone-inworld-language', ...tuningKeys]) {
  $(id).addEventListener('input', showSchoolDraft);
}
function applyPreset(model,speech,voice,ttsModel='inworld-tts-2-flash',language='auto'){
  if(!catalog.models.some(m=>m.id===model)){write('settings-status','המודל אינו זמין כרגע בקטלוג.');return;}
  $('model').value=model;$('speech').value=speech;phoneVoices(voice);
  $('phone-inworld-model').value=ttsModel;$('phone-inworld-language').value=language;$('preview-tts-model').value=ttsModel;$('preview-language').value=language;
  updatePreview();showSchoolDraft();write('settings-status','התמהיל מוכן. לחץ שמור כדי לבדוק בחיוג הבא ל־888.');
}
$('preset-budget').onclick=()=>applyPreset(catalog?.directText?'google/gemini-2.5-flash-lite':'google/gemini-3.1-flash-lite','google','wave-mix-B-D');
$('preset-balanced').onclick=()=>applyPreset(catalog?.directText?'google/gemini-2.5-flash-lite':'google/gemini-3.1-flash-lite','soniox','Adrian');
$('preset-premium').onclick=()=>applyPreset(catalog?.directText?'google/gemini-2.5-flash-lite':'google/gemini-3-flash-preview','inworld','Amos','inworld-tts-2','mixed');
$('preset-chirp').onclick=()=>applyPreset(catalog?.directText?'google/gemini-2.5-flash-lite':'google/gemini-3-flash-preview','google','chirp-mix-charon');
$('save').onclick = () => save(false);
$('rollback').onclick = () => save(true);
$('calls').onchange = refresh;
$('compare').onchange = compare;
$('mode').onchange = () => { if (catalog) updatePreview(); };
$('preview').onclick = preview;
let currentChannel='yiddish',activeChannel='yiddish',activeTab='connection',registry=[{id:'yiddish',name:'יידיש'}],channelSettings=null;
const channelApi=(action)=>'channels/'+currentChannel+'/'+action;
const independent=()=>!['1','888'].includes(activeChannel);
function renderCards(){const channels=[{id:'1',name:'שלוחה 1',desc:'המורה הפעיל · אנגלית'},{id:'888',name:'שלוחה 888',desc:'מעבדת ניסוי · אנגלית'},...registry.map(c=>({...c,desc:'ערוץ עצמאי'}))];$('channel-cards').replaceChildren(...channels.map(c=>{const b=document.createElement('button');b.className='channel-card';b.type='button';b.setAttribute('aria-pressed',String(c.id===activeChannel));const title=document.createElement('strong');title.textContent=c.name;const desc=document.createElement('small');desc.textContent=c.desc;b.append(title,desc);b.onclick=()=>selectChannel(c.id);return b;}));}
async function loadChannels(){try{const data=await api('channels');registry=data.channels;renderCards();}catch(error){write('channel-status',error.message);}}
function openTab(tab){activeTab=tab;const panels=['channel-live-panel','channel-connect-panel','channel-teacher-panel','channel-preview-panel','channel-calls-panel','english-settings-panel','school-panel','english-preview-panel','english-calls-panel'];for(const id of panels)$(id).hidden=true;const map=independent()?{live:'channel-live-panel',connection:'channel-connect-panel',settings:'channel-teacher-panel',preview:'channel-preview-panel',calls:'channel-calls-panel'}:activeChannel==='1'?{settings:'school-panel'}:{settings:'english-settings-panel',preview:'english-preview-panel',calls:'english-calls-panel'};if(map[tab])$(map[tab]).hidden=false;for(const b of $('channel-tabs').querySelectorAll('button'))b.setAttribute('aria-selected',String(b.dataset.tab===tab));if(tab==='live'&&independent())loadLiveChannel();if(tab==='calls'){if(independent())loadChannelCalls();else refresh();}}
function selectChannel(id){clearLiveAudio();liveSignature='';activeChannel=id;if(independent())currentChannel=id;renderCards();$('yiddish-panel').hidden=!independent();$('english-layout').hidden=independent();const name=independent()?registry.find(c=>c.id===id)?.name||id:'שלוחה '+id;write('active-channel-title',name);write('active-channel-description',independent()?'ערוץ Cascade · ספקים עצמאיים':id==='888'?'סביבת ניסוי · לא משנה את המורה הפעיל':'המורה הפעיל באנגלית · שינוי תמהיל מפורש בלבד');const tabs=independent()?[['live','לייב · אבחון'],['connection','חיבור'],['settings','הגדרות מורה'],['preview','בדיקת דפדפן'],['calls','שיחות']]:id==='888'?[['settings','הגדרות מורה'],['preview','בדיקת דפדפן'],['calls','שיחות']]:[['settings','הגדרות מורה']];$('channel-tabs').replaceChildren(...tabs.map(([key,label])=>{const b=document.createElement('button');b.textContent=label;b.dataset.tab=key;b.onclick=()=>openTab(key);return b;}));openTab(tabs[0][0]);if(independent()){resetAudio('channel-audio','channel-download');write('yiddish-status','');loadYiddish();}}
function updateChannelVoices(test=false,selected){const mode=$(test?'channel-test-speech':'channel-speech').value;options(test?'channel-test-voice':'yiddish-voice',catalog.voices[mode].filter(v=>mode!=='google'||!isChirpVoice(v.id)),selected);if(!test)$('channel-inworld-options').hidden=mode!=='inworld';}
$('channel-speech').onchange=()=>updateChannelVoices();$('channel-test-speech').onchange=()=>updateChannelVoices(true);
function showChannelSettings(settings){channelSettings=settings;$('channel-speech').value=$('channel-test-speech').value=settings.speech||'yiddish';updateChannelVoices(false,settings.voice);updateChannelVoices(true,settings.voice);$('channel-inworld-language').value=settings.speechLanguage||'auto';$('channel-inworld-model').value=settings.inworldModel||'inworld-tts-2-flash';$('yiddish-model').value=settings.model;$('channel-stt').value=settings.stt||'yiddish-tools';$('channel-interruption').value=settings.interruption||'adaptive';$('channel-endpoint').value=String(settings.endpointMs||700);$('channel-capture').checked=settings.capture!==false;$('live-capture').checked=settings.capture!==false;$('live-compare').checked=settings.compareStt===true;$('live-audio-opt').checked=settings.diagnosticAudio===true;$('live-options-save').disabled=false;for(const key of tuningKeys){$('channel-'+key).value=settings.tuning?.[key]??tuningDefaults[key];showChannelTuning(key);}$('channel-rollback').disabled=!settings.previousAvailable;$('yiddish-prompt').value=settings.prompt;$('yiddish-greeting').value=settings.greeting;$('yiddish-wss').value=settings.wss;for(const id of ['yiddish-channel-token','yiddish-speech-key','yiddish-model-key','channel-inworld-key','channel-google-key'])$(id).value='';$('yiddish-channel-token').placeholder=settings.tokenConfigured?'✓ טוקן שמור · ריק לשמירתו':'הזן מזהה ערוץ';$('yiddish-speech-key').placeholder=settings.speechKeySaved?'✓ מפתח שמור · ריק לשמירתו':'הדבק כאן מפתח Yiddish Tools';$('yiddish-model-key').placeholder=settings.modelKeySaved?'✓ מפתח שמור · ריק לשמירתו':'אופציונלי · מפתח השרת';$('channel-inworld-key').placeholder=settings.inworldKeySaved?'✓ מפתח שמור':'אופציונלי · מפתח השרת';$('channel-google-key').placeholder=settings.googleKeySaved?'✓ מפתח שמור':'הזן מפתח אם נדרש';$('yiddish-save').disabled=$('channel-connect-save').disabled=false;write('channel-connect-status',(settings.speechKeySaved?'מפתח Yiddish Tools שנשמר בערוץ':'מפתח ערוץ טרם נשמר · הזן את המפתח כאן')+(settings.tokenConfigured?' · טוקן מוגדר':' · טוקן חסר')+(settings.lastError?' · תקלה אחרונה: '+settings.lastError:''));}
async function loadYiddish(){const id=currentChannel;$('channel-teacher-panel').querySelector('.fallback-editor')?.remove();$('yiddish-save').disabled=$('channel-connect-save').disabled=true;try{const settings=await api(channelApi('settings'));if(activeChannel===id){showChannelSettings(settings);showChannelFallbacks(settings);}}catch(error){write('channel-connect-status',error.message);}}
function showChannelFallbacks(settings) {
  const path = channelApi('settings');
  fallbackEditor($('channel-teacher-panel'), settings.fallbackVoices, async fallbackVoices => {
    const updated = await api(path,'PUT',{fallbackVoices});
    if (activeChannel === currentChannel && path === channelApi('settings')) {
      channelSettings = updated;
      $('channel-rollback').disabled = !updated.previousAvailable;
    }
  });
}
$('toggle-create').onclick=()=>{$('create-panel').hidden=!$('create-panel').hidden;const from=$('new-channel-from');from.replaceChildren(new Option('ערוץ ריק (ברירת מחדל)',''),...registry.map(c=>new Option(c.name+' ('+c.id+')',c.id,false,c.id===currentChannel)));};
const copyField=id=>()=>{navigator.clipboard.writeText($(id).value).catch(()=>{$(id).select();});};
$('copy-created-page').onclick=copyField('created-page');$('copy-created-wss').onclick=copyField('created-wss');
$('create-channel').onclick=async()=>{try{const id=$('new-channel-id').value.trim();const from=$('new-channel-from').value;const result=await api('channels','POST',{id,name:$('new-channel-name').value.trim(),...(from?{from}:{})});registry=result.channels;renderCards();$('create-panel').hidden=true;selectChannel(id);$('created-page').value=result.created.link;$('created-wss').value=result.created.wss;$('created-links').hidden=false;write('channel-status',result.created.cloned?'הערוץ נוצר כהעתק של '+result.created.from+'. נשאר רק להזין טוקן טלפון בלשונית "חיבור".':from?'הערוץ נוצר, אבל העתקת ההגדרות נכשלה. אפשר להגדיר אותו ידנית.':'הערוץ נוצר');}catch(error){write('channel-status',error.message);}};
$('copy-yiddish-wss').onclick=()=>{navigator.clipboard.writeText($('yiddish-wss').value).catch(()=>{$('yiddish-wss').select();});};
$('go-channel-preview').onclick=()=>openTab('preview');
$('channel-connect-save').onclick=async()=>{const id=currentChannel;$('channel-connect-save').disabled=true;try{const body={};for(const [field,input] of [['token','yiddish-channel-token'],['speechKey','yiddish-speech-key'],['modelKey','yiddish-model-key'],['inworldKey','channel-inworld-key'],['googleKey','channel-google-key']]){const value=$(input).value.trim();if(value)body[field]=value;}const result=await api(channelApi('settings'),'PUT',body);if(activeChannel===id){showChannelSettings(result);write('channel-connect-status','החיבורים נשמרו. כעת אפשר לבדוק הקראה בלשונית בדיקת דפדפן.');}}catch(error){write('channel-connect-status',error.message);}finally{$('channel-connect-save').disabled=false;}};
$('yiddish-save').onclick=async()=>{const id=currentChannel;$('yiddish-save').disabled=true;try{const result=await api(channelApi('settings'),'PUT',{voice:$('yiddish-voice').value,speech:$('channel-speech').value,speechLanguage:$('channel-inworld-language').value,inworldModel:$('channel-inworld-model').value,model:$('yiddish-model').value,stt:$('channel-stt').value,interruption:$('channel-interruption').value,endpointMs:Number($('channel-endpoint').value),capture:$('channel-capture').checked,tuning:Object.fromEntries(tuningKeys.map(key=>[key,Number($('channel-'+key).value)])),prompt:$('yiddish-prompt').value,greeting:$('yiddish-greeting').value});if(activeChannel===id){showChannelSettings(result);write('teacher-status','נשמר לחיוג הבא בערוץ זה.');}}catch(error){write('teacher-status',error.message);}finally{$('yiddish-save').disabled=false;}};
$('choose-phone-voice').onclick=async()=>{try{const result=await api(channelApi('settings'),'PUT',{voice:$('channel-test-voice').value,speech:$('channel-test-speech').value});showChannelSettings(result);write('yiddish-status','הקול נשמר לחיוג הבא בערוץ זה.');}catch(error){write('yiddish-status',error.message);}};
$('yiddish-listen').onclick=async()=>{const id=currentChannel;$('yiddish-listen').disabled=true;write('yiddish-status','ממתין לספק…');resetAudio('channel-audio','channel-download');try{const result=await api(channelApi('preview'),'POST',{text:$('channel-sample').value,voice:$('channel-test-voice').value,speech:$('channel-test-speech').value});if(activeChannel===id)await presentAudio(result,'channel-audio','channel-download','yiddish-status');}catch(error){write('yiddish-status',error.message);}finally{$('yiddish-listen').disabled=false;}};
let channelCalls=[],channelLiveCall=null;
const avgChannel=(call,field)=>{const values=(call?.timings||[]).map(t=>t[field]).filter(v=>typeof v==='number');return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;};
const secs=ms=>typeof ms==='number'?(ms/1000).toFixed(2)+' שנ׳':'—';
function channelKey(c){return c.id||c.startedAt;}
function renderChannelCall(){const key=$('channel-call-select').value;const c=key?[channelLiveCall,...channelCalls].find(x=>x&&channelKey(x)===key):channelLiveCall||channelCalls[0];write('channel-call-config',c?[c.model,c.voice,c.stt||'yiddish-tools'].join(' / '):'—');write('channel-call-tokens',c?.metrics?c.metrics.inputTokens+' / '+c.metrics.outputTokens:'—');write('channel-call-latency',secs(c?.firstAudioMs));const m=c?.metrics;write('channel-call-cost',m?'$'+((m.modelUsd||0)+m.estimatedSpeechUsd+m.estimatedSttUsd).toFixed(5):'—');write('channel-cost-detail',m?'הערכה לפי קרדיטים להקראה ותמלול'+(m.modelUsd===null?' · עלות המודל לא התקבלה מהספק':' · עלות המודל מדווחת מהספק'):'');const events=c?.events||[];const count=name=>events.filter(e=>e.name===name).length;const metricRows=[['קטיעות',count('tutor_interrupted')],['השהיות',count('pilot_interruption_candidate')],['חזרה לדיבור',count('pilot_interruption_resumed')],['תגובה ממוצעת לתלמיד',secs(avgChannel(c,'totalMs'))],['תמלול',secs(avgChannel(c,'sttMs'))],['מודל',secs(avgChannel(c,'modelMs'))],['הקראה עד שמע ראשון',secs(avgChannel(c,'ttsFirstMs'))]];$('channel-turn-metrics').replaceChildren(...metricRows.map(([label,value])=>{const div=document.createElement('div');div.textContent=label;const b=document.createElement('b');b.textContent=c?.events?String(value):'—';div.append(b);return div;}));write('channel-call-tuning',c?.tuning?'בשיחה זו: סף '+c.tuning.energyThreshold+' · צליל '+c.tuning.minSoundMs+' ms · חזרה '+c.tuning.resumeSilenceMs+' ms · סוף תור '+c.endpointMs+' ms':'אין תיעוד מחוונים בשיחה זו');const textRows=c?.transcript||[];$('channel-transcript').replaceChildren(...(textRows.length?textRows.map(t=>{const p=document.createElement('p');p.dir='auto';p.textContent=(t.direction==='input'?'לומד · ':'מורה · ')+t.text;return p;}):[document.createTextNode(c?.capture===false?'שמירת התמלול כובתה בשיחה זו.':'אין תמלול זמין לשיחה זו.')]));$('channel-events').replaceChildren(...(events.length?events.map(e=>{const p=document.createElement('p');p.textContent=secs(e.atMs)+' · '+e.name+(e.detail?' · '+e.detail:'');return p;}):[document.createTextNode('אין אירועים מפורטים לשיחה זו.')]));const compared=channelCalls.find(x=>channelKey(x)===$('channel-call-compare').value);write('channel-comparison',compared&&c?'תגובה: '+secs(avgChannel(c,'totalMs'))+' לעומת '+secs(avgChannel(compared,'totalMs'))+' · תמלול: '+secs(avgChannel(c,'sttMs'))+' לעומת '+secs(avgChannel(compared,'sttMs')):'');}
async function loadChannelCalls(){const id=currentChannel;try{const result=await api(channelApi('calls'));if(activeChannel!==id)return;channelCalls=result.calls;channelLiveCall=result.liveCall||null;const selected=$('channel-call-select').value,compared=$('channel-call-compare').value;const list=[...(channelLiveCall?[channelLiveCall]:[]),...channelCalls];const entry=c=>({id:channelKey(c),name:date(c.startedAt)+' · '+c.durationSeconds+' שנ׳'+(c===channelLiveCall?' · פעילה':'')});options('channel-call-select',[{id:'',name:'עקוב אחרי השיחה האחרונה'},...list.map(entry)],selected);options('channel-call-compare',[{id:'',name:'בחר שיחה שהסתיימה'},...channelCalls.map(entry)],compared);const labels={caller_disconnected:'המתקשר סיים',tts_failed_401:'מפתח ספק נדחה (401)',time_limit:'מגבלת זמן',stt_timeout:'המתנה לתמלול',audio_format:'פורמט שמע לא תקין'};const rows=list.map(c=>{const tr=document.createElement('tr');for(const value of [date(c.startedAt),c.durationSeconds+' שנ׳',secs(c.firstAudioMs),secs(avgChannel(c,'totalMs')),[secs(avgChannel(c,'sttMs')),secs(avgChannel(c,'modelMs')),secs(avgChannel(c,'ttsFirstMs'))].join(' / '),c.voice,c.turns,c===channelLiveCall?'פעילה':labels[c.outcome]||c.outcome]){const td=document.createElement('td');td.textContent=value;tr.append(td);}return tr;});$('channel-calls-rows').replaceChildren(...rows);write('channel-calls-status',result.active?'שיחה פעילה כעת':rows.length?rows.length+' שיחות שמורות':'טרם נשמרו שיחות בערוץ זה.');renderChannelCall();}catch(error){write('channel-calls-status',error.message);}}
$('channel-call-select').onchange=renderChannelCall;$('channel-call-compare').onchange=renderChannelCall;
$('reload-channel-calls').onclick=loadChannelCalls;
let liveSignature='',liveInFlight=false,liveSelectedAudio=null,liveAudioURL=null;
const providerNames={'gemini':'Gemini 3 Flash Preview','gpt4o-transcribe':'GPT-4o Transcribe','whisper-turbo':'Whisper Turbo','yiddish-tools':'Yiddish Tools','yiddish':'Yiddish Tools','inworld':'Inworld','google':'Google'};
const phaseNames={connecting:'מתחבר',greeting:'מקריא פתיחה',listening:'מקשיב לתלמיד',transcribing:'מתמלל את התלמיד',thinking:'המורה מנסח תשובה',synthesizing:'מייצר שמע',speaking:'מקריא לתלמיד',complete:'הסתיים',interrupted:'נקטע',no_speech:'לא זוהה דיבור',ended:'שיחה הסתיימה',failed:'תקלה'};
const providerName=p=>providerNames[p]||p||'—';
function clearLiveAudio(){const audio=$('live-turn-audio');audio.pause();audio.removeAttribute('src');if(liveAudioURL)URL.revokeObjectURL(liveAudioURL);liveAudioURL=null;liveSelectedAudio=null;$('live-player').hidden=true;}
$('live-player-close').onclick=clearLiveAudio;
$('recommend-yiddish-config').onclick=()=>{openTab('settings');$('yiddish-prompt').value=recommendedYiddishPrompt;$('channel-endpoint').value='1000';$('channel-stt').value='gpt4o-transcribe';write('teacher-status','מוצע GPT-4o Transcribe, הנחיה דו־לשונית ברורה ו־1000ms לסיום תור. השינויים טרם נשמרו.');};
async function playDiagnosticAudio(call,turn){const channel=currentChannel;try{const data=await api(channelApi('turn-audio?call='+encodeURIComponent(call)+'&turn='+turn));if(channel!==activeChannel)return;clearLiveAudio();const bytes=Uint8Array.from(atob(data.audio),c=>c.charCodeAt(0));liveAudioURL=URL.createObjectURL(new Blob([bytes],{type:data.mime||'audio/wav'}));liveSelectedAudio=call+':'+turn;$('live-turn-audio').src=liveAudioURL;$('live-player').hidden=false;write('live-player-label','השמע המקורי · תור '+turn);await $('live-turn-audio').play().catch(()=>{});}catch(error){write('live-options-status',error.message);}}
function stageCard(title,subtitle,value,missing){const div=document.createElement('div');div.className='pipeline-stage';const strong=document.createElement('strong');strong.textContent=title;const sub=document.createElement('small');sub.textContent=subtitle;const p=document.createElement('p');p.dir='auto';p.textContent=value===undefined?missing:value||'לא זוהה דיבור';div.append(strong,sub,p);return div;}
function renderDiagnosticTurn(call,turn,audioTurns){const card=document.createElement('article');card.className='live-turn';const head=document.createElement('div');head.className='live-turn-head';const title=document.createElement('strong');title.textContent='תור '+turn.number+' · '+(phaseNames[turn.phase]||turn.phase);const time=document.createElement('span');time.className='live-timing';time.textContent='שמע '+secs(turn.audioMs)+' · דיבור '+secs(turn.voicedMs)+' · תגובה '+secs(turn.totalMs);head.append(title,time);card.append(head);const pipeline=document.createElement('div');pipeline.className='pipeline';const hidden=call.capture===false?'הצגת הטקסט כובתה':'ממתין…';pipeline.append(stageCard('1 · תמלול התלמיד',providerName(turn.sttProvider)+' · '+secs(turn.sttMs),turn.sttText,hidden),stageCard('2 · מה שהמורה כתב',turn.model+' · '+secs(turn.modelMs),turn.modelText,hidden),stageCard('3 · הטקסט שנשלח להקראה',providerName(turn.ttsProvider)+' / '+turn.voice+' · '+secs(turn.ttsFirstMs)+(typeof turn.framesSent==='number'?' · שמע '+secs(turn.framesSent*20):''),turn.ttsText,hidden));card.append(pipeline);if(turn.shadow){const box=document.createElement('div');box.className='pipeline-shadow';const strong=document.createElement('strong');strong.textContent='תמלול מקביל — '+providerName(turn.shadow.provider)+' · '+secs(turn.shadow.ms);const p=document.createElement('p');p.dir='auto';p.textContent=turn.shadow.status==='complete'?(turn.shadow.text??'הצגת הטקסט כובתה')||'לא זוהה דיבור':turn.shadow.status==='pending'?'ממתין לתמלול הנוסף…':turn.shadow.status==='cancelled'?'בוטל עם סיום השיחה':turn.shadow.error||'תקלה בתמלול הנוסף';box.append(strong,p);card.append(box);}if(turn.error){const p=document.createElement('p');p.className='stage-error';p.textContent='תקלה: '+turn.error;card.append(p);}const actions=document.createElement('div');actions.className='line';if(audioTurns.includes(turn.number)&&call.id){const b=document.createElement('button');b.className='secondary';b.textContent='האזן לשמע המקורי';b.onclick=()=>playDiagnosticAudio(call.id,turn.number);actions.append(b);}if(turn.sttText){const b=document.createElement('button');b.className='secondary';b.textContent='בדוק את התמלול מול מודלים אחרים';b.onclick=()=>{$('model-test-text').value=turn.sttText;openTab('preview');};actions.append(b);}if(turn.ttsText){const b=document.createElement('button');b.className='secondary';b.textContent='בדוק את ההקראה בדפדפן';b.onclick=()=>{$('channel-sample').value=turn.ttsText;openTab('preview');};actions.append(b);}card.append(actions);return card;}
async function loadLiveChannel(){if(liveInFlight||!independent()||activeTab!=='live')return;const channel=currentChannel;liveInFlight=true;try{const result=await api(channelApi('live'));if(channel!==activeChannel||activeTab!=='live')return;const c=result.call;const badge=$('live-badge');badge.classList.toggle('active',result.active===true);badge.textContent=result.active?'● שיחה פעילה':'ממתין לשיחה';write('live-config',c?'בשיחה המוצגת: '+providerName(c.stt)+' ← '+c.model+' ← '+providerName(c.speech||'yiddish')+' / '+c.voice+(c.compareStt?' · תמלול מקביל פעיל':''):'חייג לערוץ הנבחר כדי להתחיל.');let elapsed=c?.livePhase&&result.active?(result.serverNow-Date.parse(c.startedAt)-(c.phaseAtMs||0)):null;write('live-current-phase',c?(result.active?'עכשיו: '+(phaseNames[c.livePhase]||'שיחה פעילה')+(Number.isFinite(elapsed)?' · '+secs(Math.max(0,elapsed)):''):'השיחה האחרונה · '+date(c.startedAt)+' · '+c.durationSeconds+' שניות'):'אין עדיין שיחות בערוץ.');const signature=JSON.stringify({call:c,audio:result.audioTurns,active:result.active});if(signature===liveSignature)return;liveSignature=signature;const container=$('live-turns');const turns=c?.diagnostics||[];if(turns.length){container.replaceChildren(...[...turns].reverse().map(t=>renderDiagnosticTurn(c,t,result.audioTurns||[])));return;}if(c?.transcript?.length){const block=document.createElement('div');block.className='live-empty';block.textContent='שיחה מלפני האבחון המפורט. התמלול הקודם:';for(const line of c.transcript){const p=document.createElement('p');p.dir='auto';p.textContent=(line.direction==='input'?'תלמיד · ':'מורה · ')+line.text;block.append(p);}container.replaceChildren(block);}else{const block=document.createElement('div');block.className='live-empty';block.textContent=result.active?'ממתין לתור דיבור של התלמיד.':'חייג לערוץ. כל שלב יופיע כאן כשיתקבל.';container.replaceChildren(block);}}catch(error){write('live-current-phase','לא ניתן לעדכן כרגע: '+error.message);}finally{liveInFlight=false;}}
$('live-options-save').onclick=async()=>{const channel=currentChannel;try{const capture=$('live-capture').checked;const settings=await api(channelApi('settings'),'PUT',{capture,compareStt:$('live-compare').checked,diagnosticAudio:capture&&$('live-audio-opt').checked});if(channel===activeChannel){showChannelSettings(settings);write('live-options-status','נשמר לחיוג הבא.');}}catch(error){write('live-options-status',error.message);}};
$('model-test-run').onclick=async()=>{const channel=currentChannel;const button=$('model-test-run');const models=[...$('model-test-options').querySelectorAll('input:checked')].map(x=>x.value);if(!models.length||models.length>3){write('model-test-status','בחר בין מודל אחד לשלושה להשוואה');return;}button.disabled=true;write('model-test-status','משווה תשובות כתובות…');try{const body={text:$('model-test-text').value,models,...($('model-test-recommended').checked?{prompt:recommendedYiddishPrompt}:{})};const r=await api(channelApi('model-test'),'POST',body);if(channel!==activeChannel)return;$('model-test-results').replaceChildren(...r.results.map(item=>{const card=stageCard(item.model,secs(item.ms),item.text,item.error||'לא התקבלה תשובה');if(item.text){const b=document.createElement('button');b.className='secondary';b.textContent='האזן לתשובה בספק הקול';b.onclick=()=>{$('channel-sample').value=item.text;$('channel-sample').scrollIntoView({behavior:'smooth',block:'center'});};card.append(b);}return card;}));write('model-test-status','ההשוואה הסתיימה. לא שונו הגדרות הערוץ.');}catch(error){write('model-test-status',error.message);}finally{button.disabled=false;}};

function showChannelTuning(key){write('channel-'+key+'-value',$('channel-'+key).value+(key==='energyThreshold'?'':' ms'));}
for(const key of tuningKeys)$('channel-'+key).oninput=()=>showChannelTuning(key);
$('channel-reset-tuning').onclick=()=>{for(const key of tuningKeys){$('channel-'+key).value=tuningDefaults[key];showChannelTuning(key);}write('teacher-status','ערכי ברירת המחדל הוצגו. לחץ שמור להגדרות החיוג הבא.');};
$('channel-rollback').onclick=async()=>{const path=channelApi('settings');try{const settings=await api(path,'PUT',{rollback:true});if(activeChannel===currentChannel&&path===channelApi('settings')){showChannelSettings(settings);showChannelFallbacks(settings);write('teacher-status','הגרסה הקודמת שוחזרה לחיוג הבא.');}}catch(error){write('teacher-status',error.message);}};
$('use-recommended-prompt').onclick=()=>{$('yiddish-prompt').value=recommendedYiddishPrompt;write('teacher-status','ההנחיה המוצעת מוצגת. לחץ שמור רק אם תרצה להחיל אותה בחיוג הבא.');};
$('channel-export').onclick=()=>{if(!channelSettings)return;const fields=['voice','speech','fallbackVoices','speechLanguage','inworldModel','stt','model','prompt','greeting','capture','compareStt','diagnosticAudio','tuning','endpointMs','interruption'];const config=Object.fromEntries(fields.map(k=>[k,channelSettings[k]]));const url=URL.createObjectURL(new Blob([JSON.stringify({channel:currentChannel,...config},null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='speakcall-'+currentChannel+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);};
$('model-status-check').onclick=async()=>{try{const d=await api(channelApi('model-status'));write('model-status-result',d.status===200?'המפתח תקין · שימוש $'+Number(d.usage||0).toFixed(3)+(typeof d.limit_remaining==='number'?' · מגבלה שנותרה $'+d.limit_remaining.toFixed(3):' · לא הוצגה מגבלת מפתח'):'OpenRouter: '+(d.status||d.error||'מפתח לא מוגדר'));}catch(error){write('model-status-result',error.message);}};

$('stt-compare').onclick=async()=>{const button=$('stt-compare');const result=$('stt-compare-result');const file=$('stt-sample-file').files[0];if(!file){result.textContent='בחר הקלטה קצרה תחילה';return;}button.disabled=true;result.textContent='מתמלל במנועים שבחרת…';let context;try{if(file.size>8*1024*1024)throw new Error('קובץ גדול מדי');context=new AudioContext();const decoded=await context.decodeAudioData(await file.arrayBuffer());if(decoded.duration>12||decoded.duration<0.1)throw new Error('יש לבחור הקלטה של עד 12 שניות');const offline=new OfflineAudioContext(1,Math.ceil(decoded.duration*8000),8000);const src=offline.createBufferSource();src.buffer=decoded;src.connect(offline.destination);src.start();const floats=(await offline.startRendering()).getChannelData(0);const pcm=new Int16Array(floats.length);for(let i=0;i<floats.length;i++)pcm[i]=Math.round(Math.max(-1,Math.min(1,floats[i]))*32767);const bytes=new Uint8Array(pcm.buffer);let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));const id=currentChannel;const modes=[...$('stt-test-options').querySelectorAll('input:checked')].map(x=>x.value);if(!modes.length)throw new Error('בחר לפחות מנוע תמלול אחד');const data=await api(channelApi('stt-test'),'POST',{pcm:btoa(binary),modes});if(activeChannel!==id)return;result.replaceChildren(...data.results.map(r=>{const p=document.createElement('p');const title=document.createElement('strong');title.textContent=providerName(r.mode)+' · '+(r.ms/1000).toFixed(2)+' שניות';p.append(title,document.createElement('br'),document.createTextNode(r.error||r.text||'לא זוהה דיבור'));return p;}));}catch(error){result.textContent=error.message;}finally{if(context)await context.close().catch(()=>{});button.disabled=false;}};

(async () => {
  try {
    const settings = await api('settings');
    authorized = true;
    catalog = await api('catalog');
    if(catalog.directText) write('english-model-provider','Google Gemini ישיר · 2.5 Flash-Lite');
    applySettings(settings);
    await loadChannels();
    updatePreview();
    const requested = new URLSearchParams(location.search).get('channel');
    selectChannel(requested && (['1','888'].includes(requested) || registry.some(c => c.id === requested)) ? requested : 'yiddish');
    $('preview').disabled = false;
    write('settings-status', 'ההגדרה הפעילה נטענה.');
  } catch (error) { write('access', error.message); }
})();
setInterval(()=>{if(activeTab==='live'&&independent())loadLiveChannel();},1000);
setInterval(()=>{if(activeTab==='calls'){if(independent())loadChannelCalls();else if(activeChannel==='888')refresh();}},3000);
</script>
</html>`;

export function pilotSettingsPage(): Response {
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; connect-src 'self'; media-src data: blob:; frame-ancestors 'self'",
  } });
}
