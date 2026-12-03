# Learner-facing lesson recap and preparation

The learner portal's home card and expanded practice history reuse
`LessonRecapPanel` / `LessonRecapContent` and the typed DTO in `src/lessonRecap.ts`.
The authenticated, no-store read-only endpoint is `GET /v1/portal/learning/recap`;
add `?call_id=` to select a specific owned completed English lesson. A missing
latest structured lesson is `{ recap: null }`; an unavailable specific lesson
returns 404 without revealing another account's existence. This GET never
triggers a model call, reservation, score mutation, reminder or outbound email.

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

## Optional educational email (normal English voice sessions)

A normal identified learner can opt into a copy of this recap through a one-time
teacher offer or direct request. The voice tool must stage an exact address,
observe its spoken readback and a separate explicit confirmation, then record
the request; it does not send during the lesson or change the account email.
Delivery uses the existing `PORTAL_EMAIL` binding only after finishing and
persisting the call and assessment. The same owned recap produces the email
body and portal projection. No marketing or enrollment content is included.

The per-learner/per-call D1 record atomically claims at most one provider attempt
and removes the recipient from the record when claiming. The provider promise
has an 8-second local wait bound; the binding cannot be canceled. An unanswered
request is **unknown**, not a rejection or proof of delivery and never retried
automatically. The durable record contains claim/deadline/resolution timestamps
and a bounded provider message ID only on positive acceptance. A process
interrupted before persisting a terminal status appears unknown after the claim
deadline, without another send. A provider acceptance is not inbox delivery.

The authenticated recap endpoint can additionally return `email_delivery` with
only status/timestamps for that owned call. The portal remains independently
readable while a send is waiting or uncertain; refreshing its status never
sends email and does not reveal the recipient or provider message ID.
