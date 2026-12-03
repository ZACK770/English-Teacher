# Customer contact suppression and voice-service care queue

This change deliberately distinguishes nonessential outbound contact from
inbound service access, verified payment notifications, and internal incident
alerts. It does not contact anyone or infer consent from caller activity.

## Recording a request

On a CRM customer's service/overview tab, an authenticated administrator can
record a customer's explicit request to stop automated calls and ring-only
pings. The request must be confirmed manually (no automatic classification of a
transcript). An account suppression and its existing normalized phone-number
suppressions are retained with the staff actor and timestamp, even if the CRM
record is reset. Future linked numbers are suppressed at dispatch. No automatic
re-opt-in is provided; a future request to resume should be explicitly verified
and reviewed before any change. The customer may still initiate lessons,
purchases, or support calls normally.

The application cancels queued callback jobs and disables practice reminders for
that account. It filters new sales audiences, re-checks eligibility on queueing
and dispatch, and checks again after asynchronous preparation immediately before
the provider submission. Public callback forms and future lesson callback
requests also respect the recorded suppression. Automated callbacks now use one
provider attempt: retrying a rejected submission requires a fresh local eligibility
check. Previously handed-off provider campaigns cannot be recalled by this
change; supervisors should review those campaigns with the provider if required.
Provider-side or external relay calls not initiated by this application must
also maintain their own suppression controls.

## Service messages

The existing "לטיפול היום" care panel generates one stable, non-silent
voicemail task per associated customer message, including transcription
failures. Existing open/completed/postponed care state takes precedence over
the generated task. No claim is made that past messages were answered; all
untracked messages are visible for manual triage. The voicemail inbox displays
transcription status separately from the recorded service completion status.
No-speech notices are not counted as open service tasks. Unidentified messages
remain visible in the original voicemail inbox.

## Release

Apply D1 migration `0038_contact_suppressions.sql` via the approved procedure
before merging/deployment of the guarded Worker. No retrospective suppression
or backfill writes run by the migration. Use the CRM action only after reviewing
the actual request. No new environment secrets or bindings.
