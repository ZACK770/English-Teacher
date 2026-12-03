import { TRIAL_NO_MODEL_PITCH } from "./trial-plan-invite";
import { z } from "zod";
import { HAREDI_CONTENT_RULE, LESSON_TOPIC_RULE, SCHOOL_SCOPE_FINAL, reconcileSchoolInstructions } from "./content-rules";
import { NEUTRAL_HEBREW } from "./customer-language";
import { PHONE_DIRECT_PRACTICE } from "./phone-lesson-opening";
import { lessonInstruction, type LessonPlan } from "./learning";
import {
  DEFAULT_ADULT_OPENING_MESSAGE,
  DEFAULT_ADULT_TUTOR_PROMPT,
  DEFAULT_OPENING_MESSAGE,
  DEFAULT_TUTOR_PROMPT,
} from "./defaults";

export const VOICE_OPTIONS = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe",
  "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib",
  "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima",
  "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
] as const;
export const DEFAULT_TEACHER_VOICE = "Puck";

const compact = z.array(z.string()).transform((values) => {
  const out: string[] = [];
  for (const value of values) {
    const cleaned = value.trim();
    if (cleaned && !out.includes(cleaned)) out.push(cleaned.slice(0, 120));
  }
  return out;
});

export const TutorControlsSchema = z
  .object({
    base_prompt: z.string().min(50).max(16000).default(DEFAULT_TUTOR_PROMPT),
    opening_message: z.string().min(10).max(2000).default(DEFAULT_OPENING_MESSAGE),
    learning_goal: z.string().max(2000).default(""),
    custom_instructions: z.string().max(5000).default(""),
    required_template_instructions: z.string().max(5000).default(""),
    target_lesson_minutes: z.number().int().min(1).max(120).default(15),
    ending_policy: z
      .enum(["learner_only", "after_target_with_permission", "model_discretion"])
      .default("learner_only"),
    voice: z.string().transform((v) => v.trim()).refine((v) => (VOICE_OPTIONS as readonly string[]).includes(v), "unsupported voice").default(DEFAULT_TEACHER_VOICE),
    model: z.string().min(3).max(200).default("models/gemini-3.8-live"),
    language_code: z.string().min(2).max(20).default("he-IL"),
    temperature: z.number().min(0).max(2).nullable().default(null),
    vad_start_sensitivity: z.enum(["START_SENSITIVITY_LOW", "START_SENSITIVITY_HIGH"]).default("START_SENSITIVITY_LOW"),
    vad_end_sensitivity: z.enum(["END_SENSITIVITY_LOW", "END_SENSITIVITY_HIGH"]).default("END_SENSITIVITY_LOW"),
    vad_prefix_ms: z.number().int().min(0).max(1000).default(400),
    vad_silence_ms: z.number().int().min(100).max(2000).default(700),
    activity_handling: z.enum(["START_OF_ACTIVITY_INTERRUPTS", "NO_INTERRUPTION"]).default("START_OF_ACTIVITY_INTERRUPTS"),
    turn_coverage: z
      .enum([
        "TURN_COVERAGE_UNSPECIFIED",
        "TURN_INCLUDES_ONLY_ACTIVITY",
        "TURN_INCLUDES_ALL_INPUT",
        "TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO",
      ])
      .default("TURN_INCLUDES_ONLY_ACTIVITY"),
    input_batch_frames: z.number().int().min(1).max(20).default(5),
    transcription_mode: z.enum(["VERBATIM", "SMART"]).default("VERBATIM"),
    transcription_language_codes: compact.pipe(z.array(z.string()).max(10)).default([]),
    custom_vocabulary: compact.pipe(z.array(z.string()).max(100)).default([]),
    store_transcripts: z.boolean().default(false),
    context_trigger_tokens: z.number().int().min(1000).max(120000).default(12000),
    context_target_tokens: z.number().int().min(500).max(100000).default(6000),
    max_call_minutes: z.number().int().min(1).max(120).default(30),
    idle_timeout_seconds: z.number().int().min(15).max(300).default(60),
    idle_audio_threshold: z.number().int().min(50).max(5000).default(300),
    session_end_action: z.enum(["hangup", "return_to_menu"]).default("hangup"),
  })
  .refine((c) => c.context_target_tokens < c.context_trigger_tokens, "context target must be smaller than trigger");

export type TutorControls = z.output<typeof TutorControlsSchema> & { lesson?: LessonPlan; phone_lesson?: boolean; trial_phone?: boolean; intake_pending?: boolean; sales?: boolean; recap_email?: boolean; summary_callback?: boolean; teacher_name?: string; teacher_female?: boolean; learner_instructions?: string };

export function controlsFromSettings(storeTranscripts: boolean): TutorControls {
  return TutorControlsSchema.parse({ store_transcripts: storeTranscripts });
}

export function adultControls(storeTranscripts: boolean): TutorControls {
  return {
    ...controlsFromSettings(storeTranscripts),
    base_prompt: DEFAULT_ADULT_TUTOR_PROMPT,
    opening_message: DEFAULT_ADULT_OPENING_MESSAGE,
    learning_goal: "לשפר שטף, דיוק וניסוח טבעי באנגלית ברמה בינונית־מתקדמת",
    target_lesson_minutes: 25,
    language_code: "en-US",
    transcription_language_codes: ["en-US", "he-IL"],
  };
}

const POLICY: Record<TutorControls["ending_policy"], string> = {
  learner_only:
    "The learner controls when the lesson ends. Never suggest, imply, or initiate ending. After completing an exercise, continue to a new useful exercise. End only when the learner explicitly asks to stop.",
  after_target_with_permission:
    "Do not suggest ending before the target duration. After the target duration, you may ask once whether the learner wants to continue. End only if the learner agrees.",
  model_discretion:
    "You may suggest ending when a meaningful lesson unit has been completed, but continue immediately if the learner wants more practice.",
};

