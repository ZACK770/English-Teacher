# Nedarim Plus telephone payments

For the independent, non-Technoline gateway and its QA limits, see [Direct Nedarim API](nedarim-direct-api.md).

## Dedicated phone promotions

The authenticated Technoline callbacks are `/v1/technoline/ivr/offer-month`
and `/v1/technoline/ivr/offer-hanukkah`. Both are disabled until
`PHONE_PROMOTIONS=on`. Each uses its own dedicated callback and does not
require a campaign callback record or depend on `SALES_OFFER_MODE`. Turning
on the flag does not change the recording, terms, or billing used by the
existing rolling campaign. Neither offer is in the public catalog. Use the
callback body's existing authentication and wire the offers to their
respective extensions in Technoline after approval.

In both offers, ad key 1 opens details; details key 1 is the payment consent.
The month offer charges ₪20 immediately and sets the first ₪59 renewal no
earlier than 30 days after the initial charge (rounded to a supported Israel
billing date). Phone cancellation uses the existing Start-first sales menu:
`/3 → 8 → 3` from the subscriber's visible number when
`SALES_MENU_MODE=single`; it disables the standing order and preserves access
already paid for. Verify cancellation availability before routing callers
to the campaign.

For Hanukkah, apply migration `0035_hanukkah_phone_offer.sql` before
enabling the Worker flag. The details are followed by a short instruction to
select six installments and a regular ₪120 charge. The PBX can ask for 1–6
installments but cannot lock the choice. The Worker confirms six from the
signed Nedarim webhook or authenticated history before granting six months of
Start access. A verified non-six charge gets an open payment issue and no
automatic grant or second charge. If confirmation arrives after the IVR
stops waiting, settlement still opens access asynchronously.

The telephone Yiddish channel is temporarily paused with `PHONE_YIDDISH_PAUSED=on`
in both the main and pilot configurations. The Worker root omits key 5 and its
announcement. A valid call reaching the Yiddish stream returns to the root
before opening a lesson. Channel settings and previous lessons are preserved.
The native Technoline root has its own recording and key map. Snapshot and read
back its `folderSettings` before changing them. Remove the Yiddish segment and
its shortcut on the provider if present. Restoring the channel requires checking
the actual provider route before advertising it again.

## Existing SpeakCall standing orders (Cloudflare)

The hourly standing-order sync imports monthly orders in the Nedarim category
`חבילות ספיקול` only if the payer matches an existing primary phone and the
latest charge is confirmed, positive, and still covers the current period.
An enabled order alone is not proof of payment. The legacy ₪49 rate uses the
Step plan's minutes and keeps its actual rate; other rates must match exactly
one active monthly school plan. Unknown phones, prices and conflicts are left
untouched. Website checkout remains separate.

The import creates the paid receipt and subscription atomically without
charging or changing the order in Nedarim. Subsequent charges use the existing
signed webhook and admin reconciliation. An operator can run the same sync
with authenticated `POST /v1/admin/nedarim/kevas/sync`.

The existing `/99/3` sales callback now offers active, positive-price packages.
No package prices or commercial policies are silently created or activated.
School and translator entitlements remain separate in the existing wallet.

## Flow

The five school phone sales keys are fixed: 1 Start, 2 Small Talk, 3 Pro,
4 Max (six months), 5 Master (twelve months); 0 returns and 9 opens service.
`SALES_MENU_AUDIO_URL` and `SALES_MENU_AUDIO_VERSION` select one combined
Technoline `fileLink` with the cache key `sales-menu-<version>`. Set both to
use the recording; otherwise the approved menu text is spoken with TTS.
Terms key 2 reads the terms and returns to the terms menu; key 1 authorizes
continuing to the provider's card collection, and 0 cancels.

### Opt-in Start-first funnel (draft, pending Isaac's approval)

Only `SALES_MENU_MODE=single` enables this funnel and its shorter terms.
Missing, empty, or any other value preserves the existing menu and terms.
Do not enable it until Isaac approves the following caller-facing drafts.

First menu (`isaacSinglePackage`):

> רוצים לדעת אנגלית?! מומלץ להתחיל בסטארט: 3 אימונים בשבוע, ב־59 שקלים לחודש. להצטרפות הקישו 1. לכל החבילות הקישו 9. להנהלת חשבונות ושירות לקוחות הקישו 8. לחזרה הקישו 0.

