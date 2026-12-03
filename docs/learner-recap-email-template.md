# Branded learner recap email

The educational recap mail uses the actual SpeakCall landing brand, not a separate marketing template:

- Canonical reverse English PNG wordmark: `public/brand/speakcall/logo-en-reverse.png`, shown at 184×44 (source 1416×341); fixed public HTTPS URL at the canonical Speakool site. Image blocking leaves complete text and alt branding.
- Landing's dark Pulse palette (ink/card/paper/quiet/line/lime/sage) and Heebo/Manrope with email-safe Arial fallbacks; no external font, tracking, or script.
- Inline, responsive email presentation tables and real Hebrew headings, RTL document and LTR English vocabulary/examples; large readable text and a contrast-safe portal button.
- Both plain text and HTML are derived from the same evidence-backed recap rows, preserving every meaningful item, exact status, bilingual gloss, optional verified catalog example and supplied practice exercise. Unassessed assigned-only entries are not presented as learned words.
- An actual persisted next lesson plan has a distinct title, exact supplied Hebrew scene and exercise, and the words planned for that lesson. Legacy new candidates/review fallback remain suggestions, not a promise of a specific lesson. The plan may change according to the learner's request or progress.
- The only link is the fixed HTTPS personal area URL, which requires normal authentication. No recipient, token, call ID, or personal detail appears in a URL. No changes to consent, readback, address, sender, provider claim or one-attempt delivery status.

Local synthetic tests compare text and HTML content, escaping, evidence labels, brand assets, and existing confirmed-send flow. The public logo returned HTTP 200 image/png and bytes matched the repository at review. Verify a real owner-only approved sample and actual inbox rendering separately; do not infer delivery from a synthetic test or send to a customer without their explicit consent.
