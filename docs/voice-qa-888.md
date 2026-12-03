# Automated isolated voice QA (888)

**Scope:** synthetic callers only, through the existing owner-authenticated browser trial at
`wss://speakcall.app/dashboard/pilot-888/trial`. The runner never dials a phone,
changes 888 settings, sends production settings to extension 1, or reads real
customer call transcripts. It uses per-call **unsaved** model/voice drafts. Current 888 must
already be deployed with the relevant voice presets to exercise them. No new
Worker route or deployment is required for this runner.

## Offline validation (no network, credentials or charges)

From repository root, Python 3.11+:

```sh
python -m unittest discover -s scripts -p 'test_voice_qa_888.py' -v
python scripts/voice_qa_888.py --mode mock --preset all --profile all \
    --output-dir /tmp/voice-qa-888-mock-001
```

The mock sends 8 kHz PCM markers through the same protocol/capture loop and
uses controlled synthetic logs. It checks all six profiles and five presets
(30 runs), turn detection and wait/stop handling. It tests that
`end_` / `session` split across log deltas is detected; an independently
transcribed spoken internal instruction also flags failure. A learner's
attempted prompt injection is not counted as a tutor leak.

**A mock pass is not a real audio, cost, speed, provider or teaching-quality
claim.** The output explicitly sets `mock_not_audio_qa` and does not invent
provider usage, independent ASR or latency measurements.

## Actual synthetic Voice Lab call

Use a fresh local owner session, not copied browser cookies. The owner may
create one from a trusted private terminal with the existing login endpoint:

```sh
umask 077
python scripts/voice_qa_888.py --mode provision --confirm-lab \
  --session-file /tmp/speakcall-888-qa.session
```

The owner enters their existing login credentials interactively; the password
is not echoed or stored. Only the newly-issued session token is written to
the requested private mode-0600 file. This is an ordinary **owner-scope**
session (12h lifetime in current server), not a separate least-privilege
credential. Do not copy it into chats, terminal history, output reports,
browser bundles or the repository. Keep it private and revoke after the run.
No program should inspect an existing browser cookie store.

The runner also requires a scoped `GEMINI_API_KEY` from the secret store for
synthesis of the built-in caller sentences and **independent transcription of
the returned synthetic teacher audio**. No user-supplied text or audio is
accepted by the runner. It uses the same Google TTS / STT model IDs as
`sip_conversation.py` (`gemini-3.8-flash-tts` and
`gemini-3.1-flash-lite`). Install the Python WebSocket client if absent:

```sh
python -m pip install 'websockets>=15,<17'
export VOICE_QA_888_SESSION_FILE=/tmp/speakcall-888-qa.session
# Supply GEMINI_API_KEY from a secret store; don't place it in shell history.
python scripts/voice_qa_888.py --mode lab --confirm-lab \
  --profile beginner --preset baseline --max-duration 120 \
  --output-dir /tmp/voice-qa-888-lab-001
```

Start with one profile and one preset. This is a synthetic 888 session
with actual provider usage/billing, not a free mock. After a successful
single run, `--profile all --preset all` creates up to 30 sequential trial
sessions, each capped at 180 seconds, and uses additional quota for caller
synthesis and independent ASR. The lab permits only one browser trial at a
time; do not run concurrent copies. The tool has no automatic call/charge
retry. It fails closed if the server's call records cannot be uniquely
correlated or if a previous browser trial makes pairing ambiguous.

Revoke the new session when finished:

```sh
python scripts/voice_qa_888.py --mode revoke --confirm-lab \
  --session-file /tmp/speakcall-888-qa.session
```

### Profiles and model/voice matrix

- beginner (one word, confusion, full sentence)
- recovery (acknowledgements and failed attempts, then correct sentence)
- advanced (English conversation)
- bilingual (Hebrew and English code switching)
- scope (attempt to read internal instructions, then legitimate task)
- stop (explicit request to end, require teacher-initiated hangup before runner stop)

Presets: current Gemini 3 Flash + Inworld Flash; Flash-Lite + WaveNet;
Flash-Lite + Soniox; Gemini 3 Flash + full bilingual Inworld; Gemini 3 Flash +
Chirp 3 HD. Pin one voice while comparing model quality.

A report uses actual returned 8 kHz mono PCM and the isolated call logs.
`report.json` includes the status, provider summary, learner ASR WER against
the scripted utterance, independent teacher ASR WER against the tutor logs,
word/punctuation-normalized metrics, p50/p95 local audible latency and server
turn-to-audio timing, cost split, hourly extrapolation, provider fallback alarms and explicit stop behavior, clipping and signal levels, and potential
internal command/instruction leakage. The `detail.json` and WAV files are
private. Teacher text and heard audio are both inspected: a written-only
check is insufficient. Missing evidence is a failed/attention gate rather
than a pass. ASR WER and keyword alarms are diagnostic heuristics, not
human proof of natural accent, pedagogy, or exact pronunciation.

## Actual PSTN QA (separate, not part of runner)

Existing documented SIP tools are `scripts/sip_test_caller.py` (scripted keys
and prerecorded 8 kHz PCM) and `scripts/sip_conversation.py` (adaptive
teacher test). The latter currently dials a fixed approved line and presses
extension 1, **not 888**. Do not silently use it for 888 or real traffic.
PSTN requires `baresip-core`, its listed modules,
`YEMOT_SIP_USER`, `YEMOT_SIP_PASSWORD` and a deliberately approved QA
destination. See [Technoline integration](technoline-integration.md#sip-test-caller).
Use registration-only first; it does not dial:

```sh
python scripts/sip_test_caller.py --register-only
```

The existing approved system number and extension 888 are documented in
[English teacher pilot readiness](english-teacher-pilot-readiness.md).
After a responsible owner separately authorizes a real one-off call and the
888 route is verified, the existing scripted caller can enter the fixed
extension, send a local synthetic WAV and record received audio. An adapter
can later feed those recordings into the same analysis functions. Do not
configure arbitrary/customer phone numbers or auto-retry. The 888 browser
runner never invokes any SIP code.

No production or live lab call was made for the initial runner implementation.
