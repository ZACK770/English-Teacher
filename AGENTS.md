# Shared instructions for AI contributors

## Shared SpeakCall handoff

- At the start of every new SpeakCall task, read the companion repository's `status.md` ([shared task ledger](https://github.com/ZACK770/speakcall-ai-handoff/blob/main/status.md)), using the local sibling checkout `../speakcall-ai-handoff/status.md` or GitHub if the checkout is unavailable. Fetch the latest version; do not assume a previous chat's context, tools, credentials or permissions carry over.
- Before changing or deploying anything, verify the current live service deployment and source SHA where relevant, and reconcile its state with the current GitHub branch and open work. The ledger is a handoff, not evidence of a live deployment or a substitute for the mandatory production safeguards below.
- Keep the shared ledger current with the task's scope, owner/branch or PR, evidence, test results, verified live SHA/deployment status, and remaining blockers. Never write secrets, credentials, payment/card details, phone numbers, raw customer transcripts or other personally identifying information there.

## Coordinate in GitHub

- Before changing code, run `git fetch origin`, check open PRs and remote feature branches for overlapping work, and rebase your own feature branch onto `origin/cloudflare-engine`. If work overlaps, coordinate in the existing PR before editing the same area. Do not rebase another contributor's branch.
- Leave your work as a PR against `cloudflare-engine`, not a live deploy. Note any overlapping work, migrations, or deployment prerequisites in the PR.

## Production

- Production is the Cloudflare Worker `english-engine`. The default branch is `cloudflare-engine`; merges trigger Workers Builds. Deploy only after merge via the guarded `npm run deploy` from `cloudflare-engine`. Never deploy from a feature branch or with raw `wrangler deploy`. See [deployment setup](docs/deployment.md#production-worker-deployment).
- Add every production binding or plain variable to both `wrangler.toml` and `cloudflare/wrangler.toml`. Keep credential values out of repository files, browser bundles, prompts, and logs. Check the documented integration and configured secrets before asking for credentials.
- Check D1 migration numbers against open PRs and branches. Apply required migrations to production D1 before merging the PR; Worker deployment does not apply them.
- Extension 888 uses the separate pilot Worker `english-teacher-pilot-888`. Do not change or deploy it as part of an `english-engine` release.

## PBX and dashboard

- Before working on PBX integration, read [the Technoline integration guide](docs/technoline-integration.md). Keep working extensions intact and snapshot their configuration before changing the PBX tree.
- `/dashboard` is the business console; `/dashboard/legacy` is the old teacher console. Keep call customer identity independent of bot identity.

## Direct payments

- Before working on independent payment collection, read [the direct Nedarim API reference and QA gateway](docs/nedarim-direct-api.md) and [existing settlement flow](docs/nedarim-payments.md). Do not route a new direct integration through the Technoline card template or copy card numbers/secrets from test repositories. Keep live charging gated and confirm merchant/renewal semantics before enabling.

## Working with Isaac

- When the user asks for an outcome, continue until it is implemented and verified wherever authorized. Do not stop after announcing a plan or ask for routine approval already implied by the request. Report actual work and concrete remaining blockers; do not claim a feature is enabled when only code or simulations exist. Destructive changes and real financial transactions still require the applicable explicit authorization and verified customer consent.
