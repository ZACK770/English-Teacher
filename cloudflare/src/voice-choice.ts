import type { SchoolBlue } from "./school-blue";

type Voice = SchoolBlue["blueVoice"];
type Choice = Voice | "toggle" | "ask";

// Match complete commands, not learner identity, quoted vocabulary or an
// exercise that happens to include the word "female" or "male".
export function teacherVoiceChoice(text: string): Choice | undefined {
  if (text.length > 180) return;
  const s = text.normalize("NFKC").toLowerCase().replace(/\p{M}/gu, "").replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    .replace(/^(?:בבקשה|please) /, "").replace(/ (?:בבקשה|please|תודה|thanks)$/, "");
  if (/(?:^| )(?:אל|לא|בלי|אין|שלא|never|not|no|dont|stop|cant|wouldnt|wont|instead|except)(?: |$)/.test(s)) return;

  const heRequest = s.replace(/^(?:אשכרה|נו|רגע|טוב|יאללה) /, "").replace(/^(?:יש אפשרות|אפשר|אתה יכול|את יכולה|תוכל|תוכלי|(?:אני )?(?:רוצה|מעדיפה|מעדיף|אשמח|הייתי רוצה)) (?:בבקשה )?/, "");
  if (/^(?:יש (?:לך |לכם )?(?:עוד קול|קול נוסף|קולות נוספים)|איזה קולות יש (?:לך|לכם))$/.test(s)) return "ask";
  const requested = heRequest.replace(/^(?:תביאו?|תביאי|תנו|תני|תן|תשים|תשימי|להביא|לקבל|לשמוע)(?: לי)? /,"");
  if (/^(?:(?:מישהו אחר|מישהי אחרת|מורה אחר|מורה אחרת) )?קול (?:אחר|שונה)$/.test(requested)) return "toggle";
  if (/^(?:מישהו אחר|מישהי אחרת|מורה אחר|מורה אחרת)$/.test(requested) && requested !== s) return "ask";
  if (requested !== s && /^(?:מישהי|בת|אישה|מורה אישה|קול נשי|נועה|נעה)$/.test(requested)) return "noa";
  if (requested !== s && /^(?:בן|גבר|מורה גבר|קול גברי|דניאל)$/.test(requested)) return "daniel";
  const change = /^(?:החלף|החליפי|להחליף|לשנות|לעבור|תעביר[וי]?|תחליפ[וי]|תחליף|תשנה|תשני|תשנו|תעבור|תעברי)(?: לי| אותי)? /;
  const talk = /^(?:לדבר|לתרגל|ללמוד|לשוחח) עם /;
  if (change.test(heRequest) && /^(?:את )?ה?קול(?: שלך)?$/.test(heRequest.replace(change, ""))) return "toggle";
  const he = heRequest.replace(change, "").replace(talk, "")
    .replace(/^(?:תן|תני|שים|שימי|לשמוע|לדבר|תדבר[וי]?|דבר[וי]?)(?: לי)? /, "")
    .replace(/^(?:את )?(?:ה?קול|ה?מורה)(?: שלך)? ל/, "")
    .replace(/^(?:את )?[בל]?ה?(?:קול|מורה) (?:של )?/, "");
  if (he !== s && (/קול|מורה/.test(s) || change.test(heRequest) || talk.test(heRequest))) {
    if (/^ל?(?:אישה|אשה|בת|נשי|נקבה|נקבי|נועה|נעה)$/.test(he)) return "noa";
    if (/^ל?(?:גבר|איש|בן|גברי|זכר|זכרי|דניאל)$/.test(he)) return "daniel";
    if (/^(?:אחר|שונה)$/.test(he) && /קול/.test(s)) return "toggle";
  }
  if (heRequest !== s && /^(?:את )?נו?עה$/.test(heRequest)) return "noa";
  if (heRequest !== s && /^(?:את )?דניאל$/.test(heRequest)) return "daniel";

  const enRequest = s.replace(/^(?:(?:can|could|would|will) you |(?:can|could|may) i (?:have|get|speak to|talk to) |i (?:want|prefer|would like)(?: to)? |id like(?: to)? )/, "")
    .replace(/^please /, "");
  if (/^(?:switch|change|swap) (?:your |the )?(?:teacher |tutor )?voices?$/.test(enRequest)) return "toggle";
  const en = enRequest.replace(/^(?:switch|change|swap|use|give me|speak (?:in|with|to)|talk (?:in|with|to)|hear|have|get)(?: (?:the|your) (?:teacher |tutor )?voice)?(?: to)? /, "")
    .replace(/^(?:a|the) /, "");
  if (/^(?:female|feminine|womans?|girl|noa) (?:teacher|tutor|voice)$/.test(en)) return "noa";
  if (/^(?:male|masculine|mans?|boy|daniel) (?:teacher|tutor|voice)$/.test(en)) return "daniel";
  if (/^(?:different|another|other) voice$/.test(en)) return "toggle";
  if (/^(?:switch|change|swap) /.test(enRequest) || /(?:speak|talk) (?:to|with) /.test(s)) {
    if (/^(?:female|woman|girl|noa)$/.test(en)) return "noa";
    if (/^(?:male|man|boy|daniel)$/.test(en)) return "daniel";
  }
}

