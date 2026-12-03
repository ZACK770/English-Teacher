# Pilot 888: native Chirp audio validation and short-word A/B

The pilot requests Google Chirp 3 HD native Hebrew/US-English LINEAR16 at
24 kHz. Each returned native Chirp WAV must be PCM/signed 16-bit mono at the
requested rate; malformed or different-rate audio is rejected rather than sent
through the fixed 24 kHz to 8 kHz telephone converter. WAVE_FORMAT_EXTENSIBLE
PCM is accepted too. Standard/WaveNet and production voice paths are unchanged.
Valid PCM is preserved exactly (including any full-scale samples). A
`pilot_chirp_wav` log records voice, rate, mono, width, sample count, duration,
peak absolute amplitude and number of samples exactly at full-scale rails.
These are quality signals, not proof of audible clipping or pronunciation.
The log never carries text, audio bytes, keys or a provider response body.

## Short-word experiment, do not initiate a phone call

The 3 December 2026 live 888 feedback described an animal-like sound on an
isolated English word; the recorded transcript contains `her` and
`Pizza for her`. There is no retained waveform for that call. Native mixed
speech splits by script and calls TTS independently for each run, so a
standalone `her.` cannot inherit context from the adjacent Hebrew or
later English example. US English **her** /hɝ/ differs from **hair** /hɛɹ/;
Hebrew vowel approximation alone is not a reliable English pronunciation
reference. The complaint is evidence of perceived quality, not proof of a
format defect.

In the owner Voice Lab, compare the exact same text for native
`en-US-Chirp3-HD-Orus`, `en-US-Chirp3-HD-Charon`, `chirp-mix-orus`,
`chirp-mix-charon`, and native-English WaveNet/Standard or existing speech
options as controls:

| Input | Isolates |
|---|---|
| her | no context or punctuation |
| her. | isolated word with sentence punctuation |
| for her | minimal fluent context |
| Pizza for her. | ordinary sentence context |
| her book | another lexical context |
| hair | distinguish vowel/rhotic contrast |
| המילה her. למשל: Pizza for her. | script splits around isolated and contextual runs |
| המילה us. למשל: Food for us. | additional short-word control |

For each voice/input, compare the original preview and the same 8 kHz
telephone-quality audio (the voice stack's current integer 3:1 sample
averaging, not a different TTS call). Listening blindly is preferable. Record
voice, input, which sample was judged, intelligibility, pronunciation,
obvious nonverbal sound/click, WAV format, full-scale sample count and
whether the issue appears in original 24 kHz or only downsampled audio.
Try the full phrase before changing provider settings or coaching.

The new local tests use synthetic WAV fixtures only; a failing header test
identifies a format problem, not the cause of the past call. Do not claim a live
provider pronunciation fix unless an actual controlled audio comparison exists.