Key 1 uses the existing `school-step` purchase path. Key 9 opens the unchanged
five-package menu, including its existing `SALES_MENU_AUDIO_*` recording. Key 9
in that full menu still opens service at `/4`, relative to the project base.
Key 8 in the first menu opens the accounting/customer-service submenu.
Key 0 returns to the main menu. If Start's price/cadence/availability no longer
matches the draft, entry falls back to the full catalog and the Start shortcut
does not create an order. No catalog values are changed by this switch.

The first menu uses Technoline text TTS unless both `SALES_SINGLE_AUDIO_URL`
and `SALES_SINGLE_AUDIO_VERSION` are set; then its file cache name is
`sales-single-<version>`. These settings do not affect full-menu audio.

Service submenu (`isaacSalesService`):

> להנהלת חשבונות הקישו 1. לבירור חשבון הקישו 2. לביטול מנוי הקישו 3. לחזרה הקישו 0.

Keys 1 and 2 currently hand off to `/4`, relative to the project base. Key 3
is the dedicated `cancelSubscriptionRequested` hook, also handing off to `/4`
until a real cancellation flow replaces it; it does not cancel automatically.
The hook selection is `isaacSinglePackage=8` with `isaacSalesService=3`.
Key 0 returns to the first menu and clears both chained selections.
The submenu uses Technoline text TTS unless both `SALES_SERVICE_AUDIO_URL`
and `SALES_SERVICE_AUDIO_VERSION` are set, with cache name
`sales-service-<version>`. Single-menu and full-menu audio remain independent.

Short terms step:

> לאישור התקנון ולהמשך לתשלום הקישו 1. לשמיעת התקנון הקישו 2. לביטול הקישו 0.

Short terms playback:

> מנוי חודשי מתחדש באשראי וניתן לביטול בכל עת, ללא התחייבות. מקס לחצי שנה ומאסטר לשנה משולמים מראש, בתשלום אחד או בתשלומים. לכל מנוי מכסת שימוש חודשית הוגנת. התשלום מאובטח דרך נדרים פלוס. לעזרה ולביטול פנו לשירות.

Both terms texts use Technoline text TTS, not an R2 or PBX recording. Key 2
reads the terms and repeats the step; key 1 continues to card collection and
key 0 cancels. The shorter drafts omit internal minute quotas; the legacy
terms remain unchanged when the switch is off.

