# School telephone VAD

The 8 kHz Silero VAD 6.3 inference, weights, license and SpeechRescue are copied from
ZACK770/kosher-waze at 84d1edaa581a3a944edab50cf454376201ca168c, worker/src/vad.
Its worker/scripts/extract-vad.py checks the original model digest and regenerates weights.json.
Silero is MIT licensed. Only immutable parameters are shared across calls.

SchoolVad receives 16 kHz PCM upsampled by audio.ts. Soniox still receives every byte
and owns its endpoints. During adaptive school playback, the tutor keeps speaking
until three seconds of sustained speech. Silero and an RMS floor of 500 must
confirm at least half of that span. A quiet gap of 320 ms resets it. Explicit
commands can interrupt earlier. A question or practice cue allows a short
final answer once that part of the reply is due to play. The gate is inactive
while the tutor is waiting or generating a reply without audio.
Microsoft and Whisper retain regular RMS turns and the existing 12-second ceiling.
For noisy buffered turns SpeechRescue can submit a shorter clip after four seconds
of buffering and 1.6 seconds without speech. Speech detection cannot identify
the speaker. Short lesson answers remain actionable.
