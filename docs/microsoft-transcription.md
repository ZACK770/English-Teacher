# Microsoft transcription in SpeakCall

SpeakCall can use Microsoft MAI Transcribe 2.5 via OpenRouter for the Hebrew service assistant, telephone voicemail, and the Cascade English teacher. The same adapter accepts 16 kHz WAV and original voicemail MP3. The service requests Hebrew. Cascade omits the language hint when a turn can mix Hebrew and English.

## Audio comparison on 18 December 2026

Both APIs received the same 8 kHz telephone WAV clips. Six reference recordings came from the public SpeakCall menu manifest. Five English sentences were generated with two Flite voices. Five mixed clips joined the Hebrew and English audio in alternating order with 200 ms between phrases. One silence control checked for unsupported text. The MP3 checks encoded three of those same inputs. Word error counts include insertions, deletions and substitutions, with punctuation, case and relevant Hebrew numbers normalized.

| 8 kHz group | Microsoft word errors | Cloudflare Whisper Turbo word errors |
| --- | ---: | ---: |
| Hebrew, 6 clips | 0/33 | 1/33 |
| English, 5 clips | 0/33 | 0/33 |
| Hebrew plus English, 5 clips | 7/51 | 3/51 |
| Request latency, all 17 WAV clips, p50 / p90 | 502 / 748 ms | 3,154 / 7,905 ms |

The mixed difference was one clip where Microsoft omitted the seven-word opening, “I would like a glass of water,” and retained the Hebrew. Whisper kept both languages but heard “a lot of water.” Microsoft transcribed the other four mixed clips exactly after normalization. Both returned empty text on WAV and MP3 silence. Microsoft accepted both spoken MP3 controls and returned exact normalized text. Whisper made 2/7 errors on Hebrew MP3 and 11/14 errors on mixed MP3 with the existing voicemail Hebrew hint.

A second pass checked 16 kHz and added controlled pink noise to four clips. Microsoft had 0/29 errors versus 2/29 in the Hebrew group, and 14/74 versus 5/74 on mixed clips. The same English opening disappeared in the clean and noisy versions. Overall request p50 was 507 ms for Microsoft and 2,203 ms for Whisper. Timing is API round-trip from the same machine, including audio upload. It excludes telephone endpoint detection, the conversation model and playback. The reference set uses synthetic and public prerecorded speech, with limited coverage of spontaneous speech and telephone acoustics.

The production Soniox credential was unavailable to the benchmark runner. The comparison covers Whisper Turbo, the current service and voicemail baseline and the Cascade fallback. Soniox remains the lesson reference for a same-audio staging comparison.

Run with FFmpeg with Flite and authorized variables `OPENROUTER_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN` with Workers AI access.

```sh
python scripts/compare-speakcall-transcription.py
python scripts/compare-speakcall-transcription.py --equivalence
```

## Rollout and verification

- Provision a dedicated funded `OPENROUTER_TRANSCRIPTION_API_KEY` as a Worker secret. The checked-in mode, `service`, enables the service assistant and voicemail when that secret is present. Without it, they keep the current Whisper path. `off` rolls back Microsoft routing.
- `all` adds the normal Cascade teacher. Use this in staging and compare Microsoft and Soniox on authorized 8 kHz calls, including an English opening followed by Hebrew and code switching within one clause. Check numbers, lesson vocabulary, recognition latency, interruption behavior, and first and subsequent calls. Keep `service` for production during that check.
- In service and Cascade, the first failed Microsoft request switches the rest of the call to Whisper. The same turn can use Whisper once. In voicemail both providers can run at most once after the existing intake lease and quota check. A valid empty Microsoft result stays empty. Provider diagnostics contain timing, status or cost and no raw audio or transcripts. Cascade records Microsoft cost separately from the Soniox estimate.
- Gemini Live, the translation model, the isolated 888 pilot, and private payment and moderation recognizers have their own audio flows and are outside this release. This change requires no D1 migration.
