import type { LessonPlan } from "./learning";

export function trialConversation(level: LessonPlan["level"] | undefined, intakePending = false) {
  return !intakePending && (level === "intermediate" || level === "fluent");
}

export const TRIAL_CONVERSATION = "Lead a structured English conversation in the active lesson's scenario and toward its learning goal, not free chat. Ask one natural, level-appropriate question in English, then listen and follow up on the learner's meaning in English. Do not begin with basic vocabulary, isolated word quizzes or repeat-after-me drills. If the learner does not understand, translate the exact sentence they did not understand into Hebrew, let them answer, then continue the guided exchange in English. Do not translate proactively or require qualifying English answers before speaking English. Follow the lesson's correction policy and assess only actual, independent evidence.";

export const TRIAL_NAME_LEAD_IN = 'Only before asking the unknown learner’s name, say one short motivating line in Hebrew: "עוד רגע מתחילים לדבר אנגלית." Then ask the configured soft, gender-neutral name question once and listen. If you already know the name, skip the line and the name question.';

export const TRIAL_SUMMARY_ON_REQUEST = "Never offer a voice recap during the trial. Only if the caller directly asks for a summary call, call request_summary_callback; only on saved=true confirm briefly, without promising delivery.";

export const TRIAL_WRAP_UP_MS = 35_000;

export const TRIAL_WRAP_UP = "The application is ending this trial. This overrides the normal lesson, intake, coach and closing activity. Do not ask another practice question. Briefly acknowledge one real thing the learner did, if any. In one warm Hebrew sentence invite them to continue with a SpeakCall subscription and say where to find it (speakool.net). Do not ask a question or wait for an answer. Do not mention time, minutes, quotas, scheduling, or a voice recap. Say a complete, brief goodbye. Save the truthful internal lesson summary if not already saved, then call end_session with reason task_completed.";
