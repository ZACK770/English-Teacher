# English phone curriculum: scenes, coverage, independent evidence

## Motivation and scope
A read-only audit on 30 November–1 December 2026 found 684 assignments in 228 English phone lessons. 607 (89%) were hello/goodbye/please, and only 201 assignments had an assessment record. Among 105 returning lessons, 238 of 315 assignments were those same three words. Assignment, exposure and independent evidence are distinct; lack of a grade is not a failure.

This change applies to English phone lessons only. It retains the original exact-target scoring contract, access boundaries, personal material identity, settings, web/Yiddish curricula and existing database schema. It does not change PBX routing, providers or extension 888.

## Planning
- Light/normal/intensive offer 6/8/12 vocabulary opportunities (not guaranteed acquisitions).
- Persisted lesson assignment history rotates unassessed words; assignment itself never changes a score. Fresh coverage is prioritized. Weak retry and independent-confirmation opportunities share up to 2 of 6, 2 of 8 or 3 of 12 slots, when due.
- One independent success defers drilling until confirmation is due (one day); mastery remains a score ≥80 with two distinct independent calls among the last three results. Mastered material is not used to fill a fresh lesson prematurely. Unassessed assignments can recycle after three days, practiced weak items after an hour; mastered review is eligible after fourteen days. These are planning intervals, not grade decay.
- Coherent mini-goals, natural support words and optional review take precedence over checklist drills. Unrelated custom words need separate opportunities. The coach focuses the next spoken turn on the learner's actual meaning and prevents a high-confidence repeated cafe phrase via a short fixed alternative when applicable, without an extra LLM request or score.

## Evidence
A separate post-call assessor is invoked only for the school cascade, an identified learner who permits transcript storage and an English phone vocabulary plan. It receives bounded candidates from completed learner speech, with links/email/phone numbers redacted. Exact matching alone is not credit. The local filter rejects supplied phrases, non-final transcripts, explicit word drills, possible names, quoted terms, unconnected word lists and translation questions. The model must approve specific candidate indices for coherent independent use of the correct meaning. Malformed/unavailable answers add nothing. Up to 24 distinct candidate IDs per call; no new API request during speech, no inference from pronunciation.
 
The allowed catalog is restricted by access; selected personal materials use only their own IDs. The existing teacher tool remains limited to its original assigned targets. Independent results use the existing `learning_batches`/ `learning_results` records under `conversation-evidence`, with at most one added observation per target/call and no overwrite of a teacher's existing score. Logs contain only counts and assessor cost, not the evidence text. Scores remain honest observations, not automatic mastery.

## Simulations (deterministic synthetic learner, not clinical or production outcomes)
The old comparison reproduces the prior priority and two-review-slot rule on a fixed pool. Both learners have the same opportunity budget where shown, with fixed deterministic simulated partial/independent/missing evidence; no missed word is scored zero. Calls spaced one day apart.

| Pool / calls / capacity | Old distinct assigned / assessed / mastered | New distinct assigned / assessed / mastered |
|---|---:|---:|
| 300 / 100 / 0 | 3 / 0 / 0 | 300 / 0 / 0 |
| 300 / 100 / 3 | 69 / 69 / 41 | 300 / 151 / 53 |
| 300 / 150 / 6 | 100 / 100 / 61 | 300 / 300 / 216 |
| 1,000 / 450 / 4 | 262 / 261 / 154 | 1,000 / 824 / 348 |
| 4,329 / 1,200 / 4 | 711 / 711 / 446 | 4,329 / 2,563 / 806 |

An additional synthetic independent observation per lesson in the 1,000-word run yielded 905 assessed and 430 mastered. This demonstrates why more valid evidence helps; it does NOT predict real learner acquisition speed. The long run verifies allocation progress and avoids starvation, not proof that all words were learned.

Text-model trials with Gemini 3 Flash on anonymized reconstructed cases: the first assessor version falsely credited two of ten cases (a word list and a title); local guards and semantic instructions were tightened and rerun. The final two suites had 10/10 and 8/8 case-level exact approvals respectively. This is a small, curated test, not production accuracy. The new teacher directives improved several natural responses in text A/B, but the model could still repeat a failed cafe phrase, motivating the narrow deterministic recovery test. Follow actual phone logs after merge to measure coverage, false positives, learner speaking time, due reviews and model cost.
