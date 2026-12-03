# Dedicated inbound information/service conversation (candidate, not deployed)

The existing provider extensions are reused; no PBX folder creation or WSS
configuration change is necessary for the proposed code. Read-only production D1
IVR logs on 2026-12-03 confirm `/3` (`sales`), `/2` (`options`), `/4` (`service`),
`/88` (`quota`), and the existing shared `/7` stream. The recorded `/3` single
mode has keys 0,1,8,9, with 8 reserved for accounting/service/cancellation.
The full package menu has 1–5, 0, 9. An authorized provider settings readback confirmed the active /1, /2, /3, /4 and /88 Worker callbacks and the /7 stream selector for the new English teacher. The protected channel token could not be compared. No live call was made in that verification.

- main (when Worker-managed): 1 lesson, 2 personal area, 3 packages/info,
  4 service. Existing recordings retained, append navigation to 3 and 4. The provider root uses one native S2001 file. Its stored selector did not match the available read-only recording references, and no audio content or actual playback was verified. A later authorized readback confirmed the active native /5 forwards to the root. The eight unrelated provider records were unchanged.
- /2: existing 1 teacher, 2 learning mode, 3 sales, 4 service/recording,
  0 back, 6 other services only if available, 9 removal. Existing owner-only
  options remain private. Announces service voice option when configured.
- /3: current sale keys and recordings retained, key 6 direct voice information
  only if the key is free and voice dependencies available; key 7 informational
  menu if free. Menu 1 prices/allowances, 2 renewal/payment, 3 service/cancellation
  information, 4 voice if available, 0 back. Detail views 0 back, 9 service,
  4 voice if available. No informational selection is payment/cancel consent.
- /4: key 1 existing voicemail (unchanged recording protocol), key 2 dedicated
  spoken service if ASR/TTS configured, 0 main. Without those capabilities the
  existing direct voicemail remains. Key 2 requires the menu was offered.
- /88: original provider recording retained; append explicit 1 plans, 2 lesson,
  4 service, 0 main. Existing payment-hold menu remains unchanged.
- /33 retired old-price lead route -> `/3` for new inquiries under current
  promotion policy; preserve explicit removal and existing pending/paid orders.

Both voice routes issue a short, caller-bound, one-time D1 admission; transfer
uses the existing `/7` WebSocket router and validated provider channel, not a
new extension nor a different public WSS endpoint. The `CallSession` dispatcher
selects `ServiceVoiceSession` before constructing `TutorSession`: no lesson
persona, learner progress records, reservation or paid/free lesson quota.
Maximum 3 minutes and 14 turns, per-call re-entry limit, existing call lease.
Workers AI Whisper transcribes PCM and Google TTS speaks deterministic grounded
answers; unknown questions fall back to service rather than invented facts.
Customer ID and exact callback confirmation are bound to the authenticated call;
CRM cancellation/complaint intake is persisted before optional reason and before
its receipt is spoken. It creates manual review tasks only, never directly
cancels a subscription, purchases, dials, or sends any customer message.

The approved inbound recordings match exact reviewed text and use filenames containing their audio hash. Voice-session PCM is verified against the full SHA-256 before playback. Unknown or changed text falls back to ordinary text/TTS.
No native provider writes or outbound calls are part of this candidate.
