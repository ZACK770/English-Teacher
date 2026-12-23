// Singular second-person forms. Keep spelling, punctuation, and existing vowel
// marks intact. Avoid ambiguous את (object marker) and רוצה (speaker or caller).
const addressForms = new Map<string, readonly [string, string]>([
  ["לך", ["לְךָ", "לָךְ"]],
  ["שלך", ["שֶׁלְּךָ", "שֶׁלָּךְ"]],
  ["איתך", ["אִיתְּךָ", "אִיתָּךְ"]],
  ["אותך", ["אוֹתְךָ", "אוֹתָךְ"]],
  ["בשבילך", ["בִּשְׁבִילְךָ", "בִּשְׁבִילֵךְ"]],
  ["עבורך", ["עֲבוּרְךָ", "עֲבוּרֵךְ"]],
  ["אצלך", ["אֶצְלְךָ", "אֶצְלֵךְ"]],
  ["לידך", ["לְיָדְךָ", "לְיָדֵךְ"]],
  ["ממך", ["מִמְּךָ", "מִמֵּךְ"]],
  ["שלומך", ["שְׁלוֹמְךָ", "שְׁלוֹמֵךְ"]],
  ["דעתך", ["דַּעְתְּךָ", "דַּעְתֵּךְ"]],
]);

/** Apply only to the final TTS input, never model history or saved transcripts.
 * A conclusive caller estimate is independent of the tutor's chosen voice. */
export function addressSpeech(text: string, gender?: "male" | "female" | "unknown" | null): string {
  // A greeting can cross a streaming chunk boundary. Fix the brand even when
  // it arrives separately, including a model-supplied incorrect initial vowel.
  const greeting = text
    .replace(/(?<![\p{L}\p{M}\p{N}])מ\p{M}*ס\p{M}*פ\p{M}*י\p{M}*ק\p{M}*ו\p{M}*ל\p{M}*(?![\p{L}\p{M}\p{N}])/gu, "מְסְפִיקוֹל")
    .replace(/(אני\s+)י\p{M}*נ\p{M}*ק\p{M}*י\p{M}*(?=[, ]+מְסְפִיקוֹל)/gu, "$1יַנקי");
  if (gender !== "male" && gender !== "female") return greeting;
  return greeting.replace(/"[^"\n]*"|“[^”\n]*”|[\p{L}\p{M}\p{N}_]+/gu, (word: string, index: number) => {
    const prefix = word.startsWith("ו") ? "ו" : "";
    const base = word.slice(prefix.length);
    const forms = addressForms.get(base);
    if (!forms) return word;
    // At a clause boundary לך can mean “go”, e.g. לך הביתה.
    if (base === "לך" && !prefix && /(?:^|[.!?,:;…])\s*$/u.test(greeting.slice(0,index))) return word;
    return prefix + forms[gender === "male" ? 0 : 1];
  });
}
