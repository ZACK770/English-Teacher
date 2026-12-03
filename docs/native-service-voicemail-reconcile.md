# Native service fallback voicemail intake — staged, disabled

Provider /4/1 was provisioned as an independent native record folder (exact
id 18367 under existing /4 id 10996). It saves locally even on hangup, with
native email sending disabled. Staff retain the existing provider permissions
and can inspect the folder while application services are unavailable. No
recording was created or accessed during this staging.

This change optionally reconciles the exact provider folder into the existing
admin-only voicemail/CRM pipeline on its ordinary cron. It never lists /4's
old customer archive, changes provider files, or sends messages. It validates
the current exact parent, extension, native type and save settings, then reads
only bounded metadata, accepting only active same-folder files with a recorded
call ID and valid duration. Existing verified phone mappings associate known
customers; unknown/conflicting callers remain unlinked in the authorized
voicemail inbox. No contact or call mapping is created; idempotency uses the
existing system/file unique key. Provider originals stay intact.

The feature is **off by default**. Only after a separate authorized owner/tester
recording through /4/1 proves real metadata, audio availability, and manual
staff access should an operator consider setting
`NATIVE_SERVICE_VOICEMAIL_RECONCILE=on`. No real customer call is necessary or
authorized by this PR. Existing provider permissions remain authoritative; no
new public endpoint or new role permissions. Review aggregate invalid/queued
counts, not caller details. If metadata schema differs, leave the gate off and
reconcile manually in the provider folder; no silently claiming CRM delivery.