For fixed-term packages the provider receives `paymentsMode: "regular"` and
`payments: 6` (Max) or `payments: 12` (Master). The official
[creditCard documentation](https://pbx.tlivr.com/apiModuleDocs.html#creditCard)
defines `payments` as “מקסימום תשלומים. 1 = לא ישאל. >1 = ישאל בין 1 ל-X”,
and `regular` as “חיוב רגיל (תפיסת מסגרת אשראי)”. Monthly packages retain
`paymentsMode: "kevaMonthly"`. Verified settlements of fixed-term phone
purchases create the same subscription entitlements as web purchases.
No provider routing changes are made by this flow.

Monthly phone enrollment uses `kevaMonthly`. Only a fresh in-call PBX OK can
claim a first charge (migration `0031_phone_keva_first_charge.sql`): its confirmation
is the KevaId, checked through `GetKevaId` against the saved order, primary phone,
institution, active monthly ILS status, creation date and empty history. A previously
successful history activates through the ordinary verification path instead.
`TashlumBodedNew` charges the saved order amount with `JoinToKevaId=Join` and a stable
`AjaxId=dibura-first-<orderId>`. The permanent DB claim is never expired or retried:
provider AjaxId duplicate errors do not return the original transaction result.
Existing awaiting orders and scheduled reconciliation never initiate this charge.

**Creation email and renewal guard:** The official Technoline `creditCard` module
documents `kevaDay` (day of month 1–28) but no first-renewal calendar-date
field for `kevaMonthly`. Consequently the initial Nedarim mandate-creation
email can still show today's date, before our verified partial update. It is
not evidence that the first charge duplicated. The provider's current
`GetKevaId` detail and actual transaction history are the evidence.

A fresh signed creation webhook (no transaction ID) can now verify the precise
issued phone order/mandate and correct **only** its renewal date before the
PBX returns OK, even if the caller disconnects. This does not charge or grant
an entitlement. A durable claim serializes the date update against the
in-call first charge; the mandate identity is retained and unresolved orders
remain blocked. If the provider identity is uncertain, do not update it. If
the correction is interrupted, open a review and do not retry the payment.
No undocumented PBX fields were introduced; if neither callback is delivered,
ordinary scheduled reconciliation remains read-only and manual provider review
is required for an unverified mandate.

Before any first charge, `GetKevaId` must confirm the renewal amount and date,
even if the `UpdateKevaNew` response is missing or reports an error. The date is
one calendar month ahead in Israel (`dd/MM/yyyy`), moved to the first of the
following month if the calculated day is outside 1–28. If the readback cannot
verify those terms, no charge is attempted: the order remains awaiting settlement with an open
`phone_keva_next_date` issue. On verified charge success, the returned TransactionId
(or ID alias) is permanently recorded before a **fresh post-charge GetKevaId**.
The post-charge provider date and renewal amount must still match; if the provider
reset either, a verified partial correction and second readback are required.
Only then activate the saved subscription and receipt. If post-charge readback
fails, retain the confirmed transaction and review issue, never charge again.
Later reconciliation can settle only the same transaction with verified date;
different/multiple confirmed history goes to manual review. Confirmation is retained
when supplied. Inspect unresolved issues in the customer's CRM before any manual
collection. Declines (`Status=Error`)
fail the order and delete the Keva; deletion failures block a new phone enrollment
until support verifies deletion at Nedarim and resolves the cleanup issue.
Unknown/network results leave the order awaiting settlement and never delete or
retry the Keva. Scheduled verification can still recover a later successful charge.

The API documentation has two spellings for the charge installment count:
`Tashloumim` and `Tashlumim`; both are sent as 1. The Manage3 adapter's `MosadId`
and the documented `MosadNumber` are both sent for the charge. Update responses
use `Result`, immediate-charge responses use `Status`, and DeleteKeva returns
plain text `OK`. No raw provider response or card fields are stored.

The bound Black Friday offer uses `sum: 20` with `kevaMonthly`. Before its
first charge, the server verifies the new ₪20 Keva against the saved order,
then sends the documented `UpdateKevaNew` partial update with `Amount: 59.00`
and `NextDate` one calendar month ahead (see `keva-lifecycle.md`).
Both `Result=OK` and a fresh `GetKevaId` showing the renewal amount and date
are required before charging. Activation still requires a ₪59 Keva; the first
receipt and immediate `TashlumBodedNew` charge remain ₪20. Existing successful
₪20 history is reconciled without a second charge. Failed or uncertain renewal
updates leave an issue and never initiate the immediate charge. Existing ₪59
offer enrollments continue through the previous verification path.

### One-time phone purchases

1. The authenticated PBX callback identifies the customer from the caller number.
2. Menu positions are snapshotted for the call. Selecting a package freezes its
   price, product, minutes, validity and VAT rate in a persistent payment order.
3. The caller hears the full terms and confirms a one-time card payment.
4. The server atomically marks the order issued before returning Technoline's
   documented `creditCard` module, with the configured provider terminal and
   `category=dibura-<random order id>`. The PBX collects the card; this app never does.
5. A PBX OK is informational only. An authenticated Nedarim HMAC webhook must
   match institution, random category, amount, ILS currency and a transaction ID
   plus approval before an atomic wallet receipt is inserted.
6. Duplicate callbacks do not issue another charge instruction. Duplicate
   provider transactions do not grant another package. The receipt reference is
   `nedarim:<institution>:<transaction>`. Extra payments require administrator review.

The provider module itself offers another-payment functionality after success;
an extra payment under the same order is intentionally not credited automatically.
Cancellation/failure offers service or return, rather than automatically charging again.
Orders have one purchase per telephone call; selected orders expire after 30 minutes.

## Configuration (secrets in Render only)

- NEDARIM_MOSAD_ID: institution 7019554 (Dibura).
- NEDARIM_API_KEY: institution API credential, never in code or browser bundles.
- NEDARIM_WEBHOOK_SECRET: generated `whsec_` secret, shared with Nedarim.
- NEDARIM_PHONE_TERMINAL: Nedarim provider terminal for the PBX `terminal` field.
- NEDARIM_PHONE_ENABLED: feature gate, false until configured.

Nedarim API authentication, credit availability and the previously empty webhook
configuration were verified read-only on 2026-10-21. A completed live telephone
payment is a separate check; do not describe configuration checks as a live charge.

Webhook: `https://ivr-driver.onrender.com/v1/payments/nedarim/webhook`.
Use GetWebhook before SetWebhook; never silently overwrite another destination.
Install the secret on the app before SetWebhookSecret and activating delivery.
HMAC is calculated over the exact raw bytes with a 5-minute timestamp window.
Unknown categories are acknowledged without granting access. Invalid amounts,
institution, signatures, currencies or confirmations fail closed.

Admin read-only status: GET `/v1/admin/payments/status` (existing admin bearer).
The existing PBX config response also exposes `payment_configured`.

## Recovery and limits

If a payment stays pending, inspect its order and the Nedarim transaction history.
Do not tell the caller to pay again merely because a callback was delayed.
Nedarim does not automatically retry webhooks. Use the panel's reconciliation
button to recover missing transactions and refusals through authenticated history.
The app does not automatically reverse wallet credits on refunds.
Refunds and extra payments require administrator review. Manual receipt tools
remain available and must not duplicate the `nedarim:` transaction reference.

All changes are confined to the existing feature branch. The PBX root and taxi
extensions are untouched; the current `/99/3` API extension needs no tree change.

## Validation

76 tests pass, including payment cases for signature/replay rejection,
duplicate delivery, simultaneous settlement, mismatched amounts, currency and
institution, refusal, frozen commercial terms and separate product balances.
Ruff passes. A user-authorized live test charged ILS 1 on 2026-10-21 through
the Nedarim administration form (transaction 81374766, confirmation 0764209).
The signed callback created one receipt and one minute for the test customer;
history reconciliation matched it without creating another receipt or minute.
The hidden test package was then deactivated. No card data is stored here.
This validates settlement and accounting; a live telephone audio/DTMF purchase
has not yet been exercised.

## Collections console

The Packages screen includes confirmed/manual totals, pending sums (not revenue),
order state filters and pagination, customer names/phones, provider transaction
IDs, refusal reasons, an issue queue and audited resolution notes. Customer lists
and customer details include payment state and history. No payment on record
does not imply a debt. No declined/pending order becomes a financial receipt.

Signed refusal events are accepted at the same webhook URL; configure Type=Siruv
as well as Type=Transaction in Nedarim. Provider messages are sanitized and long
number strings removed. No card number or CVV is collected by the app.

The ten-minute cron and admin POST /v1/admin/payments/reconcile read
GetHistoryJson and GetErrorLogsJson with a persistent cursor per report.
Refusals use the provider event time in Israel; an older refusal cannot block a
newer verified payment. A current refusal holds the standing order's access and
minutes, not other purchases. The notice appears in the portal and when calling
the school without other usable minutes. A later verified charge clears the hold.
An unseen charge whose timestamp cannot establish its place after the latest
charge or refusal is flagged for billing review instead of granting another period.

A full credit in GetHistoryJson is matched by the original transaction ID in
`זיכוי עסקה:` and its amount. Its minutes stay reversed; only a reversal of the
latest payment holds the standing order. Partial or unlinked credits do not
block access. Bank Masav returns do not use the credit-card KevaId and are not
automatically matched. Deployment requires migration 0022 before serving traffic.

Package phone_enabled can hide a test package from callers independently of its
active flag. Authenticated /v1/admin/payments/test-order creates a payment intent
for a selected customer/package at up to ILS 1; it does not itself charge a card.

References: supplied NedarimPlus-API.md (Callback, HMAC, Get/SetWebhook) and
https://pbx.tlivr.com/apiModuleDocs.html#creditCard.


### Web renewal schedule verification (December 2026)

A real web checkout collected the first month normally, then the newly created Keva was charged overnight even though the create request included StartFrom. Keep the existing first-payment and standing-order flows separate. Set the intended first renewal one Israel calendar month after the initial purchase; never schedule before that date (days 29–31 roll forward to day 1 after the next month). For the creation callback and browser confirmation, verify the provider Keva identity, group, amount and NextDate using authenticated GetKevaId; if the date does not match, use the existing documented UpdateKevaNew partial update with NextDate, read back, and mark active only after verification. Record a review issue if this fails or a first renewal actually arrives before the intended date; retain any verified actual receipt rather than hiding the collection. Do not automatically refund or retry. Standalone diagnostic direct charging is disabled while the provider authorization issue is unresolved; existing hosted iframe and phone collection remain enabled.

### Telephone payment interruption and unresolved enrollments (December 2026)

An authenticated PBX HANGUP before the card module still cancels a selected
order. After the module was issued, HANGUP is **not** proof of a decline or an
approval. Keep the order state and financial lock unchanged. Record a deduplicated
`payment:pbx_no_result` console audit for issued orders; for monthly orders, also
open a deduplicated `pbx_abandoned` review issue. Do not log card details or use
HANGUP to trigger collection. Fixed-term orders retain their prior lock behavior.
The instruction for a retry with an unresolved monthly enrollment explicitly says
payment verification is pending and not to pay again, rather than incorrectly
announcing an active subscription. A late authenticated history/webhook can
still settle the original monthly order and resolve that issue; an authoritative
refusal can resolve the issue when the order reached failed. A delayed PBX-only ERROR after that hangup preserves the unresolved financial
lock. A delayed PBX-only OK can still cause reconciliation but cannot initiate a
first charge for the ended call. No automated release of ambiguous
orders or new card charge is introduced by this change.

### Report-only reconciliation of abandoned monthly enrollments

The owner-only `GET /v1/admin/payments/abandoned-report` returns the latest safe
report, and `POST` runs it without any billing or release operation (recent
reports are reused for five minutes). The existing ten-minute scheduler also
runs it at most daily when issued monthly phone orders older than 15 minutes
remain unresolved and no current subscription exists.

The report scans only the existing authenticated Manage3 read actions
`GetHistoryJson`, `GetErrorLogsJson` and `GetKevaJson` from the initial cursor.
Each source requires monotonic safe numeric IDs, present category fields and
a short final page; the hard limit is five pages of 2,000 rows. A full final
page, malformed row, nonadvancing cursor, failed provider call, or order that
changed while scanning cannot establish absence. Exact `dibura-<order id>`
category matches are counted, never inferred from names or phones. Each order
is reported as `found`, `absent-complete`, `ambiguous`, or `error`; source proof
includes each validated page length and ending cursor. `absent-complete` means
no exact match in all completely read available reports, not permission to
release a lock, retry a charge, or assume no later activity.

Only sanitized `payment-abandoned-report` console records and the
`payment:abandoned_report` audit are persisted. Raw rows, contact information,
card data and provider credentials are not stored or returned. This report
does not update financial records or global reconciliation cursors and never
initiates a provider transaction. The owner must independently review evidence
and authorize any future financial-state change separately.

#### Owner-reviewed release of a stale abandoned monthly lock

A complete report is evidence **only as of its scan**, not a provider guarantee
that a previously launched PBX module can never submit a later transaction. The
owner-only `POST /v1/admin/payments/abandoned-release` accepts
`{ "report_run_id": "<exact new report ID>", "order_ids": ["<exact local order ID>"], "confirm_release": true }`.
It does not contact a card gateway, charge, delete an order or grant access.
Run a new report; reports written before the exact `state_updated_at` field
was introduced cannot authorize a release. Report start must be within five
minutes, and all three authenticated reports must have validated complete
pagination with zero exact-category matches per order.

Per order, the release compares the exact saved version and requires an organic
non-test monthly phone order with both issue and explicit hangup/no-result
at least 24 hours old, no confirmation/callback/claim/cached Keva/payment/
subscription/receipt/newer order, and no other payment issue. The atomic state
transition to `released_abandoned` removes that historical order from the
ordinary monthly selection lock without making it paid or deleting its
identity. The release evidence and no-result audit remain. A customer may then
start their own new purchase; no retry or charge is automatic.

If authenticated later history, error report, Keva report or webhook carries
that exact released-order category, retain it as an open `pbx_released_late`
financial review. Re-lock the original order if no newer purchase/membership
exists so verified Keva history can activate the old order exactly once.
Otherwise leave the historical release intact and hold further phone checkout
issuance, phone first charge claims, and new/re-exposed site checkout steps for
the customer. A generic issue-resolution note cannot remove this financial
hold. A competing late settlement requires financial reconciliation, not a
second automatic entitlement or refund. This cannot recall an external module
or payment iframe already given to the caller, so a verified report is not
proof that late external payment is impossible. Keep ordinary provider sync
running; do not disable late reconciliation.

#### Disputed phone failures

The owner report also checks monthly phone orders marked failed with an open
`pbx_failure` issue in the 48 hours preceding the existing 15-minute cutoff.
They share the three read-only provider scans. The results are isolated in
`failed_pbx.reviews` with their own truncation flag and never appear in the
lock-release evidence list. A report without this field is refreshed once if
a qualifying failure exists. The regular daily cadence then resumes.

A missing category match cannot distinguish cancellation, gateway failure,
or a refusal before a transaction was recorded. Check the three source proofs
before interpreting the counts. This report never attempts a retry or grant.
