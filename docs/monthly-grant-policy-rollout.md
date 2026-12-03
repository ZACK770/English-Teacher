# Monthly minute reset and cancellation reconciliation

The approved monthly policy applies prospectively to new paid grants. Do not rewrite or expire old paid receipts: any previously purchased rollover promise remains valid at the original recorded expiry. Prepaid courses keep their existing expiry policy. The first monthly purchase honors its checkout quote's creation time; verified recurring payments use the provider charge timestamp where available.

Migration 0040 installs a **dormant** policy. After the exact integrated Worker is live and its behavior checked, the authorized release manager may activate in a reviewed D1 transaction:

```sql
UPDATE console_settings
SET body=json_set(body,'$.effective_at',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
WHERE id='monthly-grant-policy:v1'
  AND json_extract(body,'$.effective_at') IS NULL
  AND json_extract(body,'$.carry_months')=0;
```

Read back one policy row and its effective time. This is not a payment or customer action. Coordinate with the Start pricing activation (0039) before publishing the updated FAQ. Until activation, the service must not claim the new reset is applied to an account. Never move the effective date backwards.

A conversational cancellation request creates a durable, time-stamped CRM care case with an exact snapshot of the customer's current monthly standing-order candidates. The case is urgent manual work, **not** provider cancellation. The already-existing authenticated cancellation flow may stop the standing order after the customer's explicit scope confirmation and captures the provider acknowledgment. A signed late charge that appears after the request is preserved in an open payment issue for staff reconciliation; automatic renewal is withheld atomically. No new payment, refund or cancellation is initiated by service intake. A human must complete or verify provider cancellation before the next eligible charge: without this workflow, the system cannot guarantee that the provider will not collect. The case must not be described as canceled until provider confirmation and individual scope are verified.

### Coordinating with the Start price

Migration 0039 installs the Start policy disabled, with no cutoff, and leaves the existing package and plan intact. Before activation check the deployed Worker commit, the existing Start catalog price, and the policy records for both migrations. For a reviewed simultaneous cutover, submit the monthly reset update above and the following Start update in one atomic D1 batch:

```sql
UPDATE start_intro_policy SET enabled=1 WHERE id=1 AND enabled=0;
```

The activation trigger verifies the regular price, sets the package and plan allowance, exposes the introductory price and records the first activation timestamp in the same database statement. Read back the two effective dates, regular and introductory prices, and both allowance fields. A repeat leaves the original cutoff intact. Verify that already-issued quotes retain their saved amounts and that the recorded customer cohort comprises at most 50 distinct customers. The reviewed inbound service clips have separate exact-content bindings. Database activation does not alter any audio approval or open an outbound channel.

If the caller explicitly withdraws a still-pending cancellation request in the same verified call, the durable withdrawal applies only to that case. It never reenables a previously cancelled standing order; a charge known or possibly made during the pending interval remains subject to reconciliation. A new request following withdrawal must be independently verified.

For ambiguous scope, the owner may confirm the exact intended standing-order IDs only after clarification with the customer. The authenticated CRM care action `POST /v1/admin/crm/care/{customer}` accepts `action: "confirm_cancellation_scope"`, the exact care case `id`, `targetStandingIds` (a subset of that case's immutable candidates), and `confirm: true`. To explicitly clarify that no standing order was intended, use an empty list with `confirmNone: true`. This narrows only that case's holds, never touches the provider or other cancellation cases, and leaves existing payment-reconciliation issues intact.
