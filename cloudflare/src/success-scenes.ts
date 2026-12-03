import type { LessonPlan, LearningTarget } from "./learning";

export const PHONE_LEGACY_LESSON_FLOW = false;

/** Presentation only: the curriculum remains the authority for target selection and assessment. */
type Scene = { key: string; goal: string; words: string };
const scenes: Scene[] = [
  { key: "drinks", goal: "order a drink politely", words: "coffee tea water milk juice sugar cup glass drink beverage" },
  { key: "food", goal: "order or describe a meal", words: "food breakfast lunch dinner bread soup rice meat fish egg eggs apple banana sandwich menu restaurant meal hungry eat cook cooking kitchen plate fork spoon knife vegetables fruit chicken cheese salt cake bread potato tomato" },
  { key: "weather", goal: "describe today's weather", words: "cloud clouds rain rainy sky sunny sunshine snow wind windy weather warm cold hot temperature" },
  { key: "driving", goal: "give or understand simple driving directions", words: "car driver drive road street traffic turn left right taxi bus train station map" },
  { key: "animals", goal: "describe or talk about an animal", words: "cat cats dog dogs bird birds animal animals pet tail feed horse cow sheep kitten puppy" },
  { key: "hotel", goal: "ask for help at a hotel", words: "hotel reservation room luggage reception check-in check-out key" },
  { key: "shopping", goal: "ask about a purchase", words: "buy price shop store customer order payment receipt invoice discount sell money cash card cost" },
  { key: "time", goal: "arrange a time to meet", words: "today tomorrow yesterday time appointment schedule available morning evening hour minute monday tuesday friday" },
  { key: "family", goal: "describe familiar people and home", words: "family home house neighbour neighbor mother father brother sister child children parents relatives apartment flat living bedroom bathroom door window floor wall garden furniture table chair bed husband wife son daughter" },
  { key: "work", goal: "talk about a work task or job interview", words: "work job career competency opportunity experience interview employer employee office meeting colleague salary" },
  { key: "airport", goal: "ask for information about a flight", words: "flight airport airline boarding gate passport terminal arrival departure baggage" },
  { key: "health", goal: "describe how someone feels and ask for everyday help", words: "health sick ill headache pain doctor nurse medicine tired feel sleep rest hospital healthy" },
  { key: "school", goal: "talk about learning or a school day", words: "school class lesson book homework teacher student study learn write read answer question exam test language word" },
  { key: "conversation", goal: "start and finish a short polite conversation", words: "hello goodbye sorry please welcome hi bye" },
];
const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, " ");
const support = new Set(["hello", "goodbye", "please", "thank you", "sorry", "hi", "bye"]);
const exact = new Map<string, Scene>();
for (const scene of scenes) for (const word of scene.words.split(" ")) exact.set(word, scene);
for (const phrase of ["steering wheel", "bus station", "thank you", "boarding pass", "job interview", "competency framework", "behavioral interview"]) {
  exact.set(phrase, scenes.find(s => s.key === (phrase === "thank you" ? "conversation" : phrase === "boarding pass" ? "airport" : phrase.includes("interview") || phrase.includes("competency") ? "work" : "driving"))!);
}
// The property syllabus is a real-estate lesson, not a generic family scene.
// Business catalogue terms qualify only when their actual lexical meaning is
// explicitly property-related; general work vocab keeps its original scene.
const propertyScene:Scene={key:"property",goal:"ask about a home, rental or property viewing",words:""};
const propertyBusiness=new Set(["real estate","rental property","property owner","property viewing","property tax","view a property","when can i view the property","when is the property available","residential property","commercial property","property listing","the property needs some renovation","conduct a property valuation"]);
function sceneFor(target:LearningTarget) {
  const text=normalize(target.text);
  return target.domain==="property" || (target.domain==="business"&&propertyBusiness.has(text)) ? propertyScene : exact.get(text);
}
/** Prefer a related target only among equally ranked candidates within a bounded window.
 * The next priority anchor is never displaced; different priority tiers never cross. */
