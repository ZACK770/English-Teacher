# Project continuity

This repository powers the live English school / translator project on Render.
Before working on the PBX integration, read `docs/technoline-integration.md`.
The user has supplied and authorized use of a Technoline account API credential.
It is stored in the Render service environment; do not ask the user to resend it
without first checking the documented integration and existing secret configuration.
Do not store credential values in repository files, browser bundles, prompts or logs.

## Production deployment and concurrent development (owner directive, 2026-11-29)

This policy applies to every agent and developer working on SpeakCall, including
Cloudflare Workers, the CRM, the voice lab, telephone pilots, and Render services.

- Develop on a feature branch, test it, and merge it into the canonical production
  branch through the normal pull-request workflow **before** deploying. Only deploy
  production from a clean, freshly fetched checkout of that primary branch. The
  repository default and active Cloudflare integration branch is `cloudflare-engine`
  as of this directive; verify the actual production branch for the target service
  rather than assuming that the separate legacy branch named `main` is current.
- **Mandatory pre-deployment gate:** inspect the target's actual live deployment
  (Worker/service name, active version or deployment ID, and source Git commit).
  Verify that the live source commit is an ancestor of the exact intended deployment
  commit and that the intended checkout matches the current remote production branch.
  If the live commit cannot be identified, is not contained in the intended branch,
  or another deployment changed the target during preparation, STOP. Fetch and
  reconcile/merge the missing changes, retest, and recheck the live version before
  continuing. Never overwrite an unmerged deployment from another developer or AI.
- Check the production target again immediately before deploying and verify the
  actual deployed version and critical existing flows afterward. Record the source
  commit SHA and the resulting deployment/version ID in the deployment report.
- Do not publish feature branches directly or use stale worktrees to replace live
  services. Keep existing working telephone extensions and take configuration
  snapshots before changing the PBX tree. Do not change unrelated services or routes.

This overrides older branch-specific deployment instructions in historical handoffs.
The rule was added after the 27 November voice-lab/CRM changes were overwritten by
an otherwise unrelated production deployment from a branch missing those changes.

`/dashboard` is the business console; `/dashboard/legacy` is the old teacher console.
Call customer identity is independent of bot identity. Preserve that separation.
