/** Narrow listening/repair signals, never correctness, grading or speech-language inference. */
export type LearnerRepair = "hearing" | "meaning";
export function learnerRepair(text:string):LearnerRepair|undefined {
  if (/(?:לא שמעתי|לא שמענו|מה אמרת|מה אמרתם|אפשר לשמוע שוב|(?:can|could) you (?:say (?:that|it) again|repeat(?: that| it)?)|what did you say|i (?:didn['’]?t|couldn['’]?t) hear)/iu.test(text)) return "hearing";
  if (/(?:לא הבנתי|לא מבינ(?:ה|ים)|לא מבין|מה הכוונה|מה זה אומר|מבלבל(?:ת)? אותי|אני מבולבל(?:ת)?|what do you mean|i (?:don['’]?t|didn['’]?t) understand|i(?: am|'m) confused|this is confusing)|^\s*(?:מה|what|huh)\s*\?\s*$/iu.test(text)) return "meaning";
}

export function repairGuidance(kind:LearnerRepair, fluent:boolean, repeated:boolean):string {
  if (kind==="hearing" && !repeated) return "The learner did not hear. Say only the last short question or key phrase once, more clearly; then wait. Do not repeat the lecture, praise, add new material or demand repetition from the learner.";
  const language=fluent ? "in simple English (brief Hebrew only if requested)" : "in a short, natural Hebrew gloss";
  return repeated
    ? "The earlier clarification did not land. Do not repeat it again. Explain the same meaning differently "+language+" in one short sentence (usually under 12 words); if necessary give one easier concrete clue or choice, then wait. No new lesson, praise, score or request to say the old phrase."
    : "Explain only the exact last misunderstood word or question "+language+" in one short sentence (usually under 12 words); then wait for the answer. Do not echo the original English question, restart the scene, introduce another target, praise or score.";
}

const connectionCheck=/^\s*(?:hello|are you there|can you hear me|הלו|שומע(?:ים|ת)? אותי|אתה שם|את שם|יש מישהו)\s*[?!.]*\s*$/iu;
const shortAck=/^\s*(?:yes|no|yeah|yep|okay|ok|um|uh|hmm|כן|לא|בסדר|אוקיי|אה|הממ)\s*[?!.]*\s*$/iu;
/** A bare acknowledgement following a WH question is not a successful answer.
 * Do not use this for real yes/no questions, greetings, translation prompts or names. */
function finalQuestion(tutor:string):string {
  return tutor.match(/(?:^|[.!?\n])\s*([^.!?\n]+)\?\s*$/u)?.[1]?.trim()??"";
}
export function uncertainOpenAnswer(text:string,tutor:string):"connection"|"ack"|undefined {
  const lastQuestion=finalQuestion(tutor);
  if (!lastQuestion || /(?:איך קוראים|שמך|שם שלך|your name|how old|phone number|מספר טלפון|how do you say|what is the english|איך אומרים|מה המילה|repeat|חזור|לחזור)/iu.test(lastQuestion)) return;
  if (connectionCheck.test(text) && !/(?:hello|hi there|greet|שלום|ברכה)/iu.test(lastQuestion)) return "connection";
  if (shortAck.test(text) && !/,\s*(?:shall|should|do|would|could|can|האם)\s/iu.test(lastQuestion) &&
    /^(?:what|where|when|which|why|how|מה|מי|איפה|היכן|מתי|למה|מדוע|איך|כמה)(?:\s|$)/iu.test(lastQuestion.trim().replace(/^[“"']+/,""))) return "ack";
}

export function uncertainAnswerGuidance(kind:"connection"|"ack",fluent:boolean):string {
  if (kind==="connection") return "The learner is checking the connection, not answering the exercise. Briefly acknowledge that you are here, then ask what they wanted to say or rephrase the last short question. No praise, score, agenda or new exercise.";
  return "The learner's acknowledgement is not a clear answer to the open question. Do not praise it, count it as a success or assume ignorance. Ask one neutral, simpler clarification or give a concrete choice "+(fluent?"in English":"with a tiny Hebrew clue only if needed")+", then wait. No repetition drill.";
}

/** Explicit, in-call learning direction; not a saved preference or general-purpose chat. */
export function requestedPracticeDirection(text:string):"switch"|"named"|undefined {
  const value=text.normalize("NFKC").trim().replace(/[.!?…]+$/u,"").trim();
  if (/^(?:(?:can|could|may) we |(?:i (?:would like|want) to|let['’]?s) )?(?:switch|change) (?:to )?(?:the |a )?(?:different |new |another )?topic$|^(?:(?:can|could|may) we |(?:i (?:would like|want) to|let['’]?s) )?(?:practi[cs]e|learn|try|do) (?:something else|another (?:topic|exercise|example)|a different (?:topic|exercise|example))$|^(?:אפשר|בוא(?:י|ו)?|אני רוצה)?\s*(?:נעבור|לעבור|נחליף|להחליף|נתרגל|לתרגל|נלמד|ללמוד|ננסה|לנסות)?\s*(?:ל?נושא אחר|ל?נושא חדש|משהו אחר|תרגיל אחר|דוגמה אחרת)$/iu.test(value)) return "switch";
  if (/^(?:(?:can|could|may) we|i (?:want|would like) to|let['’]?s) (?:practi[cs]e|learn (?:how to say|the English for|words for|English for)) .{3,90}$/iu.test(value) ||
      /^(?:אפשר|בוא(?:י|ו)?|אני רוצה)\s*(?:לתרגל|נתרגל|ללמוד מילים|נלמד מילים|ללמוד איך אומרים|נלמד איך אומרים)\s+.{3,90}$/u.test(value)) return "named";
}


/** Only common, unmistakable phone-English questions, not a general translator. */
function familiarQuestion(tutor:string):"drink"|"eat"|"destination"|"time"|undefined {
  const question=finalQuestion(tutor).toLowerCase().replace(/[“”"'*]/g,"").trim();
  if (/^what (?:would you like|do you want) to drink$|^מה להזמין לשתייה$/.test(question)) return "drink";
  if (/^what (?:would you like|do you want) to eat$|^מה להזמין לאכול$/.test(question)) return "eat";
  if (/^where (?:would you like|do you want) to go$|^לאן להגיע$/.test(question)) return "destination";
  if (/^what time is it$|^מה השעה$/.test(question)) return "time";
}
export function knownRepairReply(kind:LearnerRepair,repeated:boolean,tutor:string):string|undefined {
  const question=finalQuestion(tutor);
  if (kind==="hearing" && !repeated && question && question.split(/\s+/).length<=12 &&
      !/[/*<>]/.test(question) && !/(?:your name|phone number|how old|your address|איך קוראים|שם שלך|מספר טלפון|בן כמה|בת כמה|כתובת)/iu.test(question)) {
    return question+"?";
  }
  if (kind!=="meaning") return;
  const known=familiarQuestion(tutor);
  const gloss={drink:"מה להזמין לשתייה?",eat:"מה להזמין לאכול?",destination:"לאן להגיע?",time:"מה השעה?"};
  const next={drink:"לשתייה — מים או תה?",eat:"לאכול — לחם או מרק?",destination:"מה היעד שאליו רוצים להגיע?",time:"איזו שעה מופיעה בשעון?"};
  return known ? (repeated?next[known]:gloss[known]) : undefined;
}
export function conciseUncertainReply(kind:"connection"|"ack",fluent:boolean,tutor:string,learner:string):string {
  if (kind==="connection") return fluent?"I'm here. What did you want to say?":"אני כאן. מה רצית לומר?";
  // A bare "no" may deliberately decline an offer; never pressure the learner
  // to repeat the order in that case.
  if (/^\s*(?:no|לא)\s*[?!.]*$/iu.test(learner)) return fluent?"Did you mean you'd rather not?":"התכוונת לוותר על זה?";
  if (fluent) return "Sorry, what did you mean?";
  const known=familiarQuestion(tutor);
  if (known==="drink") return "לשתייה — מים או תה?";
  if (known==="eat") return "לאכול — לחם או מרק?";
  return "לא שמעתי היטב. מה התכוונת לומר?";
}

export function knownDirectionReply(kind:"switch"|"named",learner:string,tutor:string):string|undefined {
  if (kind==="switch") {
    return /(?:train|station|ticket|רכבת|תחנה|כרטיס)/iu.test(tutor)
      ? "נחליף לחנות. Hello! What would you like to buy?"
      : "נחליף לתחנת רכבת. Hello! Where are you going?";
  }
  if (/(?:train ticket|כרטיס רכבת|תחנת רכבת)/iu.test(learner))
    return "בתחנת רכבת. Hello! Where would you like to go?";
  if (/(?:hotel reservation|booking a hotel|הזמנה במלון)/iu.test(learner))
    return "בלובי של מלון. Hello! Do you have a reservation?";
  if (/(?:buying something|shopping in a shop|קנייה בחנות)/iu.test(learner))
    return "בחנות. Hello! What would you like to buy?";
}
export function provisionalGoalReply(learner:string):string|undefined {
  if (/\b(?:improv(?:e|ing)|practi[cs](?:e|ing)|better)\b[^.?!]{0,45}\benglish\b[^.?!]{0,20}\b(?:for|at) work\b/iu.test(learner))
    return "Which situations at work would you like to handle better in English?";
}
function offeredOrderItem(learner:string,tutor:string):string|undefined {
  const answer=learner.normalize("NFKC").trim().toLowerCase().replace(/[.!?…]+$/u,"");
  const question=finalQuestion(tutor).toLowerCase();
  const item=/^(?:i (?:would like|want) |can i have |could i have )?(?:some |a )?(water|tea|coffee|soup|bread)(?:,? please)?$/i.exec(answer)?.[1];
  if (!item || !new RegExp("\\b"+item+"\\b","i").test(question) ||
      !/^(?:would you like|do you want|(?:what would you like|which would you like)|(?:water|tea|coffee|soup|bread) or)/i.test(question)) return;
  return item;
}
export function completedOrderGuidance(learner:string,tutor:string):string|undefined {
  return offeredOrderItem(learner,tutor) ? "The learner clearly ordered the offered item. Show the success in character by acknowledging or completing the order, e.g. ‘Here you go’, not generic praise, translation or rehearsal. Keep one short natural reply; do not invent a mastery score." : undefined;
}
export function completedOrderReply(learner:string,tutor:string):string|undefined {
  const item=offeredOrderItem(learner,tutor);
  // The word was already supplied in the immediately preceding question;
  // this is a successful scene action, not independent recall or mastery.
  return item ? "Here is your "+item+". Anything else?" : undefined;
}
