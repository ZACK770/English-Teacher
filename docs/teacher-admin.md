# Teacher administration

CRM: `/dashboard/crm?view=teachers` (הנחיות המורה) edits bot settings and restores versions. Customer cards offer **אפס ניסיון** for free usage only; this is not the destructive customer reset.

Run from the repository with Node 24+: `node scripts/teacher-admin.mjs bots`, `get <bot>`, `versions <bot>`, `set <bot> voice=Puck temperature=0.7`, `set <bot> --file settings.json`, `restore <bot> <version>`, or `reset-trial <customerId>`. Settings files contain a JSON object merged into current controls; never put credentials in them.

All writes default to **dry run**. Add `--apply` to execute. Set `ADMIN_BEARER_SECRET` for the Worker API (`SPEAKCALL_URL` defaults to `https://speakcall.app`; optionally use an `/english` base). Otherwise set `CLOUDFLARE_API_TOKEN` for direct production D1 access, using the same account/database as `set-production-bot-voices.mjs`. Never pass secrets as arguments. API credentials take precedence when both exist.

D1 mode loads the Worker's actual controls schema, ProgressStore, and trial reset implementation, via Node's built-in TypeScript transformer (no extra dependencies). Settings save/restore create a new version, not an overwrite of history. Each call loads controls from D1 at startup: saved changes apply to the next call, without deployment. Per-learner overrides still apply. D1 fallback defaults use the Worker's default transcript storage setting (`true`); existing saved controls take precedence.

Trial reset accepts customer **IDs only**, preserves receipt-linked usage (including any receipt-linked opening allocation), subscriptions, payments and identity, and audits actor `ops-cli` in D1 mode. It refuses pending payment settlement, active call leases, and unbilled usage (`billed_seconds IS NULL`), but does not impose a recent-activity wait. End calls and let usage settle before retrying; do not use it to bypass payment holds. Full customer reset retains its ten-minute activity wait and all other checks. D1 dry runs perform these safety checks and report the candidate rows/seconds; API dry runs only verify the customer exists, with safety checks on apply. Production operations were not run by the implementation tests.

## ממשק תפעול ללא פריסה

לפני ההפעלה יש להחיל את מיגרציית D1 ‏`0037_ops_settings_and_balances.sql` ולהגדיר את `OPS_API_TOKEN` רק ב־Worker Secrets של `english-engine`. אין לשמור את הערך בקוד, ב־`wrangler.toml` או בצ'אט. הממשק מקבל אותו בכותרת `Authorization: Bearer …` בלבד.

| פעולות | נתיב תחת `/v1/ops` |
| --- | --- |
| רשימת בוטים | `GET /bots` |
| קריאת ההגדרות והפרומפט הפעילים, או עדכון שלהם | `GET /bots/:id`, ‏`PATCH /bots/:id` לעדכון שדות בלבד, ‏`PUT /bots/:id` להחלפה מלאה |
| היסטוריה ושחזור לגרסה קודמת (נשמר כגרסה חדשה) | `GET /bots/:id/versions`, ‏`POST /bots/:id/restore/:version` |
| יתרות ידניות ורישום טעינה או יתרה | `GET /provider-balances`, ‏`POST /provider-balances` |
| רשימת הגדרות פעילות, עדכון וביטול דריסה | `GET /settings`, ‏`PUT /settings/:key`, ‏`DELETE /settings/:key` |

```bash
OPS_URL=https://speakcall.app/v1/ops
curl -H "Authorization: Bearer $OPS_API_TOKEN" "$OPS_URL/bots"
curl -X PATCH -H "Authorization: Bearer $OPS_API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"custom_instructions":"Speak in short sentences."}' "$OPS_URL/bots/student"
curl -X POST -H "Authorization: Bearer $OPS_API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"provider":"inworld","amount_usd":30,"kind":"topup","note":"טעינה ידנית"}' "$OPS_URL/provider-balances"
curl -X PUT -H "Authorization: Bearer $OPS_API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"value":"off"}' "$OPS_URL/settings/SALES_OFFER_MODE"
curl -X DELETE -H "Authorization: Bearer $OPS_API_TOKEN" "$OPS_URL/settings/SALES_OFFER_MODE"
```

הפרומפט וההגדרות נשמרים באותו מנגנון גרסאות של ה־CRM וחלים בשיחות חדשות. `topup` מתעד טעינה בלבד ואינו מבצע חיוב אצל הספק; `set` מציין יתרה שנמדדה אצל הספק ומחליף את בסיס החישוב. בלי יתרת בסיס מוצג רק סכום הטעינות. הרישום מוצג ב־CRM כשאין יתרה מהספק, מסומן כידני ואינו מנכה שימוש או מפעיל התראות. אין לשלוח מחדש טעינה שהתקבלה בהצלחה.

ההגדרות התפעוליות כוללות:

- הצעות בטלפון: `SALES_OFFER_MODE` ‏(`off`, ‏`allowlist`, ‏`on`), ‏`SALES_OFFER_EXTENSION_ID` (מזהה מספרי כמחרוזת), ‏`SALES_OFFER_ALLOWLIST` ו־`SALES_OFFER_EXCLUDE_PHONES` (מערכי מספרים), ‏`SALES_OFFER_PRACTICE_MINUTES` (1–30), ‏`PHONE_PROMOTIONS` ‏(`off`, ‏`on`).
- מורה: `LESSON_COACH_MODE` ‏(`shadow`, ‏`active`; ברירת המחדל תלויה במסלול), ‏`LESSON_COACH_SEMANTIC_MODE` ‏(`off`, ‏`shadow`, ‏`active`), ו־`SCHOOL_TEACHER_SPEED` ‏(0.5–1.5 בתמהיל בית הספר).

מקור הערך מסומן כ־`override`, ‏`env` או `default`. ביטול דריסה מחזיר את התנהגות ה־Worker הקיימת, לא ערך ישן ששוחזר; שינויים עשויים להיכנס לתוקף אחרי עד 30 שניות, ואינם משנים שיחה שכבר נפתחה. בחירת מודל פעילה וקולות גיבוי בתמהיל בית הספר נשארו במעבדת הקול. מחיר, גיבוי LLM מערכתי והרשאות של מספרי QA אינם ניתנים לשינוי בממשק זה.
