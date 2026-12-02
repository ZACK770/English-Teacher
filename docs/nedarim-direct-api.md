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
- `cloudflare/src/nedarim-direct-lab.ts`: owner-authenticated QA endpoint. Real regular charges are disabled by default; only an existing QA customer, hidden active one-time package up to ILS 1 and explicit confirmation can be submitted. The API never returns card data. Live standing orders are intentionally unavailable before merchant/renewal verification.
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

The live gate `NEDARIM_DIRECT_TEST_ENABLED` is explicitly off in both Worker configs. `NEDARIM_DIRECT_TERMINAL` must identify a provider-approved terminal specifically for the direct API (do not assume the PBX terminal or Online value is accepted). Existing merchant and signing secrets are used, never copy their values. Enabling a real gateway test and executing a real charge need deliberate authorization.

## Future voice integration

The ordinary teacher must exchange only non-sensitive intent, order ID, amount, explicit consent, and verified status. Use an isolated card capture component that is not recorded or sent to the normal STT/LLM/history pipeline. The direct client receives the transient details only from that component. No card or CVV in tool/LLM messages, recordings, CRM, logging or storage. This QA slice has not wired telephone capture or teacher tools. The user-facing workflow should remain in the current call: confirm price and recurring conditions, capture securely, await verified paid/declined/pending, then resume conversation. No handoff to a Technoline payment template is necessary once the independent capture and terminal have been validated.

PCI SSC guidance: [telephone audio recordings](https://www.pcisecuritystandards.org/faqs/1210/). A test can be synthetic and skipped from full commercial rollout, but must not rely on retaining live CVV, copied card data, or credentials.
