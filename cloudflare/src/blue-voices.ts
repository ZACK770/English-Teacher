// Shared between the phone worker and CRM. Keep this module free of server configuration.
export const BLUE_VOICES = Object.freeze({
  noa: "נועה",
  daniel: "דניאל",
  adam: "אדם",
  david: "דוד",
  jonathan: "יונתן",
  ethan: "איתן",
  michael: "מיכאל",
  ariel: "אריאל",
  maya: "מאיה",
  shira: "שירה",
  tamar: "תמר",
  sara: "שרה",
  yael: "יעל",
  emma: "אמה",
  lily: "לילי",
} as const);

export type BlueVoice = keyof typeof BLUE_VOICES;

export function isBlueVoice(value: unknown): value is BlueVoice {
  return typeof value === "string" && Object.hasOwn(BLUE_VOICES, value);
}

export function femaleBlueVoice(voice: BlueVoice): boolean {
  return ["noa", "maya", "shira", "tamar", "sara", "yael", "emma", "lily"].includes(voice);
}
