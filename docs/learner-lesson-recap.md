# Learner-facing lesson recap and preparation

The learner portal's home card and expanded practice history reuse
`LessonRecapPanel` / `LessonRecapContent` and the typed DTO in `src/lessonRecap.ts`.
The authenticated, no-store read-only endpoint is `GET /v1/portal/learning/recap`;
add `?call_id=` to select a specific owned completed English lesson. A missing
latest structured lesson is `{ recap: null }`; an unavailable specific lesson
returns 404 without revealing another account's existence. No migration, model
call, reservation, score mutation, reminder or outbound delivery is introduced.

Recap is built from the actual saved English lesson plan, the latest stored
assessment activity per vocabulary target and explicit teacher-word exposure.
An independent conversation-evidence word can appear outside the plan, but only
when the learner actually had a recorded turn. A silent session cannot be
credited with skill even if inconsistent result rows exist. Mentioned/assigned
but unassessed words have separate labels, never zero scores by inference.
The portal does not promote a one-call result to mastery or copy raw transcripts
or generated success claims into the recap.

Preparation takes up to three *new, unseen* real catalog entries, excluding the
recap and any previous assignment, exposure or assessment. It respects the
current saved learner/teacher topic and level (last plan fallback), actual
access, school content scope, and the shared phone curriculum selector / web
selector. Custom material, grammar, or no fresh eligible entry uses a clearly
marked optional review of saved words instead. Suggestions are not saved or
promised as the precise next lesson; later practice or a changed selection may
change them. A Hebrew meaning clue reveals the actual English answer on click;
no fabricated definitions or exercises are generated.

Validation: `cd cloudflare && npm run typecheck && npm test -- test/portal.test.ts
-t 'learner lesson recap and next vocabulary preparation'` and
`npm test -- test/lesson-recap-ui.test.js`, then root `npm run build`.
