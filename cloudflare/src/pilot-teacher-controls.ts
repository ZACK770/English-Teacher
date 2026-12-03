import { TutorControlsSchema, type TutorControls } from "./controls";
import { DEFAULT_TUTOR_PROMPT } from "./defaults";

// Only approved teacher pedagogy is inherited. Keep the 888 transport,
// model/voice, speed/VAD, coach mode, transcript capture, access and learner
// data isolated. Do not create or synchronize a settings row in either DB.
const PEDAGOGY_KEYS = [
  "base_prompt","opening_message","learning_goal","custom_instructions","required_template_instructions",
  "target_lesson_minutes","ending_policy","custom_vocabulary",
] as const;
const SAFE_PHONE_TEACHER = "You are a warm, respectful English tutor for Hebrew-speaking learners at all levels. Address learners respectfully without assuming age or gender. Teach only what is needed; use natural English at the current delivery level and Hebrew for brief help. Speak slowly and clearly, ask one short question at a time, correct kindly, and adapt to the selected course or free-conversation mode. Never invent learning achievements. Use learning observation tools only for genuine observed progress.";
export type PilotTeacherControlsSource = "production_profile" | "pilot_fallback";
type PilotControlsResult = { controls: TutorControls; source: PilotTeacherControlsSource; reason?: "missing_binding" | "missing_profile" | "invalid_profile" | "database_unavailable" };

export async function loadPilotTeacherControls(productionDb: D1Database | undefined, local: TutorControls): Promise<PilotControlsResult> {
  // The built-in legacy Maya prompt was for an eighth-grade girl and explicitly
  // demanded spoken points. It is not an appropriate fallback for a phone lab.
  const fallback = local.base_prompt === DEFAULT_TUTOR_PROMPT ? { ...local, base_prompt: SAFE_PHONE_TEACHER } : local;
  const failed = (reason: NonNullable<PilotControlsResult["reason"]>): PilotControlsResult => ({controls:fallback,source:"pilot_fallback",reason});
  if (!productionDb) return failed("missing_binding");
  try {
    const row = await productionDb.prepare("SELECT settings_json FROM tutor_profile_settings WHERE profile_id = ?")
      .bind("isaac-basic").first<{settings_json:string}>();
    if (!row) return failed("missing_profile");
    let settings: Record<string,unknown>;
    try { settings = JSON.parse(row.settings_json); } catch { return failed("invalid_profile"); }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return failed("invalid_profile");
    const selected = Object.fromEntries(PEDAGOGY_KEYS.filter(key=>Object.hasOwn(settings,key)).map(key=>[key,settings[key]]));
    // No usable production base means we cannot claim parity with an approved profile.
    if (!Object.hasOwn(selected,"base_prompt")) return failed("invalid_profile");
    const parsed=TutorControlsSchema.safeParse({...fallback,...selected});
    return parsed.success ? {controls:parsed.data,source:"production_profile"} : failed("invalid_profile");
  } catch { return failed("database_unavailable"); }
}
