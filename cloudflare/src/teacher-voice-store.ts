import type { Env } from "./env";

type Voice = "noa" | "daniel";

// A phone profile is often a shared bot (e.g. isaac-basic), never a customer
// identity. Keep each choice in the account preferences cleared by CRM reset.
function preference(customerId: string, profileId: string) {
  for (const id of [customerId, profileId]) {
    if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        /^(?:anonymous|anon|guest|private|unknown|shared|default|null|undefined)(?:[-_]|$)/i.test(id) ||
        /^(?:tel[-_])?[0-9_-]{7,15}$/i.test(id)) return;
  }
  return { key: "ivr:preferences:" + customerId, path: '$.teacher_voices."' + profileId + '"' };
}

export async function loadTeacherVoice(db: Env["DB"], customerId: string, profileId: string): Promise<Voice | undefined> {
  const scope = preference(customerId, profileId);
  if (!scope) return;
  try {
    const row = await db.prepare("SELECT json_extract(body, ?) AS voice FROM console_settings WHERE id=?")
      .bind(scope.path, scope.key).first<{ voice: unknown }>();
    if (row?.voice === "noa" || row?.voice === "daniel") return row.voice;
  } catch {
    // A missing or damaged preference must not block a lesson.
    return;
  }
}

export async function saveTeacherVoice(db: Env["DB"], customerId: string, profileId: string, voice: Voice): Promise<void> {
  const scope = preference(customerId, profileId);
  if (!scope || (voice !== "noa" && voice !== "daniel")) return;
  // Atomic path update preserves existing preferences and concurrent profile changes.
  const result = await db.prepare(`INSERT INTO console_settings(id,body) VALUES (?,json_set('{}',?,?))
    ON CONFLICT(id) DO UPDATE SET body=json_set(console_settings.body,?,?)
    WHERE json_type(console_settings.body)='object'
      AND coalesce(json_type(console_settings.body,'$.teacher_voices'),'object')='object'`)
    .bind(scope.key, scope.path, voice, scope.path, voice).run();
  if (result.meta.changes !== 1) throw new Error("teacher_voice_not_saved");
}

// Latest conclusive classifier output only. Never infer this from the teacher.
export async function saveVoiceEstimate(db: Env["DB"], customerId: string, profileId: string, estimate: "male"|"female") {
  const scope = preference(customerId,profileId);
  if (!scope || (estimate !== "male" && estimate !== "female")) return;
  await db.prepare(`INSERT INTO console_settings(id,body) VALUES (?,json_object('voice_estimate',?))
    ON CONFLICT(id) DO UPDATE SET body=json_set(console_settings.body,'$.voice_estimate',?)
    WHERE json_type(console_settings.body)='object'`).bind(scope.key,estimate,estimate).run();
}