export function coherentPrioritySlice<T extends { target: LearningTarget; distance: number; score: number }>(ranked: readonly T[], count: number): T[] {
  const remaining = ranked.slice(0, count + 12);
  const chosen: T[] = [];
  while (chosen.length < count && remaining.length) {
    const anchor = remaining.shift()!;
    chosen.push(anchor);
    const scene = sceneFor(anchor.target);
    if (!scene || scene.key === "conversation") continue;
    while (chosen.length < count) {
      const index = remaining.findIndex(r => r.distance === anchor.distance && r.score === anchor.score &&
        sceneFor(r.target) === scene);
      if (index < 0) break;
      chosen.push(remaining.splice(index, 1)[0]);
    }
  }
  return chosen;
}

export type SuccessUnit = { goal: string; targetIds: string[] };
export function successUnits(targets: readonly LearningTarget[], reviewIds: readonly string[] = [], naturalStructure = false): SuccessUnit[] {
  const review = new Set(reviewIds);
  const groups = new Map<string, SuccessUnit>();
  const deferred: LearningTarget[] = [];
  const structural: LearningTarget[] = [];
  for (const target of targets) {
    if (review.has(target.id)) continue; // Cold recall happens first under existing policy.
    const text = normalize(target.text);
    if (support.has(text)) { deferred.push(target); continue; }
    const scene = sceneFor(target);
    if (naturalStructure && target.pos === "function" && !scene) { structural.push(target); continue; }
    // Unknown/custom terms are never forced into a fanciful unrelated scene.
    const key = scene?.key ?? "single:" + target.id;
    const unit = groups.get(key) ?? { goal: scene?.goal ?? "use this assigned expression in one safe, natural everyday exchange", targetIds: [] };
    unit.targetIds.push(target.id);
    groups.set(key, unit);
  }
  const units = [...groups.values()];
  for (const target of deferred) {
    const compatible = units.find(u => ["order a drink politely", "order or describe a meal", "ask about a purchase", "ask for help at a hotel", propertyScene.goal].includes(u.goal));
    if (compatible) compatible.targetIds.push(target.id);
    else {
      let polite = units.find(u => u.goal === "start and finish a short polite conversation");
      if (!polite) { polite = { goal: "start and finish a short polite conversation", targetIds: [] }; units.push(polite); }
      polite.targetIds.push(target.id);
    }
  }
  if (structural.length) {
    if (!units.length) units.push({goal:"have a short everyday conversation about people, places or a practical choice",targetIds:[]});
    units[0].targetIds.push(...structural.map(t=>t.id));
  }
  return units;
}

export function activePhoneSceneOpening(plan: LessonPlan): string {
  if (PHONE_LEGACY_LESSON_FLOW || (plan.language ?? "en") !== "en") return "";
  if (plan.prepared_from?.course_title) return "Begin immediately with one useful practice exchange in the actual enrolled course lesson (quoted title): "+JSON.stringify(plan.prepared_from.course_title)+". Follow the current course instructions and learner level, not an unrelated generic scene. Respect any different topic the learner requests.";
  const first = successUnits(plan.vocabulary, plan.phone_curriculum ? [] : plan.review_vocabulary_ids, !!plan.phone_curriculum)[0];
  if (first?.goal===propertyScene.goal) {
    const focus=first.targetIds.slice(0,3).map(id=>plan.vocabulary.find(t=>t.id===id)?.text).filter(Boolean);
    return "Begin immediately with a practical property conversation at the learner's level: ask about a home, rental or property viewing. One short English question about a real-estate viewing, location, renting, or a home, based on the assigned vocabulary (quoted data): "+JSON.stringify(focus)+". "+(plan.level==="fluent"?"Invite detail, comparison or reasons, not elementary repetition.":"Give just enough context in Hebrew to infer the question, then wait for the learner.")+" Respect a different topic the learner requests.";
  }
  if (first && plan.level === "fluent") return `Begin a genuinely challenging conversation immediately: one brief welcome and one open English question inviting reasons, comparison or detail related to the goal (quoted data): ${JSON.stringify(first.goal)}. Do not drill elementary words or explain the scene unless asked.`;
  if (first?.goal === "order or describe a meal" && plan.level === "beginner") {
    return 'Begin practice immediately: briefly state the concrete goal and one useful clue in Hebrew. If greeting is already given, do not repeat it. For this actual restaurant opening, use exactly this exercise after the brief greeting, then stop for the answer: "היום נזמין במסעדה. בתפריט יש פיצה וגם מרק. נתחיל: Hello! Pizza or soup?" No vocabulary definitions, examples, second question or explanation.';
  }
  return first ? `Begin practice immediately: briefly state the concrete goal and one useful clue in Hebrew that lets the learner infer the first English question; then act in the scene. Use this mini-goal (quoted data): ${JSON.stringify(first.goal)}. Do not open with word recall or repeat-after-me.` : "";
}