export const VOICE_CLARIFICATION = "להחליף את קול המורה? אפשר לומר נועה, דניאל, או פשוט קול אחר.";
export const OFFER_NOA = "נוח לך יותר לתרגל עם נועה, המורה לאנגלית? אפשר להגיד כן או לא.";
export function offerAnswer(text:string):"yes"|"no"|undefined {
  const answer=text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}]+/gu," ").trim();
  if (/^(?:כן|כן בטח|כן בבקשה|אשמח|בטח|בשמחה|yes|yes please|sure)$/.test(answer))return "yes";
  if (/^(?:לא|לא תודה|לא צריך|no|no thanks)$/.test(answer))return "no";
}
const sample = { he: "איך נשמע הקול הזה? נמשיך בשיעור?", en: "How does this voice sound? Shall we continue?" };
const unavailable = { he: "כרגע אין אפשרות להחליף קול. נמשיך בשיעור?", en: "I can't switch voices right now. Shall we continue?" };

export function teacherVoiceReply(text: string, blue?: SchoolBlue): string | undefined {
  const choice = teacherVoiceChoice(text);
  if (!choice) return;
  const lang = /[א-ת]/.test(text) ? "he" : "en";
  if (!blue || blue.failed) return unavailable[lang];
  if (choice==="ask") return VOICE_CLARIFICATION;
  blue.blueVoice = choice === "toggle" ? (blue.blueVoice === "noa" ? "daniel" : "noa") : choice;
  blue.chosen=true;
  blue.onChoice?.(blue.blueVoice);
  return sample[lang];
}

export function failedVoiceReply(text: string) {
  if(text===OFFER_NOA)return "נמשיך בשיעור?";
  return text === sample.he ? unavailable.he : text === sample.en ? unavailable.en : text;
}

// Only change the two application-authored self-reference rules. In
// particular, never change instructions about how to address the caller.
export function teacherVoicePersona(text: string, voice: Voice) {
  const self = voice === "noa" ? "feminine" : "masculine";
  const example = voice === "noa" ? "אני יודעת, אני שמחה, אני יכולה" : "אני יודע, אני שמח, אני יכול";
  return text.replace(/refer to yourself in (?:feminine|masculine) Hebrew forms\./g, "refer to yourself in " + self + " Hebrew forms.")
    .replace(/The tutor speaks about themself in (?:feminine|masculine) Hebrew \([^)]*\)/g,
      "The tutor speaks about themself in " + self + " Hebrew (" + example + ")");
}
