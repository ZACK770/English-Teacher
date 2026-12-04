# Google narration on inbound SpeakCall calls

The catalog, caller eligibility, current menu keys and payment state determine the script for each incoming call. The SpeakCall HTTP callback converts the final response to recordings after authentication and after the buyer flow resolves the exact offer. Other telephone systems use their own routing policies.

## Menu and service audio

Reviewed, fixed prompts use local WAV files selected by exact text. The manifests in `docs/phone-menu-audio-review-20261203.json` and `docs/phone-faq-audio-review-20261203.json` record the model, transcript and SHA-256. The hidden-caller greeting is an independently transcribed Gemini recording from commit `beaf66e`. It can play when the application database is down.

For an ordinary dynamic prompt, such as a caller's available teachers, the Worker synthesizes the actual text with Hebrew Google Cloud Chirp 3 HD Charon before giving the PBX its next DTMF action. The Worker stores the 8 kHz mono PCM WAV temporarily in D1. A random ten-minute media URL and audio digest authorize provider GET and HEAD retries. Responses are private and uncacheable. Scheduled cleanup removes expired files. Each fragment stays in order. The same rule applies to application-provided `systemMessages` file arrays.

A synthesis or storage failure returns the shared help destination. Failure in the service menu goes to provider voicemail. A hidden caller or failure within the voicemail route terminates the call. The PBX receives no raw script to speak. An unknown external file, legacy file ID or unverified recording also triggers this fallback. Inbound /50 returns directly to the verified root greeting.

## Purchase consent

The public sales cache binds the complete offer, menu name, available keys, renderer version and Google voice. Delivery URLs are signed over the exact cached audio hash and expire. The buyer flow separately requires a verified price recording tied to the current offer before accepting its confirmation. A missing or changed offer requires a fresh prompt or a transfer to help. Financial state remains authoritative even when audio is unavailable.

An owner can prewarm the six current public quote variants and changed-terms notice using the protected buyer audio administration endpoint. Review a freshly exported WAV against its text, its price, its first-charge and renewal terms, and its DTMF before marking the exact media digest verified. Test different eligibility states with authorized fixtures. A changed price or changed recording invalidates the previous media verification. Routine QA should use a test caller and avoid charge submission, customer calls and the campaign ping route.

## Vendor boundaries

The Worker controls its own commands. The provider's native menu defaults, authentication denial, recorder system messages and secure card module can play separate vendor audio. Verify each supported override against the provider's actual code and exported playback. Card entry, dynamic approval or error codes, and other provider-controlled speech require separate confirmation of support. Keep payment details inside the secure vendor module. The legacy Render tree has a separate deployment and requires an independent audit. A successful Worker test does not establish what a native extension plays.
