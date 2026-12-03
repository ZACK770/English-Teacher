import type { IVRResponse } from "./pbx";
import { noticeFile, type PhoneNotice } from "./phone-notice";
import { HANUKKAH_AD, HANUKKAH_DETAILS, HANUKKAH_INSTALLMENTS, MONTH_AD, MONTH_DETAILS, PROMOTION_SUCCESS, YIDDISH_NOTICE } from "./phone-promotion-copy";

// These exact recordings are staged for the owner's listening review only.
// Keep this gate false and the PR unmerged/unpublished until explicit approval
// of the matching review hashes. Dynamic voice-session receipts are assets only.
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
