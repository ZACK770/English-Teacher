import type { IVRResponse } from "./pbx";
import { wavToPcm } from "./audio";
import { sha256Hex, type Env } from "./env";
import { noticeFile, type PhoneNotice } from "./phone-notice";
import { HANUKKAH_AD, HANUKKAH_DETAILS, HANUKKAH_INSTALLMENTS, MONTH_AD, MONTH_DETAILS, PROMOTION_SUCCESS, YIDDISH_NOTICE } from "./phone-promotion-copy";

import menuReview from "../../docs/phone-menu-audio-review-20261203.json";
import review from "../../docs/phone-faq-audio-review-20261203.json";

type ReviewedVoiceRecording = { file: string; sha256: string };
const inboundMenuRecordings = new Map<string, string>();
const inboundVoiceRecordings = new Map<string, ReviewedVoiceRecording>();
for (const [slug, clip] of Object.entries(review)) {
  if (clip.status !== "approved_inbound_service_navigation" || !clip.asr_verified_exact) continue;
  const file = `${slug}-${clip.sha256.slice(0, 12)}.wav`;
  if (clip.ivr_static_map_candidate) inboundMenuRecordings.set(clip.text, file);
  if (clip.voice_session_map_candidate) inboundVoiceRecordings.set(clip.text, {file, sha256:clip.sha256});
}
for (const clip of Object.values(menuReview)) {
  if (clip.asr_verified_exact && clip.ivr_static_map_candidate) inboundMenuRecordings.set(clip.text, clip.file);
}
export function reviewedMenuRecordingForText(text: string): string | undefined {
  return inboundMenuRecordings.get(text.trim());
}
export function reviewedVoiceRecordingForText(text: string): ReviewedVoiceRecording | undefined {
  return inboundVoiceRecordings.get(text.trim());
}

// Only the already-persisted, appropriate service receipt/answer is chosen by
// the caller. A text match does not itself save a request or approve a refund.
// The asset is local; the exact owner-review WAV hash must match even after
// authorization, otherwise the voice session continues via ordinary TTS.
export async function approvedServiceVoiceRecording(text: string, env: Env): Promise<Uint8Array | null> {
  const clip = reviewedVoiceRecordingForText(text);
  if (!clip || !env.ASSETS) return null;
  try {
    const response = await env.ASSETS.fetch(new Request(`https://assets.invalid/brand/phone/${clip.file}`));
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength < 44 || bytes.byteLength > 1024 * 1024 || await sha256Hex(bytes) !== clip.sha256) return null;
    const pcm = wavToPcm(bytes);
    return pcm.byteLength && pcm.byteLength % 2 === 0 ? pcm : null;
  } catch { return null; }
}

const recordings = new Map<string, string>([
  [MONTH_AD, "call-month-ad-isaac-1796040983124.wav"],
  [MONTH_DETAILS, "call-month-details-4f5abbbaf53c.wav"],
  [HANUKKAH_AD, "call-hanukkah-ad-isaac-1796041100394.wav"],
  [HANUKKAH_DETAILS, "call-hanukkah-details-d20f98c99a09.wav"],
  [HANUKKAH_INSTALLMENTS, "call-hanukkah-installments-dcd415ab8652.wav"],
  [PROMOTION_SUCCESS, "call-promotion-success-859f567f1b1f.wav"],
  [YIDDISH_NOTICE, "call-yiddish-notice-6a8a06dc1eae.wav"],
  ["לבחירת מורה הקישו 1. לבחירת סוג השיעור 2. לחבילות ותשלום 3. להשארת הודעה 4. לחזרה 0.", "options-bae4d806ce46.wav"],
  ["לבחירת מורה הקישו 1. לבחירת סוג השיעור 2. לחבילות ותשלום 3. להשארת הודעה 4. לחזרה 0. לשירותים נוספים הקישו 6.", "options_all-975042e435c2.wav"],
  ["להמשך הקורס הקישו 1. לשיחה חופשית הקישו 2. לחזרה הקישו 0.", "school_mode-49941f446a4d.wav"],
  ["אין מורה זמין כרגע. לאפשרויות נוספות הקישו 9. לחזרה הקישו 0.", "school-c5a68023e149.wav"],
  ["לחבילות ותשלום הקישו 1. לשירות לקוחות הקישו 4. לחזרה הקישו 0.", "sales-7014ef55b643.wav"],
  ["השאירו הודעה לאחר הצליל. לסיום הקישו סולמית.", "service-fa198fa4f687.wav"],
  ["הודעתכם נשמרה, תודה. לחזרה הקישו 0. לסיום הקישו 1.", "thanks-4add3a38be81.wav"],
  ["התרגומון אינו זמין כרגע. לשינוי שפה הקישו 9. לחזרה הקישו 0.", "translator-d19792035cb6.wav"],
  ["לאנגלית הקישו 1. לעברית 2. ליידיש 3. לערבית 4. לרוסית 5. לצרפתית 6. לזיהוי אוטומטי ותרגום עברית אנגלית הקישו 7. לחזרה הקישו 0.", "languages-f248a446966e.wav"],
  ["שלום, הגעתם לספיקול. לא ניתן להשתמש בשירות ממספר חסוי. אנא התקשרו ממספר גלוי. תודה.", "hidden_caller-84c1d772f23b.wav"],
]);

export function legacyMenuSourceText(filename:string):string|undefined {
  for(const [text,name] of recordings)if(name===filename)return text;
  return undefined;
}

export function withRecordedAudio(result: IVRResponse, publicBaseUrl?: string, inboundService = false): IVRResponse {
  if (!publicBaseUrl || !Array.isArray(result.files)) return result;
  const base = publicBaseUrl.replace(/\/$/, "");
  result.files = result.files.map((file: { text?: string }) => {
    const name = file.text && ((inboundService ? reviewedMenuRecordingForText(file.text) : undefined) ??
      recordings.get(file.text.trim()));
    return name ? { fileLink: `${base}/brand/phone/${name}`, fileName: name.replace(/\.wav$/, "") } : file;
  });
  return result;
}

export function withFailureRecording(result: IVRResponse, publicBaseUrl?: string, navigation?: string, notice: PhoneNotice = "fault"): IVRResponse {
  if (!publicBaseUrl) return result;
  return { ...result, files: [noticeFile(notice, publicBaseUrl), ...(navigation ? [{ text: navigation }] : [])] };
}

export function recordedHangup(notice: PhoneNotice, publicBaseUrl: string): IVRResponse {
  return [
    { type: "simpleMessage", files: [noticeFile(notice, publicBaseUrl)] },
    { type: "hangup" },
  ];
}
