# Automated isolated voice QA (888)

**Scope:** synthetic callers only, through the dedicated machine-only 888 QA trial
at `wss://speakcall.app/dashboard/pilot-888/qa/trial` (preferred), or the existing
owner-authenticated browser trial. The runner never dials a phone,
changes 888 settings, sends production settings to extension 1, or reads real
customer call transcripts. It uses per-call **unsaved** model/voice drafts. Current 888 must
already be deployed with the relevant voice presets and the dedicated machine
route to exercise them. The legacy owner-cookie route remains unchanged.

## Offline validation (no network, credentials or charges)

From repository root, Python 3.11+:

```sh
python -m unittest discover -s tests -p 'test_voice_qa_888.py' -v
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

## Actual synthetic Voice Lab call (machine-only, preferred)

A one-time infrastructure action provisions a **new 64-hex random secret** named
`PBX_PILOT_QA_TOKEN` on the isolated `english-teacher-pilot-888` Worker, and
the identical value in the authorized QA runner's secret store under
`VOICE_QA_888_TOKEN`. The secret must not be reused as an owner, admin, provider
or telephone credential, or added to the main Worker. Never print the value or
put it in arguments, code, browser state or logs. Rotate using the guarded pilot
deployment's `ENGLISH_PILOT_QA_SECRETS_FILE` option documented in deployment.md;
never use standalone secret upload that loses the Git tag. Disable using a
guarded release that removes or rejects the dedicated secret. Do not deploy
from a development branch.

This machine authorization is intentionally **not** an admin login and never needs
an owner password, browser cookies, or existing admin token. It is disabled when
the dedicated secret is absent or malformed. It only grants GET WebSocket trial
on the canonical pilot route or its exact official isolated Worker hostname, and
GET diagnostics for an exact server-registered
anonymous `lab-web-qa-*` ID (seven-day access). No settings, lists, customer calls,
provider credentials, production APIs or payments can be read or changed. The
server accepts only the five predefined model/voice presets, fixed lesson-coach
settings, raw paced PCM and stop; any caller identity or arbitrary provider key
is rejected. Only one browser trial may be active at a time. Every authorized
trial attempt consumes a durable rolling quota of **10/24 hours**, and the
server stops it at **120 seconds** even if the client hangs.

Supply the dedicated secret and existing `OPENROUTER_API_KEY` through the runner's
secret store. `ffmpeg` with its flite filter is required for deterministic offline
English caller PCM. The profile `advanced` (or `scope`) works with no Gemini TTS
credential. Hebrew/mixed caller profiles need `GEMINI_API_KEY` to synthesize fixed
Hebrew caller sentences; the runner refuses to substitute English or invent
Hebrew pronunciation. OpenRouter independent audio ASR prefers Gemini 3.1 Flash-Lite
audio input and receives only the synthetic teacher audio from the isolated trial.
Independent evaluator ASR is a QA expense, separate from the reported 888 teaching cost.

```sh
python scripts/voice_qa_888.py --mode lab --confirm-lab \
  --profile advanced --preset baseline --max-duration 120 \
  --output-dir /tmp/voice-qa-888-machine-001
```

In authorized QA environments that support the official isolated Worker hostname,
explicitly select it with
`--lab-host english-teacher-pilot-888.a0527698420.workers.dev`. This is machine-bearer
only, never an owner-login destination. No arbitrary hosts or URL redirects are
accepted; requests still use the same isolated pilot Worker and quota.

Start with one profile/preset. The machine matrix has a 10-test ceiling; spread
larger runs across days. No automatic retries are issued, and a test without the
server-announced registered ID cannot read any transcript.

If the WebSocket session works but the separately authorized HTTPS diagnostics
request is blocked, the runner saves all captured `teacher-*.wav` clips and
`capture.json` first. It reports `attention`, the sanitized HTTP status, the exact
server-announced QA ID and available independent audio evidence; unavailable
server measurements are null, not invented failures or successes. An authorized
auditor can separately inspect that exact synthetic ID through already-approved,
read-only pilot D1 access. The runner does not acquire D1 credentials, change
authorization or try alternative network routes. If independent ASR fails, all
WAVs and any completed partial transcripts remain available.

## Legacy owner-authenticated trial (manual fallback)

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
