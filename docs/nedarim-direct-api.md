# Direct Nedarim Plus payment gateway (QA foundation)

This reference is for future maintainers and AI contributors. Do not re-discover the gateway via Technoline's creditCard template. The provider's own HTTP API can be called independently. This is an additive QA integration; existing PBX, website checkout and live subscription flows are unchanged.

## Provenance and confidence

- [Partner CRM implementation](https://github.com/yisroelmehl/kinyan-crm-new/blob/7a41c64062d65d0af765ab88a9bbd91ec846071a/services/nedarim_debit_card.py)
- [Partner CRM project overview](https://github.com/yisroelmehl/kinyan-crm-new/blob/7a41c64062d65d0af765ab88a9bbd91ec846071a/docs/PROJECT_OVERVIEW.md)
- [Nedarim documentation entry](https://matara.pro/nedarimplus/ApiDocumentation.html?v=61) (not reachable from our current execution network).
- The same integration exists in ZACK770/nexus-crm, including historical reports of successful regular installment charges. This is not evidence that SpeakCall's particular merchant/terminal supports the same capabilities. Some old CRM notes confuse the regular endpoint with a standing order; the later implementation separates the endpoints.

| Operation | Provider API | Status here |
|---|---|---|
| Regular one-time/card installments | DebitCard.aspx | Implemented independent adapter + owner QA order flow; mock tested; live terminal not yet verified |
| New finite standing order | DebitKeva.aspx | Adapter + synthetic tests only. Not exposed to live route |
| Recurring renewal / unlimited standing order | DebitKeva.aspx plus Manage3.aspx | Semantics must be verified with Nedarim for SpeakCall; do not infer that a finite count equals an unlimited subscription |
| Existing standing-order lookup / management | Manage3.aspx | Existing production integration in nedarim.ts |
| First charge on existing standing order | Manage3.aspx / TashlumBodedNew | Existing verified settlement path in phone-keva-charge.ts |
| Signed webhook or authenticated history to the ledger | Existing PaymentStore | Reused |

## Source locations and invariants

- `cloudflare/src/nedarim-direct.ts`: pure independent provider adapter with injected fetch for synthetic testing. Regular totals and standing monthly amounts are distinct; no automatic retries. A successful provider response is only an acknowledgment, not a ledger settlement. Use exact server-owned amounts, merchant ID, terminal and stable order reference.
- `cloudflare/src/nedarim-direct-lab.ts`: owner-authenticated QA endpoint. Real regular charges are owner-gated; only a verified QA/allowlisted owner, hidden one-time package up to ILS 1 and explicit confirmation can be submitted. The API never returns card data. Live standing orders are intentionally unavailable before merchant/renewal verification.
- `cloudflare/test/nedarim-direct.test.ts`: synthetic provider tests, no live requests, no production DB writes.
- Existing state machine: selected → issued → awaiting_settlement → paid/failed. A timeout is unknown, not a decline; no duplicate or second unresolved charge. The existing signed webhook or authenticated history verifies the order's amount, transaction ID, merchant and confirmation before granting access. Do not call settlement with fabricated fields or trust an AI's claim of success.
- Do not enable production or use the partner CRM's embedded test card details, credentials, logs or scripts; do not copy full provider responses.

## Owner QA API

All paths are under `/v1/admin/nedarim/direct-lab`, use the existing admin identity/owner authorization, and return no-store responses.

- GET base path: reports which modes are enabled.
- POST `/simulate`: JSON `{ "kind": "regular" | "standing", "scenario": "accepted" | "declined" | "unknown" }`. Uses synthetic inputs and mock fetch. No provider request, no order or receipt.
- POST `/prepare`: QA customer ID, hidden one-time package ID, stable 32-hex request ID. Returns order ID and server-known amount; does not charge.
- POST `/charge`: order ID, transient card details from a secure authorized test input, explicit confirmation. Requires configured direct test terminal and gate. Same order cannot be submitted twice. Do not paste card data in task messages or tool arguments.
- GET `/order?id=...`: returns state and receipt ID only if paid. If pending, reconcile using the existing authenticated history or signed webhook before retrying.

The live gate is scoped to the designated owner test as described below. `NEDARIM_DIRECT_TERMINAL` is an optional override of the partner implementation's default Online routing; its actual acceptance remains to be tested. Existing merchant and signing secrets are used, never copy their values. Enabling a real gateway test and executing a real charge need deliberate authorization.

## Teacher voice QA integration

The teacher now has the call-scoped `direct_payment_test` tool (no card arguments) in a verified QA telephone session only. The caller begins with an explicit real-world request such as "אני רוצה בדיקת חיוב". The server takes over the collection before the first card prompt, asks for explicit consent and resumes the teacher after returning a safe outcome. The controller submits the same direct gateway, never a Technoline payment module. See `cloudflare/src/direct-voice-payment.ts`, `session.ts`, and `direct-voice-payment.test.ts`.

- `NEDARIM_DIRECT_VOICE_MODE=simulation`: verified QA caller only; explicitly tells caller not to speak real details and asks for a synthetic accepted/declined/unknown result. No real provider transaction.
- `NEDARIM_DIRECT_VOICE_MODE=live`: only after the merchant's direct terminal and the isolated recognizer have been explicitly approved, `NEDARIM_DIRECT_TEST_ENABLED=on`, `NEDARIM_DIRECT_CAPTURE_APPROVED=yes`, and a hidden one-time QA package up to ILS 1 in `NEDARIM_DIRECT_VOICE_PACKAGE_ID`. The configured `QA_PHONE_TRIAL_CALLER` must also match the verified QA account and authenticated PBX call context. Never enable this for ordinary customers.
- Both modes divert private incoming audio away from regular Soniox/Gemini/OpenRouter, recording, transcripts, lesson evidence and diagnostics. The private capture currently uses Workers AI Whisper; its suitability for actual card-data capture must be confirmed before enabling the live gate. Do not assume generic cloud inference is a PCI-approved card capture service. Fixed prompts use the existing speech vendor; only a masked four-digit suffix is read back. The card travels to Nedarim in a server-side transient request only after the final affirmative response. No automatic retry; pending is not paid.
- The tool runs inside the same call and has a bounded timeout. Ordinary tools retain their existing timeout. Live recurring billing remains unverified and is intentionally not enabled by this QA path.

No real phone call or merchant transaction was performed in this implementation. Mocked end-to-end tests prove one Nedarim request after final consent, no charge on refusal, and pending until verified settlement. In-band STT accuracy and merchant direct terminal capability still require actual controlled testing.

PCI SSC guidance: [telephone audio recordings](https://www.pcisecuritystandards.org/faqs/1210/). A test can be synthetic and skipped from full commercial rollout, but must not rely on retaining live CVV, copied card data, or credentials.

### Owner-only live test configuration (2026-12-02)

The user confirmed the existing merchant is authorized for direct charges. The inspected partner implementation sends the merchant ID as `Mosad` to DebitCard.aspx and used `MasofId=Online`; the SpeakCall owner explicitly rejected that routing value for this merchant. The adapter now omits `MasofId` unless an explicit terminal is configured. Omitting it is a hypothesis pending provider verification; do not assume that a merchant ID is a terminal ID. Do not send the management API password to the card endpoint by default. If the provider confirms a different direct password or routing value, configure `NEDARIM_DIRECT_API_PASSWORD` or `NEDARIM_DIRECT_TERMINAL` respectively. The management API key remains required for independent history verification.

An owner-only real one-time test is enabled for the existing designated test phone, not other callers. It uses the existing hidden ₪1 test package without activating it in the commercial catalog or changing the customer's QA tag, and requires two explicit confirmations including the amount. The owner separately authorized the isolated speech test. Workers AI's [data usage documentation](https://developers.cloudflare.com/workers-ai/platform/data-usage/) states standard stateless inference does not retain inputs/outputs under ordinary operation; this is not a merchant PCI attestation. The commercial capture approval remains off. The app never routes private capture into normal STT, logs, recordings, or general AI history. Do not widen this test to customers until payment-data processing is formally validated.

The first live charge will be the actual merchant capability test. A declined, unclear or timed-out response does not justify trying a different routing parameter automatically. No live transaction was run by the development agent.

### Standalone merchant test (2026-12-02)

[Download the local HTML test form](tools/nedarim-direct-test.html). It sends a native HTTPS POST directly from the owner’s browser to Nedarim, bypassing the development proxy and JavaScript CORS. The new tab shows the provider response. No external scripts, card logging or persistent storage are used. The optional terminal has no default; start with a small amount and do not retry an ambiguous attempt. No test card is supplied. This is a diagnostic tool, not a checkout or a settlement path for customers.

Owner browser test on 2026-12-02: a live native POST reached DebitCard.aspx and returned Status=Error, Source=Transaction, a generic system-error/retry message, empty ErrorCode, and no transaction/approval identifiers. The merchant ID had been supplied both as Mosad and as MasofId. This does not prove terminal validity, credential requirements, or absence of settlement. Treat this class of error as unknown, not as a definitive card decline; check provider history before a new attempt. The next diagnostic should omit MasofId entirely unless a terminal is independently confirmed. No personal/card data from the response belongs in this repository.

The owner subsequently received Nedarim's transaction-refusal notification matching the test reference and amount. It reported a system error, no last four/expiry/card-brand details, and the terminal *location* as Online even though the request supplied the merchant ID in MasofId. This confirms the provider logged this specific refusal; it does not establish that the raw terminal parameter was accepted, that Online is the proper terminal ID, or that the card issuer received the request. Do not copy the notification's personal details into logs or documentation.


### Field-name audit and diagnostic variation (2026-12-02)

The later partner CRM regular-charge implementation uses exactly CardNumber, Tokef (MMYY), CVV, Mosad, and Tashloumim (with ou), via POST DebitCard.aspx; it does not send PaymentType or ApiPassword for regular charges. An older CRM documentation file lists PaymentType=RAGIL and ApiPassword as required, but this conflicts with the later implementation. Neither requirement is verified for the current merchant. The same historical CRM test summary records a minimum of ILS 5 **per installment** for installment transactions; this does not prove a minimum for a single payment, but makes ILS 5 a useful diagnostic amount. The browser form v2 permits explicit, optional RAGIL and a dedicated direct API password without recording their secret values; neither is set by default. It logs only field names and card field lengths, not card data. First test with terminal, PaymentType and password omitted; if it fails, vary only one parameter after confirming refusal. Do not infer permission to use raw card endpoints from a successful history or iframe integration.

A subsequent live browser test (ILS 1, original version 1 form, which does not send PaymentType or ApiPassword) returned provider refusal 004 (credit limit or incorrect expiry), including nonempty card last-four and expiry fields and MasofId=Online. This establishes the provider recognized the card number/expiry fields and reached a business-level refusal rather than the initial generic system error. It does not establish an approved charge or independent settlement, or whether Online was sent or returned as a provider default. The parser returns declined for this explicit refusal; do not retry automatically. No personal or card details from the live response have been retained in this document.

The owner confirmed the MasofId field was **blank** in the baseline 004 test; the provider itself returned Online. The owner also confirmed the card had no available balance. No terminal or direct API password should be guessed for this merchant. Fast verification now reads authenticated GetHistoryJson for the exact transaction and matching reference/confirmation, with a 4.5s limit; the normal signed webhook/report cursor remains the fallback. Only verified settlement can create an entitlement; explicit 004 is a refusal, generic system errors are uncertain, and neither is automatically retried. A successful live charge is still not observed.
