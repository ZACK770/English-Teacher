import type { IVRResponse } from "./pbx";
import { wavToPcm } from "./audio";
import { sha256Hex, type Env } from "./env";
import { noticeFile, type PhoneNotice } from "./phone-notice";
import { HANUKKAH_AD, HANUKKAH_DETAILS, HANUKKAH_INSTALLMENTS, MONTH_AD, MONTH_DETAILS, PROMOTION_SUCCESS, YIDDISH_NOTICE } from "./phone-promotion-copy";

// These exact recordings are staged for the owner's listening review only.
// Keep this gate false and the PR unmerged/unpublished until explicit approval
// of the matching review hashes. Voice sessions use a separate exact map.
export const FAQ_DRAFT_RECORDINGS_ENABLED = false;
const faqDraftRecordings = new Map<string, string>([
  ["לפרטים נוספים על החבילות והתנאים הקישו שבע.", "faq-sales-prompt.wav"],
  ["למידע על המסלולים ותכולתם הקישו אחת. על התשלום והחידוש הקישו שתיים. לבירור וביטול מנוי, או לשירות לקוחות, הקישו שלוש. לחזרה לתפריט החבילות הקישו אפס.", "faq-menu.wav"],
  ["לחזרה לתפריט המידע הקישו אפס. לשירות לקוחות הקישו תשע.", "faq-return.wav"],
  ["מנוי חודשי מתחדש אוטומטית בכל חודש באשראי, וניתן לבטל בכל עת. מסלול שמשולם מראש אינו מנוי חודשי מתחדש. בעת ההצטרפות יושמעו המחיר המדויק והתנאים לאישורכם לפני תשלום מאובטח.", "faq-renewal.wav"],
  ["לבירור או לבקשת ביטול מנוי אפשר לפנות לשירות הלקוחות. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.", "faq-service.wav"],
  ["לבירור או לבקשת ביטול מנוי אפשר לפנות לשירות הלקוחות. בתפריט החבילות הראשוני ניתן גם להקיש שמונה, ואז שלוש לביטול, ולשמוע את פרטי הביטול לפני אישור מפורש. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.", "faq-service-single.wav"],
  ["לשאלה בקול עם נציג המידע הממוחשב הקישו ארבע.", "faq-voice-prompt.wav"],
  ["להשארת הודעה קולית רגילה הקישו אחת. לשאלה בקול או להשארת בקשת שירות לנציג המידע הממוחשב הקישו שתיים. לחזרה לתפריט הראשי הקישו אפס.", "service-menu.wav"],
]);
export function faqDraftRecordingForText(text: string): string | undefined {
  return faqDraftRecordings.get(text.trim());
}

type VoiceDraftRecording = { file: string; sha256: string };
const serviceVoiceDraftRecordings = new Map<string, VoiceDraftRecording>([
  ["מנוי חודשי מתחדש אוטומטית בכל חודש באשראי, וניתן לבטל בכל עת. מסלול שמשולם מראש אינו מנוי חודשי מתחדש. בעת ההצטרפות יושמעו המחיר המדויק והתנאים לאישורכם לפני תשלום מאובטח.", { file: "faq-renewal.wav", sha256: "d20e3e9fe749c2fab3eac46d193ff00c15a10b41c274399c3c3064b93b815081" }],
  ["לבירור או לבקשת ביטול מנוי אפשר לפנות לשירות הלקוחות. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.", { file: "faq-service.wav", sha256: "346a2e1528ef26af34610d746c625ccf519a2edbc2f59cdbd50a9592cf3f25fa" }],
  ["לבירור או לבקשת ביטול מנוי אפשר לפנות לשירות הלקוחות. בתפריט החבילות הראשוני ניתן גם להקיש שמונה, ואז שלוש לביטול, ולשמוע את פרטי הביטול לפני אישור מפורש. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.", { file: "faq-service-single.wav", sha256: "b8e9e2d575626063cfd86555da92e537343f9719edb426772d052c21451e35a7" }],
  ["שלום, כאן נציג המידע של ספיקול. אפשר לשאול אותי בקול על המנויים, המחיר, דקות השיחה והתשלום. אם רוצים לחזור לתפריט החבילות, פשוט אומרים חזרה לתפריט.", { file: "faq-voice-intro.wav", sha256: "e2a91ff7ab0de1a248c9730183218788d68361bf1cd354ca09bb7347c2732271" }],
  ["שלום, כאן נציג המידע הממוחשב של ספיקול. אפשר לשאול שאלה או להשאיר בקשת שירות, תלונה או בקשת ביטול. בקשה שנקלטה תועבר לטיפול; היא לא אישור לביטול. לחזרה לתפריט, אמרו חזרה לתפריט.", { file: "service-voice-intro.wav", sha256: "dfe248ba7d3e8180a83190362d4bbe0e26b58e9d3612c4ca09946eb065669a09" }],
  ["בקשת הביטול נקלטה לטיפול. המנוי עדיין לא בוטל. אם תרצו, אפשר לספר לי את הסיבה, או לומר לא.", { file: "service-cancel-receipt.wav", sha256: "151c22cabbf515c3e6192808f1c42c419e7bc065e0332c808392a6129b1b1c4e" }],
  ["הבקשה לחזרה נרשמה לצוות השירות. אין לי מועד חזרה מאומת.", { file: "service-callback-receipt.wav", sha256: "dd0aa93648e640901e2ec5b01c4f3b89328abcd389713379eeac9691b4515f9f" }],
  ["התלונה נקלטה לטיפול. אפשר לספר לי בקצרה מה קרה, או לומר שאין צורך.", { file: "service-complaint-receipt.wav", sha256: "5dd243678944edf9eb635b06a4f3958a2b3b43a09a83e436a9d3d22ae4ec264e" }],
  ["בקשת השירות נקלטה לטיפול. אפשר לפרט מה נדרש, או לומר שאין צורך.", { file: "service-request-receipt.wav", sha256: "0189450ce0c61ab053c188255d0af6e1a5bc8efed339d0340da8e8b7fb2fc673" }],
]);
export function serviceVoiceDraftRecordingForText(text: string): VoiceDraftRecording | undefined {
  return serviceVoiceDraftRecordings.get(text.trim());
}

// Only the already-persisted, appropriate service receipt/answer is chosen by
// the caller. A text match does not itself save a request or approve a refund.
// The asset is local; the exact owner-review WAV hash must match even after
// authorization, otherwise the voice session continues via ordinary TTS.
export async function approvedServiceVoiceRecording(text: string, env: Env): Promise<Uint8Array | null> {
  if (!FAQ_DRAFT_RECORDINGS_ENABLED) return null;
  const clip = serviceVoiceDraftRecordingForText(text);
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

export function withRecordedAudio(result: IVRResponse, publicBaseUrl?: string): IVRResponse {
  if (!publicBaseUrl || !Array.isArray(result.files)) return result;
  const base = publicBaseUrl.replace(/\/$/, "");
  result.files = result.files.map((file: { text?: string }) => {
    const name = file.text && (recordings.get(file.text.trim()) ??
      (FAQ_DRAFT_RECORDINGS_ENABLED ? faqDraftRecordingForText(file.text) : undefined));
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
