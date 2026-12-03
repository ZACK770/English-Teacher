// Learner-facing read-only projection shared by the portal template and Worker.
// A score is evidence in one activity, never a certificate of mastery.
export type RecapStatus = "independent" | "assisted" | "review" | "mentioned" | "not_assessed";
export type RecapWord = {
  id: string;
  text: string;
  meaning_he: string;
  status: RecapStatus;
  assigned: boolean;
};
export type PrepWord = { id: string; text: string; meaning_he: string };
export type LessonRecap = {
  version: 1;
  lesson: { started_at: string; learner_turns: number; tutor_turns: number; topic: string | null };
  words: RecapWord[];
  evidence: { independent: number; assisted: number; review: number; mentioned: number; not_assessed: number };
  prep: { kind: "new_candidates" | "review_fallback" | "none"; items: PrepWord[]; topic: string | null; level: string | null };
};
// "sent" means the email provider accepted the request, not inbox delivery.
export type RecapEmailStatus = "pending" | "sending" | "sent" | "unknown" | "canceled";
export type RecapEmailDeliveryStatus = {
  status: RecapEmailStatus;
  confirmed_at: string;
  attempt_started_at?: string;
  attempt_deadline_at?: string;
  resolved_at?: string;
};
export type LessonRecapResponse = { recap: LessonRecap | null; email_delivery?: RecapEmailDeliveryStatus };

export const recapStatusLabels: Record<RecapStatus,string> = {
  independent: "אמרת בעצמך",
  assisted: "תרגלת עם רמז או עזרה",
  review: "כדאי לתרגל שוב",
  mentioned: "המורה השתמש במילה",
  not_assessed: "לא בדקנו עדיין",
};