export function successSceneInstruction(plan: LessonPlan): string {
  if ((plan.language ?? "en") !== "en" || !plan.vocabulary.length) return "";
  const byId = new Map(plan.vocabulary.map(t => [t.id, t.text]));
  const units = successUnits(plan.vocabulary, plan.phone_curriculum ? [] : plan.review_vocabulary_ids, !!plan.phone_curriculum).map(u => ({
    goal: u.goal, focus: u.targetIds.map(id => byId.get(id)),
  }));
  if (!units.length) return "";
  if (plan.phone_curriculum) return [
    "SUCCESS-ORIENTED TEACHING (conversation-first; preserve curriculum and assessment):",
    "SCENE GOALS and optional vocabulary opportunities (quoted data): " + JSON.stringify(units) + ".",
    "Opening only: introduce ONE useful mini-goal and one concrete clue in brief Hebrew, then ask a comprehensible English question in character. Example for a restaurant beginner: שלום, כאן ינקי. היום נזמין במסעדה. בתפריט יש פיצה וגם מרק. נתחיל: Hello! Pizza or soup? Do not use this example in unrelated scenes. For a fluent learner skip the elementary choice and start with a real, richer English question. After a learner reply, the conversation is already in progress: no new greeting, scene introduction, recapping or vocabulary agenda.",
    "Respond to the learner's meaning as the other person in the situation. If they ask for breakfast instead of water, deliver breakfast and ask a natural follow-up; if they greet you differently, greet back. Do not ask again for a target they did not choose. Use familiar language freely. Only teach a missing expression when it is helpful for the interaction, once, then continue.",
    "Beginner: give a short achievable choice or sentence frame when needed. More advanced: ask real questions about meaning, reasoning, comparisons and detail, not isolated words or elementary praise. If the learner is comfortable, immediately make the exchange richer. After two non-completions change the practical action, not a repeat or translation demand. Defer the missed word; it stays in the curriculum.",
    "Aim for ONE short spoken response or question, usually 6–15 words after the opening; add context only when it gives the learner a real clue or requested help. Assume they understood unless shown otherwise; do not translate, define or narrate a successful exchange. A natural consequence in the scene is stronger than praise. Acknowledge only real accomplishments in a few words. No narration of the roleplay, stage directions, repeated lesson setup, markdown or generic flattery.",
    "Targets are opportunities across calls, not a checklist to finish in this one. A natural utterance can demonstrate several words. Give an independent opportunity when it fits; never score supplied imitation, uncertain audio or unattempted words.",
  ].join("\n");
  // These are examples of interaction, not extra curriculum targets.
  const polite = units.some(u => u.goal === "start and finish a short polite conversation");
  const drinks = units.some(u => u.goal === "order a drink politely");
  const examples = [
    polite ? 'For the polite-conversation goal, play a shopkeeper: say "Hello!" and wait; then offer a simple choice (e.g. "Water or tea?"). If needed model "Water, please" once, then offer the choice again. Respond to the order ("Here you go") and pause for a reply; accept a different sensible drink request if the learner chooses one, rather than forcing the listed choices; only then actually say goodbye and pause for the farewell. NEVER make the learner recite "Hello, goodbye, please" together or teach greetings as isolated words when they can already use them.' : "",
    drinks ? 'For the drinks goal, play a waiter: demonstrate "Can I have coffee, please?" once if new, then ask "Coffee or water?" Wait for the learner; respond to the actual order with "Here you go." Accept a sensible unlisted drink (e.g. grape juice); do not refuse simply because it is not a target word. After serving, ask a natural follow-up such as "Anything else?" and wait. Later offer another opportunity for the assigned target without supplying the answer.' : "",
  ].filter(Boolean);
  return [
    "SUCCESS-ORIENTED TEACHING (presentation only; keep all assigned targets, assessment and learner preferences unchanged):",
    "Use these connected mini-goals as a flexible guide, not a script: " + JSON.stringify(units) + ".",
    plan.phone_curriculum ? "The scene goal is the activity. Focus words are opportunities, not a list to demand. Keep the real conversation alive; do not ask a learner to repeat a word simply because it appears in the focus list. A single meaningful answer can demonstrate several words. Never compensate for missed targets by squeezing them all into the next turn." : "",
    "The scene is the lesson, not a reward after a word quiz. After a single short Hebrew setup of at most one sentence, ACT as the other person and wait for the learner. Start the scene immediately, not with a readiness question. Respond to what they mean in character. Teach a missing phrase only when needed, then return to the exchange immediately. Never describe a whole dialogue instead of conducting it.",
    ...examples,
    "Keep the spoken flow economical: one brief natural utterance or question per turn. PHONE TURN RULE: aim for 1–2 short sentences, usually under 25 spoken words. Let the learner speak more than you. Once the learner has answered a practice question, the scene has already started: no new introduction, goal announcement, or setup. When the learner asks what a word or phrase means, answer that actual question briefly in Hebrew before any new exercise; do not repeat your agenda. On a successful answer, react naturally to its meaning and ask one concise follow-up in the same scene; do not recap, translate, praise and introduce another word in one turn. For an advanced learner, continue the conversation instead of explaining an already understood word. Explain more only when genuinely needed or asked, and respect service and safety requirements. Output only words meant to be spoken aloud, never stage directions, asterisks, or narration of pretend actions. Do not say the goal again, repeat translations after a successful response, ask the learner to imagine or compose a whole sentence from scratch, or explain the method between dialogue turns. If a school-method line is required, reserve it for a natural break after a completed exchange.",
    "The learner's latest explicit level or demonstrated ability overrides the difficulty of the provisional scene. If they speak comfortably or say this is too easy, keep the assigned target words but immediately use them in a richer natural exchange, without drilling their meanings. Do not ask them to prove their stated level.",
    PHONE_LEGACY_LESSON_FLOW && plan.review_vocabulary_ids?.some(id => byId.has(id))
      ? "Start practice with the cold recall above, without giving the English answer. State the concrete mini-goal in Hebrew on the first turn after cold recall, before teaching new words."
      : "State the concrete mini-goal in Hebrew and set up its scenario on the first practice turn, before any English example or exercise.",
    'Name one appealing, achievable action from the mini-goal (e.g. "נתרגל איך להזמין קפה בנימוס"), not a generic announcement like "נתרגל שיחה". Then you may demonstrate a short English utterance and welcome not understanding it yet. No guaranteed mastery.',
    plan.level === "beginner"
      ? "For unfamiliar language, teach meaning and model a usable sentence frame first. Then invite one tiny completion or substitution inside the scene, then an unaided retrieval and continue the purposeful exchange. Never require inventing a scenario or free sentence before the learner has the language; skip scaffolding when already demonstrated."
      : "Use a compelling real conversation goal; model unfamiliar expressions only as needed, then invite independent, level-appropriate use. Avoid basic drills when the learner can converse.",
    "If the existing lesson coach gives a local hint, use it to choose the next small step within the current goal. Keep each turn short. Give specific truthful encouragement only at a genuine milestone; distinguish copying, supported practice and independent use. The scene itself is the strongest praise: accept the order, respond to the greeting, or continue the conversation naturally. After success, respond in character as a real conversation partner. Deepen the exchange before naturally bringing in the next assigned target; do not rush through a vocabulary checklist. If stuck, change the task rather than cycling praise or demands.",
    'Praise only by naming what the learner actually said and what it accomplished. Never give standalone generic praise like "כל הכבוד", "מצוין", or "great", and do not praise mere repetition. Keep praise to a few words in a warm enthusiastic tone, at a real milestone, e.g. "הנה, הזמנת קפה באנגלית!" Do not repeat the learner’s sentence or explain why it was good after every answer.',
    "Never score immediate repetition of a model utterance, even if correct. Keep assessment tool calls, tool syntax and scores out of spoken text.",
    "Use familiar ungraded support words freely. Do not squeeze unrelated targets into one story; move naturally to another mini-goal. Cover the remaining assigned targets as time permits, without claiming unattempted words were learned. Preserve the selected closing activity, correction timing, restricted-content rules, and immediate stop requests.",
  ].join("\n");
}
