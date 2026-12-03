# פריסה ב־Render

## Production Worker deployment

In the [english-engine Workers Builds settings](https://dash.cloudflare.com/da53b4cd888030bba791621ea1a39f8c/workers/services/view/english-engine/production/settings),
set the root directory to the repository root, the build command to `npm run build`,
the production branch to `cloudflare-engine`, and the production deploy command to
`npm run deploy`. Make sure the build environment exposes `CLOUDFLARE_API_TOKEN`
with access to read english-engine versions/deployments and deploy it. Direct Wrangler
deploy commands are rejected by the Wrangler build hook. For a local dry run, use
`npm run deploy -- --dry-run`; it uploads nothing and does not require a token.

The deploy script records the Git SHA on the uploaded Worker version and blocks
production deployment unless every live SHA is an ancestor of the checked-out
revision. For the first deployment from a verified untagged version only, set
`ENGLISH_ENGINE_BOOTSTRAP_VERSION` to that exact live version ID in the **build**
environment, then remove it after the tagged deploy. Do not use this for normal
deploys. If another deployment changes the live version first, the old ID does
not authorize the new version.

The independent voice lab Worker (`english-teacher-pilot-888`) has its own release.
From the merged `cloudflare-engine` tip only, use `npm run deploy -- --pilot`
(`--pilot-dry-run` for validation). The same live ancestry guard checks the pilot
Worker rather than the English production Worker. Never bootstrap an untagged pilot.

For first-time autonomous 888 QA credential provisioning (or rotation), use the
optional `ENGLISH_PILOT_QA_SECRETS_FILE` on the **same tagged pilot deployment**.
It accepts an absolute, private (mode 0600), regular JSON file outside the Git
checkout with exactly one key, `PBX_PILOT_QA_TOKEN`, whose value is a fresh random
64-hex secret. Use the protected secret store to materialize the file, never
commit it, print it, or pass the value as an argument.

```sh
ENGLISH_PILOT_QA_SECRETS_FILE=/tmp/private-pilot-qa-secrets.json npm run deploy -- --pilot
```

The guarded wrapper validates the schema and adds Wrangler's additive
`--secrets-file` option **after** all standard branch/ancestry checks, retaining
the Git tag/message on the new live version and preserving existing secrets.
The environment variable is rejected for production or dry-run modes. Remove
the private file securely after deployment and keep the matching credential in
the QA runner's secret store. Do not use standalone `wrangler secret put` for
this pilot provisioning, because it would create an untracked live version.

## מגבלות Gemini ב־SpeakCall (Cloudflare)

Worker secrets: `GEMINI_API_KEY` is the default Gemini key. Optionally set
`GEMINI_PAID_TEACHER_API_KEY` with `wrangler secret put GEMINI_PAID_TEACHER_API_KEY`
from `cloudflare/` (use `--env staging` for the isolated sandbox).
Phone/browser voice and web text turns use it only when their active minutes
allocation references a receipt with `amount_ils > 0`. Zero-cost grants, free/basic
quotas, unmetered previews/narration, and advertisement-entry calls use the default
key. If the paid secret is absent or empty, paid calls also use the default key.
Reconnects retain the selected key. Models and shared Gemini budget limits are unchanged.

ה־Worker `english-engine` נפרס מהענף `cloudflare-engine`; פריסת Wrangler רושמת את
המיגרציה `v2` של ה־Durable Object. אין צורך במיגרציית D1 לשינוי זה. את ההגדרות
אפשר להגדיר כמשתני Worker; לשינוי קבוע יש לעדכן גם את תצורות Wrangler:

| משתנה | ברירת מחדל | תפקיד |
| --- | --- | --- |
| `GEMINI_MAX_CONCURRENT` | 10 | שיחות טלפון ואתר ופעולות Gemini קצרות משתמשות באותה מכסה |
| `GEMINI_DAILY_BUDGET_USD` | 20 | תקרת הוצאה משוערת; מתאפסת בחצות UTC |
| `GEMINI_RESERVE_USD_PER_MINUTE` | 0.15 | סכום שמרני לדקה, לצורך אומדן ושריון כל עוד חסרים נתוני שימוש |
| `GEMINI_BUDGET_EMAIL_TO` | לא מוגדר | כתובת יעד מאומתת ב־Cloudflare, בסוד Worker |

החישוב משתמש בנתוני Gemini כשזמינים ובאומדן זמן שמרני כרצפה. דיווח שימוש מצטבר
שחוצה חצות מחולק בין הימים לפי משך הזמן בכל יום. כשאין די
תקציב לשריון נוסף, לא מתחילים שימוש חדש, ושימוש פעיל נעצר בבדיקת החידוש
הבאה. זו הגנה של ה־Worker ולא תקרת חיוב של Google: חיוב בפועל עשוי לחרוג, ומפתחות,
שירותים ושימושים מחוץ ל־Worker אינם נספרים. מומלץ להגדיר גם מכסות והתראת חיוב
נפרדות אצל Google.

התראה אחת ביום נשלחת ב־80% מהאומדן או בחסימת תקציב מוקדמת. כשל משלוח נבדק שוב
במשימה המתוזמנת. הנתיב `GET /v1/admin/gemini-budget` (Bearer של המנהל) מציג
שימוש, שריון, קיבולת ומצב ההתראה, בלי כתובת היעד או נתוני תלמידים.

## סינון תוכן ב־SpeakCall

סינון התוכן כבוי ב־Worker שלא הוגדר לכך, כולל בפריסות תצוגה מקדימה.
לפני הפעלה יש להחיל את מיגרציית D1 לסינון ולהגדיר את סודות ה־Worker
`CONTENT_SAFETY_LISTS` (JSON עם המערכים `tutor`, `learner`, `critical`),
`CONTENT_SAFETY_OWNER` (שם המשתמש ב־CRM), `CONTENT_SAFETY_ALERT_FROM` ו־`CONTENT_SAFETY_ALERT_TO`.
כל מערך חייב להכיל לפחות ערך אחד; כל מונח ב־`critical` חייב להופיע גם ב־`tutor` אחרי נרמול.
יש לוודא שחיבור Workers AI והסוד `TLIVR_SYSTEM_API_KEY` קיימים, ורק אז להגדיר
`CONTENT_SAFETY_MODE=on` כסוד ב־Worker המיועד. אין לשמור את הרשימות או את ערכי הסודות במאגר.

## ניסיון טלפוני לבדיקות QA

`QA_PHONE_TRIAL_CALLER` כבוי כשאינו מוגדר. אחרי פריסת ה־Worker אפשר להגדיר אותו
כסוד `wrangler secret put QA_PHONE_TRIAL_CALLER` עם מספר הבדיקה המקומי המדויק
בלבד. ההגדרה מאפשרת עד שתי שיחות של 200 שניות בנתיב הלימוד הטלפוני אחרי מיצוי
מכסת ההצעה, בלי לשנות קבלות או לעקוף חסימת תשלום. לביטול, מחקו את הסוד
`wrangler secret delete QA_PHONE_TRIAL_CALLER`. אין לשמור את ערך הסוד במאגר.

## פריסת Render (מערכת קודמת)

## לפני שמתחילים

צריך מפתח Gemini API פעיל מ־Google AI Studio. מומלץ להגדיר מגבלת שימוש
והתראת חיוב בחשבון Google.

## Blueprint

הקובץ render.yaml יוצר:

- שירות Web בתוכנית Starter, משום ששירות שנרדם אינו מתאים לשיחת טלפון נכנסת.
- דיסק קבוע של 1GB עבור מסד נתוני ההתקדמות.
- סוד אקראי עבור ממשק הדוחות.
- תמלילים כבויים.

ב־Render:

1. New → Blueprint.
2. בוחרים את המאגר ZACK770/English-Teacher.
3. מאשרים את השירות.
4. מזינים GEMINI_API_KEY. אין לשמור את המפתח ב־GitHub.
5. ממתינים שה־Deploy יהפוך ל־Live.
6. פותחים https://<domain>/readyz ומוודאים שמתקבל status ready.

## חיבור טכנוליין

נקודת הקצה היא:

~~~text
wss://<render-domain>/v1/technoline/stream
~~~

למורה הנפרד למבוגר יש ליצור ערוץ גולמי נוסף, לשמור את המזהה שלו במשתנה
`TECHNOLINE_ADULT_CHANNEL_ID`, ולהפנות אותו אל:

~~~text
wss://<render-domain>/v1/technoline/stream/adult
~~~

משאירים את שדה סוד האימות של טכנוליין ריק. אימות Bearer כבוי כברירת מחדל.
מזהה הערוץ משמש רק לבדיקת מסגרת הפתיחה ואינו סוד.

מזהה הערוץ נשאר 2614d922d06b4f.

מומלץ לבצע שיחת בדיקה קצרה ולבדוק את יומני Render. אין להפעיל לכידת אודיו
בסביבת הייצור.

## NetFree

לאחר הפריסה, מסלול השיחה הוא טכנוליין → Render → Google; הוא אינו עובר דרך
המחשב הביתי או דרך חיבור NetFree. NetFree עשוי להשפיע על פתיחת לוח הבקרה או
Google AI Studio, אך לא על השיחה עצמה.

## עלויות וזמינות

שירות קבוע בתוכנית Starter מתאים יותר משרת חינמי שנרדם. הדיסק נחוץ כדי
שהתקדמות הלימוד לא תימחק בפריסה מחדש. יש לבדוק את מחיר Render העדכני לפני
אישור ה־Blueprint.

## עדכון

כל push לענף main מפעיל פריסה אוטומטית. לאחר שינוי משמעותי מריצים:

~~~bash
ruff check .
pytest -q
~~~
