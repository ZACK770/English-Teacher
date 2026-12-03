// Learner-facing read-only projection shared by the portal template and Worker.
// A score is evidence in one activity, never a certificate of mastery.
export type RecapStatus = "independent" | "assisted" | "review" | "learner_used" | "mentioned" | "not_assessed";
export type RecapWord = {
  id: string;
  text: string;
  meaning_he: string;
  status: RecapStatus;
  assigned: boolean;
  usage_en?: string;
  exercise_he?: string;
  observed?: { learner: boolean; teacher: boolean; assessed: boolean };
};
export type PrepWord = { id: string; text: string; meaning_he: string; usage_en?: string; exercise_he?: string };
export type LessonRecap = {
  version: 1;
  lesson: { started_at: string; learner_turns: number; tutor_turns: number; topic: string | null };
  words: RecapWord[];
  evidence: { independent: number; assisted: number; review: number; learner_used: number; mentioned: number; not_assessed: number };
  prep: { kind: "planned" | "new_candidates" | "review_fallback" | "none"; items: PrepWord[]; topic: string | null; level: string | null; theme_he?: string; exercise_he?: string };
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
  learner_used: "השתמשת במילה בשיחה",
  mentioned: "המורה הציג או השתמש במילה",
  not_assessed: "לא בדקנו עדיין",
};

export const RECAP_NO_PREP_COPY = "עוד לא נקבע נושא לשיחה הבאה. בחרו חפץ לידכם ותארו אותו באנגלית במשפט אחד.";
