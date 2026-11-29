# Success-oriented phone vocabulary practice

The existing curriculum remains authoritative: allowed domains/materials, level limits, target count, scores, mastery criteria, review slots and progression are unchanged. This change only applies to English phone lessons; web, Yiddish, grammar-only teaching and other routes retain their current behavior.

- The current ranking selects the first priority anchor. Within a bounded look-ahead (12 extra candidates) and exactly equal level-distance and score, choose related words when a known scene matches. No target from a different priority tier can displace a higher-priority target. The existing recommended-domain and review logic retains control.
- Build flexible mini-goals from the assigned focus targets. Explicitly unrelated or unknown custom expressions remain separate rather than forcing them into one narrative. Common polite phrases can support a compatible scene. Previously assigned review words retain their cold-recall exercise and existing assessment IDs.
- The teacher gets only the current assigned targets and short scene hints. It introduces a practical ability, models unfamiliar language, scaffolds production, supports an actual brief conversation and names the learner's observed achievement. A fluent learner need not repeat already-known phrases.
- The existing transcript coach still applies its local interventions under the existing off/shadow/active configuration. The scene instruction tells the teacher to apply those hints within the current goal. No new model call, persistent state, binding, migration, grade, or timing change.

Known limitation: scene classification is conservative and deliberately finite; arbitrary custom words without a recognized label get individual goals. Semantic enrichment of a whole uploaded bank is a future optional improvement and must not change assessment eligibility. The tie-break is not a guarantee that every word will be mastered; scores and real learner evidence still determine progress.

Validate with the full Worker test suite and a controlled phone A/B with unchanged voice, model, duration, and lesson targets before enabling for customers. Measure spoken independent usage, target coverage, specific success evidence, learner confusion, response latency and continued practice. Text simulations do not validate audio or engagement.
