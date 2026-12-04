# SpeakCall telephone recordings and purchase offers

SpeakCall uses Google for its fixed recorded menus, acknowledgements and error messages. The current menu, available keys and outcome choose the script. The Worker first looks for the exact reviewed recording. The manifests in `docs/phone-menu-audio-review-20261203.json` and `docs/phone-faq-audio-review-20261203.json` contain the script, source voice, SHA-256 and independent transcript. The hidden-caller recording comes from Gemini commit `beaf66e` and was independently transcribed from the packaged WAV.

Known fixed text without a reviewed file is rendered by Google Cloud using Hebrew Chirp 3 HD Charon and cached under the exact script and voice. The provider receives an immutable WAV link. Short prompts preserve their actual DTMF. When the fixed recording cannot be supplied the app sends the caller to help. Service failures go to voicemail, and hidden callers terminate if no verified recording can be played. The adapter preserves ordinary dynamic information such as personal teacher names and customer account data, together with the existing delivery of live teaching and service conversations.

## Inbound purchase menus

The public general sales cache uses exact text, menu name, available keys, renderer version and voice. General dynamic sales text can retain its existing provider delivery while its public Google recording is prepared. For buyer consent, the separate quote gate requires the approved exact price audio bound to the current offer and confirmation nonce. Each media download has a short-lived signature over the cached hash. A price or eligibility change requires fresh confirmation. Missing verified quote audio takes the caller to service before they can submit that purchase.

The owner-only buyer audio administration endpoint can prewarm the current public variants. Compare actual audio bytes, price, first charge and renewal, monthly allowance, installment count, and DTMF before approving the media hash. Use an authorized test caller and avoid real charges and campaign pings for QA. The inbound Pirsumfon welcome goes directly to the verified root greeting.

## Provider-owned messages

Native extension defaults, access denial, recorder state and secure card prompts can be played independently by Technoline. Fixed provider overrides need verification using the provider's supported message code, exact file and exported playback. Dynamic card/approval data and error announcements stay inside the secure payment provider. The legacy Render tree is independently deployed. A Worker test alone cannot verify the native or legacy caller experience.

## Verification and provider overrides

Only a positive `ivr-fixed-google-approved` record for an allowlisted script can enable a vendor override. Its slug, exact text digest, Google source model and voice, cached preview ID and final WAV digest must match. The download rechecks that proof and the actual stored bytes. A completed preview job alone cannot enable playback. The secure card module can receive approved S30xx fixed fragments and the native recording instruction can receive approved S50xx fragments. Unverified provider defaults remain separately auditable.

Four fixed SpeakCall terminal notices (fault, overload, renewal and end) use the verified Google preview when available, otherwise the same exact fixed text rendered in Chirp 3 HD. The dedicated pilot and other phone systems keep their own recordings. This selection takes place only at the recording playback step and does not reconfigure a conversational voice or model.