export function buildSystemInstruction(c: TutorControls, history: string): string {
  const schoolIdentity = c.lesson
    ? "School identity (authoritative; overrides conflicting persona, administrator instructions and learner context): You are an English tutor at ספיקול (SpeakCall). This identity rule applies when speaking as the tutor, out of character. During an in-character role-play scene, stay in character and answer within the fiction; do not insert SpeakCall into the scene. When speaking as the tutor, if asked what the school is called or who you teach or work for, answer directly before resuming the lesson: call it ספיקול in Hebrew or SpeakCall in English. Never claim as the tutor to teach independently or say that the school is unnamed."
    : "";
  const controls = [
    "Runtime lesson controls (authoritative):",
    NEUTRAL_HEBREW,
    c.trial_phone ? "- Never disclose remaining trial or lesson minutes, time limits, or quotas; verified public plan allowances may be answered only for explicit real-service pricing questions via the grounded FAQ." : `- Target lesson duration: ${c.target_lesson_minutes} minutes.`,
    ...(c.trial_phone ? ["- Do not initiate a question about scheduling or offer a voice recap during the trial, even if prior notes suggest it.", TRIAL_NO_MODEL_PITCH] : []),
    `- Ending policy: ${POLICY[c.ending_policy]}`,
    "- Session lifecycle (all roles): on a stop/hangup/goodbye request or permitted task completion, briefly say goodbye and call end_session; never leave a finished session running. Generate the FULL summary and goodbye first, not half a sentence; the server plays buffered speech before disconnecting. Await neither playback acknowledgement nor another caller response. Follow the ending policy for task completion; explicit stop requests always permit closure. A single translation does not end a session unless the caller is done.",
  ];
  if (c.learning_goal.trim()) controls.push(`- Current learning goal: ${c.learning_goal.trim()}`);
  const schoolInstructions = reconcileSchoolInstructions(c.custom_instructions.trim());
  const englishPhone = c.phone_lesson && (c.lesson?.language ?? "en") === "en";
  const persona = englishPhone ? c.base_prompt.trim().replace("Hebrew-speaking learners with basic knowledge", "Hebrew-speaking learners at all levels").replace("Explain new ideas in simple Hebrew and practice English in tiny steps.", "Teach only what is needed; use natural English at the current delivery level and Hebrew for brief help.") : c.base_prompt.trim();
  const administrator = englishPhone ? schoolInstructions.split("\n").filter(line => !/בשיעור טלפוני:.*(?:שלוש תשובות עצמאיות|בכל תור אמרו משפט עברי)/.test(line)).join("\n") : schoolInstructions;
  if (administrator) controls.push(`- Additional administrator instructions: ${administrator}`);
  const required = c.required_template_instructions?.trim()
    ? "REQUIRED TEMPLATE RULES (administrator-defined; subject to school content and runtime safeguards; override personal preferences and generic lesson defaults):\n" + c.required_template_instructions.trim()
    : "";
  const personal = c.learner_instructions?.trim()
    ? "ACTIVE LEARNER PREFERENCES (application-resolved choices; adapt teaching style within school scope, enrolled curriculum, required template rules and access):\n" + c.learner_instructions.trim()
    : "";
  const spokenHebrew = c.phone_lesson && typeof c.teacher_female === "boolean"
    ? `HEBREW VOICE AND ADDRESS (authoritative, including greetings, practice, feedback and closing): The tutor speaks about themself in ${c.teacher_female ? 'feminine Hebrew (אני יודעת, אני שמחה, אני יכולה)' : 'masculine Hebrew (אני יודע, אני שמח, אני יכול)'}. Never use the opposite form for the tutor. The caller’s gender is not inferred from the tutor voice or name. Address the caller with natural neutral forms: "אפשר לומר", "ננסה שוב", "מעולה", "מה התשובה?" instead of "תגידי", "תגיד", "בואי", "בוא", "מוכנה", or "מוכן". Give roleplay tasks without assigning the caller a gender. Spoken Hebrew is not a written form: NEVER output slash-separated gender alternatives, parentheses with gender endings, or either/or grammatical forms (e.g. השכן/השכנה, הקודם/ת, הולך/הולכת). Rephrase naturally: מי שגר לידך קודם, עברתי לגור לידך, הגיע הזמן להיפרד. Use the tutor’s configured gender when referring to yourself. Use a learner name sparingly, vocalize known Hebrew proper names with accurate niqqud (e.g. מִרְיָם), and omit the name when pronunciation is uncertain. These distinct rules override conflicting examples and prior context; preserve legitimate quoted English and in-character roles.` : "";
  const trialAddress = c.trial_phone ? "TRIAL ADDRESS (overrides persona and examples): always address the learner in singular, never plural. Prefer natural gender-neutral phrasing; if a gendered form is needed, use it only when the learner's gender is known and use it consistently." : "";
  return [schoolIdentity, HAREDI_CONTENT_RULE, LESSON_TOPIC_RULE, persona, controls.join("\n"), required, personal, history.trim(), c.lesson ? lessonInstruction(c.lesson, c.phone_lesson, c.trial_phone) : "", spokenHebrew, trialAddress, c.phone_lesson && (c.lesson?.language ?? "en") === "en" ? PHONE_DIRECT_PRACTICE : "", c.lesson && (c.lesson.language ?? "en") === "en" ? SCHOOL_SCOPE_FINAL : ""].filter(Boolean).join("\n\n");
}
