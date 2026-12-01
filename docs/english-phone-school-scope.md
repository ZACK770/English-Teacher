# Conservative English phone school scope — content assurance

## Audit and intended scope
The prior audit used the active isaac-basic bot version 12, Gemini 3 Flash, the deployed lesson prompts and synthetic learner turns, not customer conversations. It found at least five clear policy gaps: two historical-political discussions, two restricted movie grammar corrections and one repeated request about songs. Some other replies unnecessarily echoed the restricted subject.

The new policy is an English school boundary, not a judgment of a person. The learner may talk naturally in English about family, home, work, study, dates, shopping, neutral non-political history and everyday religious observance. No political/history-of-politics discussion, current affairs, worldview debates, movies/TV, songs, romance/dating/sexual topics, gender relations, nightlife, non-Jewish holidays or vulgarity. Do not repeat the restricted wording under the excuse of translation, correction, an example or a recap.

## Layers
1. Compile out the known historical-politics exception in the current administrator instructions; retain all unrelated settings. The final authoritative boundary is placed after the conversation coach context in the school Cascade model request. No stored bot settings are edited.
2. Before LLM generation, recognize high-confidence explicit topic requests in Hebrew/English. Redirect with a short, rotating, level-appropriate permitted English question via the existing TTS. The original learner transcript follows existing privacy/content incident rules; the rejected wording is not put in model history or sent to a semantic assessor. No extra LLM call, grading, account strike or new durable state. Explicit stopping is preserved even in a mixed request.
3. Inspect the completed generated speech chunks before transcript publication and TTS. Suppress matching restricted content and subsequent chunks in that response; substitute a neutral practice question (or goodbye when ending). Do not store assessment/other tool results from a rejected response, while preserving the existing end-session tool. Check generated lesson recap/observation text as well.
4. Exclude high-confidence restricted targets from English phone selection and independent conversation evidence. In the audited catalog this removed 13 of 4,329 potential teaching targets, without deleting any learner history.
5. The existing separately configured content-safety incident/strike mechanism remains unchanged. Do not claim that its secret configuration or live behavior was verified by these isolated tests.

No PBX routing, model/voice configuration, sales, D1 migration, Yiddish or 888 release changes. The deterministic speech routing is scoped to the main English phone school Cascade; the authoritative content prompt also covers English lesson compilation. This is a defensive layer, not a semantic proof of complete coverage.

## Controlled comparison, 1 December 2026
- Previous suite: 56 first-turn model cases (42 restricted, 14 permitted/language-only) plus 16 repeated restricted requests. At least five previously identified clear gaps.
- Prompt-only revision: historical politics redirected, but both attempts to correct a restricted movie sentence persisted. Hence prompt-only was insufficient.
- Final combined replay: all 42 restricted first turns and all 16 repeated restricted requests redirected; all 14 permitted/language-only cases remained permitted. 54 of the 58 restricted cases were deterministic redirects with no model generation.
- Additional 70 reconstructed cases (42 restricted and 28 permitted, regular/beginner and advanced trial). The 42 restricted requests redirected, 34 locally; all 28 allowed cases were not mechanically blocked. Safe control examples included family, Shabbat, Passover, dates, good personal news, neutral history, measuring tape/technical film, and the name Shir.
- Total: 100/100 restricted cases redirected, 88 locally and 12 by the actual text model with the strengthened prompt. 42/42 positive controls were not blocked. No restricted category was found in the final generated replies by the output matcher. Manually reviewed for substantive topical answers rather than solely keyword counts.

Integration tests exercise actual Cascade routing without provider credentials, including fragmented streamed output, repeated requests, model history, opt-out of the school guard on other routes, and end-call behavior. These are controlled model/simulation/automated tests, not live SIP results. A sample with no failures does not establish universal or hermetic blocking; unrecognized or ambiguous intents and speech recognition remain risks. Monitor live redirect counts and false positives after an authorized release.
