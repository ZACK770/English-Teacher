import { boundMissingMenuKey, callbackKeyProfile } from "./ivr-missing-key";
import { buyerSalesResponse, finalizeBuyerQuoteAudio } from "./buyer-sales";
import { PRIMARY_MAIN_PROMPT, PERSONAL_OPTIONS_PROMPT, PERSONAL_LEARNING_PARAMS } from "./personal-phone-copy";
import { personalLearningResponse, type NativePersonalStep } from "./personal-phone-preferences";
import { withPublicSalesGoogleAudio,salesAudioLogResult,carryPublicSalesMenu,buyerQuoteName } from "./sales-menu-audio";
import { schoolFaqCatalog, type SchoolFaq } from "./school-faq";
import { salesFaqResponse } from "./ivr-sales-faq";
import { startIntroAvailability, startIntroEnabled } from "./start-intro";
import {canOfferServiceVoice,issueTutorAdmission,issueServiceVoiceAdmission,clearServiceVoiceAdmission,serviceVoiceAvailable,type ServiceVoiceSource} from "./service-voice-admission";
import { PAYMENT_FAILED_MESSAGE } from "../../src/paymentCopy";
import { OWNER_PRIVATE_MENU_PATH, QUOTA_EXTENSION_PATH, isOwnerPrivatePath } from "../../src/pbx-paths";
import { adOpening, adRuntimeContext, PHONE_TUTOR_PITCH, registerPirsumfonEntry, startAdEntry } from "./ad-entry";
import { z } from "zod";
import { BusinessStore } from "./business";
import { contactOptOutConfirmation, suppressVerifiedCaller } from "./contact-suppression";
import { BasicTranslator } from "./basic";
import { callWithLessonSummary, lessonSummaryAudioText, canCallWithLessonSummary, normalizePhone, SPEAKCALL_PHONE } from "./callbacks";
import { type Env, type Settings, HttpError, extensionPath, nowIso, paymentsConfigured, randomHex, secureEqual, sha256Hex, withinBase } from "./env";
import { PaymentStore, paymentResponse, canPurchaseByPhone, SCHOOL_SALES_PACKAGE_IDS } from "./payments";
import { ProgressStore } from "./progress";
import { learnerDisplayName, PlanSchema, TeacherSchema, teachersKind } from "./learner";
import { HIDDEN_CALLER_MESSAGE, visiblePhone } from "./phone";
import { enqueueVoicemail, processVoicemail } from "./voicemails";
import { SERVICE_MESSAGE_ONLY_COPY, SERVICE_MODE_COPY } from "./static-phone-copy";
import { reviewedMenuRecordingForText, withRecordedAudio } from "./phone-audio";
import { pingPirsumfonCaller, pirsumfonWelcome } from "./pirsumfon";
import { dedicatedOfferResponse, enterSalesOffer, salesOfferResponse } from "./sales-offer";
import { isPhonePromotionPackage } from "./sales-offer-product";
import { YIDDISH_NOTICE } from "./phone-promotion-copy";
import type { LessonPlan } from "./learning";
import { activePhoneSceneOpening } from "./success-scenes";
import { TEST_RESET_CODE, TEST_RESET_PHONE, testCallerResetResponse } from "./test-caller-reset";

// Exact static education prompts for privately reviewed narration, never
// advertise a runtime choice when its destination is not currently available.
export const SCHOOL_MODE_WITH_COURSE = "להמשך הקורס המשויך אליכם הקישו אחת. לשיעור אנגלית מותאם הקישו שתיים. לחזרה הקישו אפס.";
export const SCHOOL_MODE_NO_COURSE = "אין כרגע קורס המשויך אליכם. לשיעור אנגלית מותאם הקישו שתיים. לחזרה הקישו אפס.";
export const LANGUAGES_WITHOUT_YIDDISH = "לאנגלית הקישו אחת. לעברית הקישו שתיים. לערבית הקישו ארבע. לרוסית הקישו חמש. לצרפתית הקישו שש. לזיהוי אוטומטי ותרגום בין עברית לאנגלית הקישו שבע. לחזרה הקישו אפס.";
export const TRANSLATOR_UNAVAILABLE = "התרגומון אינו זמין כרגע. לחזרה הקישו אפס.";
export const EDUCATION_NO_TEACHER = "אין מורה זמין כרגע. לחזרה הקישו 0.";
export const DEFAULT_TEACHER_ONLY = "לבחירת המורה ינקי הקישו אחת. לאזור האישי הקישו אפס.";

const text = (fallback: string) => z.string().min(10).max(2000).default(fallback);
export const IVRCopySchema = z.object({
  welcome: text(PRIMARY_MAIN_PROMPT),
  school: text("אין מורה זמין כרגע. לאפשרויות נוספות הקישו 9. לחזרה הקישו 0."),
  translator: text(TRANSLATOR_UNAVAILABLE),
  languages: text("לאנגלית הקישו 1. לעברית 2. ליידיש 3. לערבית 4. לרוסית 5. לצרפתית 6. לזיהוי אוטומטי ותרגום עברית אנגלית הקישו 7. לחזרה הקישו 0."),
  sales: text("לחבילות ותשלום הקישו 1. לשירות לקוחות הקישו 4. לחזרה הקישו 0."),
  service: text("השאירו הודעה לאחר הצליל. לסיום הקישו סולמית."),
  thanks: text("הודעתכם נשמרה, תודה. לחזרה הקישו 0. לסיום הקישו 1."),
  quota: text("וואו, היה כיף! שיעורי הניסיון הסתיימו. כדי להמשיך ללמוד אנגלית כל יום, אפשר להצטרף עכשיו למנוי חודשי. למעבר לתפריט המנויים ולתשלום באשראי, מקישים 1."),
  school_mode: text(SCHOOL_MODE_WITH_COURSE),
  options: text(PERSONAL_OPTIONS_PROMPT),
});
export type IVRCopy = z.output<typeof IVRCopySchema>;
export type IVRResponse = Record<string, any>;

export const menu = (name: string, content: string, keys: string): IVRResponse => ({
  type: "simpleMenu", name, enabledKeys: keys, times: 2, timeout: 7, errorReturn: "ERROR", post: true, files: [{ text: content }],
});
// Technoline applies removeParams to chained callback fields. Removing the
// currently offered field can erase the caller's newly entered DTMF digit.
// Limit this normalization to the new buyer and personal menu journeys; keep
// the existing payment/offer routes and unrelated menu behaviors intact.
function selectableMenuResult(result: IVRResponse): IVRResponse {
  if (result.type !== "simpleMenu" || !Array.isArray(result.removeParams) || typeof result.name !== "string") return result;
  return carryPublicSalesMenu(result, { ...result, removeParams: result.removeParams.filter((name: string) => name !== result.name) });
}
const REMOVE = [...PERSONAL_LEARNING_PARAMS,"isaacServiceMode","isaacMain", "isaacTeacher", "isaacTranslation", "isaacLanguage", "isaacSales", "isaacQuota", "isaacBasicMode", "isaacAdvancedMode", "isaacThanks", "isaacMessage", "FILEID_isaacMessage", "isaacBotChoice", "isaacMode", "isaacOptions"];
export const CH14_OWNER_PHONE = "0527180504";
const CH14_BOT = "voice-navigator";
const CH14_LIVE_PATH = `${OWNER_PRIVATE_MENU_PATH}/5`;
export const isCh14Owner = (phone?: string): boolean => normalizePhone(phone ?? "") === CH14_OWNER_PHONE;
export const isCh14Bot = (botId: string, s?: Settings): boolean => botId === CH14_BOT || (!!s && Object.hasOwn(s.radioStreams, botId));
export const streamTarget = (base: string): IVRResponse => ({ type: "goTo", goTo: extensionPath(base, "/7"), removeParams: REMOVE });

// A quota stop is not proof that trial access expired: a paid customer's
// allowance or a per-call limit can also lead here. Never send callers back
// into an exhausted lesson, or accept a stale key from a different branch.
export const QUOTA_NO_LESSON = "הגישה לשיעור אינה זמינה כרגע. לחבילות הקישו אחת. לשירות הלקוחות הקישו ארבע. לחזרה לתפריט הראשי הקישו אפס.";
export const QUOTA_PAYMENT_BLOCKED = PAYMENT_FAILED_MESSAGE + ". לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס.";
function quotaResponse(p: Record<string, string>, base: string, paymentBlocked: boolean | null = false): IVRResponse {
  const choice = p.isaacQuota;
  if (p.PBXcallStatus === "HANGUP" || choice === "ERROR") return { type: "hangup" };
  const target = choice === "0" ? "" : choice === "4" ? "/4" : choice === "1" && paymentBlocked === false ? "/3" : null;
  if (target !== null) return { type: "goTo", goTo: extensionPath(base, target), removeParams: REMOVE };
  const content = paymentBlocked === null ? "לא ניתן לאמת כרגע את מצב הגישה. לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס." : paymentBlocked ? QUOTA_PAYMENT_BLOCKED : QUOTA_NO_LESSON;
  // Do not remove the DTMF field while the provider is offering it.
  return menu("isaacQuota", content, paymentBlocked === false ? "0,1,4" : "0,4");
}

export function ivrResponse(route: string, p: Record<string, string>, copy: IVRCopy, base: string): IVRResponse {
  const go = (suffix = ""): IVRResponse => ({ type: "goTo", goTo: extensionPath(base, suffix), removeParams: REMOVE });
  if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
  if (route === "quota") return quotaResponse(p, base);
  const routes: Record<string, [string, string, string, Record<string, string>]> = {
    main: ["isaacMain", copy.welcome, "1,2,3,4", { "1": "/1", "2": "/2", "9": "/2", "3": "/3", "4": "/4" }],
    options: ["isaacOptions", PERSONAL_OPTIONS_PROMPT, "0,1,2,3,4,5", { "0": "", "1": "/2/1", "2": "/2/2", "3": "/3", "4": "/4" }],
    school: ["isaacTeacher", copy.school, "0,1,2,3,9", { "0": "", "1": "/7", "2": "/3", "3": "/4", "9": "/2" }],
    translator: ["isaacTranslation", copy.translator, "0,1,2,9", { "0": "", "1": "/2/1", "2": "/1", "9": "/2/9", START: "/2/1" }],
    languages: ["isaacLanguage", copy.languages, "0,1,2,3,4,5,6,7", { "0": "", ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [String(i), "/2/1"])) }],
    sales: ["isaacSales", copy.sales, "0,1", { "0": "", "1": "/4" }],
    mode: ["isaacMode", copy.school_mode, "0,1,2", { "0": "/2", "1": "/1", "2": "/1" }],
    basic: ["isaacBasicMode", copy.school_mode, "0,1,2", { "0": "/1", "1": "/1/1/1", "2": "/1/1/1" }],
    advanced: ["isaacAdvancedMode", copy.school_mode, "0,1,2", { "0": "/1", "1": "/1/2/1", "2": "/1/2/1" }],
  };
  if (route === "service") {
    if (!p.FILEID_isaacMessage && p.isaacMessage === "ERROR") {
      return [{ type: "simpleMessage", files: [{text:"לא הצלחנו לשמור את ההודעה. אפשר להתקשר שוב מאוחר יותר."}] }, {type:"hangup"}];
    }
    if (p.FILEID_isaacMessage || p.isaacMessage) {
      return p.isaacThanks === "0" ? go() : ["1", "ERROR"].includes(p.isaacThanks) ? { type: "hangup" } : menu("isaacThanks", copy.thanks, "0,1");
    }
    return { type: "record", name: "isaacMessage", max: 60, min: 2, confirm: "no", post: true, hangupSave: "yes", maskLog: true, files: [{ text: copy.service }] };
  }
  if (!routes[route]) throw new HttpError(404, "Unknown IVR route");
  const [name, content, keys, targets] = routes[route];
  const choice = p[name];
  if (choice === "ERROR") return { type: "hangup" };
  const response = Object.hasOwn(targets, choice) ? go(targets[choice]) : menu(name, content, keys);
  if (route === "translator" && response.type === "simpleMenu") Object.assign(response, { times: 1, timeout: 2, errorReturn: "START" });
  return response;
}

export async function getCopy(b: BusinessStore): Promise<IVRCopy> {
  return IVRCopySchema.parse((await b.setting("ivr-copy")) ?? {});
}

async function enrolledPhoneCourse(b:BusinessStore,customerId:string,phoneTeachers:ReadonlySet<string>) {
  const courses = Object.fromEntries((await b.list("courses")).filter(c=>c.active&&Array.isArray(c.lessons)).map(c=>[c.id,c]));
  const enrollment=(await b.list("enrollments")).find(e=>{
    const c=courses[e.course_id];
    return e.customer_id===customerId&&e.status==="active"&&c&&
      Number.isInteger(e.lesson_index)&&e.lesson_index>=0&&e.lesson_index<c.lessons.length&&phoneTeachers.has(c.bot_id);
  });
  return enrollment ? courses[enrollment.course_id].bot_id as string : null;
}

export async function phoneSchoolSelection(b: BusinessStore, progress: ProgressStore, customerId: string, selected?: string) {
  const bots = (await progress.listBots()).filter((bot) => bot.enabled && bot.phone_enabled && bot.role === "teacher");
  if (!bots.length) return null;
  const saved = await b.loadContext("preferences:" + customerId);
  const customer = (await b.record("customers", customerId)) ?? {};
  const enrolled = await enrolledPhoneCourse(b,customerId,new Set(bots.map(bot=>bot.id)));
  let mode = saved.school_mode || saved.mode;
  if (!["course", "free"].includes(mode) || (mode === "course" && !enrolled)) mode = enrolled ? "course" : "free";
  const personal = saved.active_teacher ? TeacherSchema.safeParse(await b.record(teachersKind(customerId), saved.active_teacher)) : null;
  const activeBase = personal?.success && bots.some(bot => bot.id === personal.data.base_bot) ? personal.data.base_bot : null;
  // Explicit selection and an assigned course preserve their original semantics;
  // ordinary school entry uses the actual active personal teacher before legacy fallbacks.
  const courseBot = mode === "course" ? enrolled : null;
  const candidates = [selected, courseBot, activeBase, customer.preferred_bot, saved.teacher_bot, saved.selected_bot, "isaac-basic", ...bots.map((bot) => bot.id)];
  const botId = candidates.find((candidate) => bots.some((bot) => bot.id === candidate));
  const teacherFallback = !!saved.active_teacher && !activeBase && !selected && !courseBot;
  return {botId, saved, mode, teacherFallback};
}

export async function startSchool(b: BusinessStore, progress: ProgressStore, s: Settings, callId: string, customerId: string, selected?: string): Promise<IVRResponse> {
  if (await b.schoolPaymentBlocked(customerId)) return { type: "goTo", goTo: extensionPath(s.projectPath, QUOTA_EXTENSION_PATH), removeParams: REMOVE };
  const selection = await phoneSchoolSelection(b, progress, customerId, selected);
  if (!selection) return menu("isaacTeacher", (await getCopy(b)).school, "0,9");
  const {botId, saved, mode, teacherFallback} = selection;
  const campaign = saved.pirsumfon_campaign || saved.ad_campaign;
  const ad = campaign && !PlanSchema.safeParse(saved.plan).success && (await b.loadContext(callId)).entry !== "ad"
    ? { entry: "ad", campaign, ad_new_caller: true, pirsumfon_sales: !!saved.pirsumfon_campaign } : {};
  await b.saveContext(callId, { ...ad, selected_bot: botId, mode, quick_entry: "school", teacher_fallback: teacherFallback });
  if (selected) await b.savePreference(customerId, { selected_bot: selected });
  return streamTarget(s.projectPath);
}

export async function startTranslation(b: BusinessStore, progress: ProgressStore, s: Settings, callId: string, customerId: string, pauseYiddish=false, menuName="isaacTranslation"): Promise<IVRResponse> {
  const bots = (await progress.listBots()).filter((bot) => bot.enabled && bot.phone_enabled && bot.role === "translator");
  if (!bots.length) return menu(menuName, TRANSLATOR_UNAVAILABLE, "0");
  const saved = await b.loadContext("preferences:" + customerId);
  const context = await b.loadContext(callId);
  const target="language" in context ? context.language : saved.language || "";
  const yiddishUnavailable=pauseYiddish && String(target).toLowerCase()==="yiddish";
  await b.saveContext(callId, {
    selected_bot: bots[0].id, mode: "translation", quick_entry: "translation",
    language: yiddishUnavailable ? "" : target,
    translation_yiddish_paused:pauseYiddish, translation_target_was_paused:yiddishUnavailable,
  });
  return streamTarget(s.projectPath);
}

async function chooseTeacher(b: BusinessStore, progress: ProgressStore, s: Settings, p: Record<string, string>, callId: string, customerId: string, other = false) {
  if (!other) return chooseLearnerTeacher(b, progress, s, p, callId, customerId);
  const owner = isCh14Owner(p.PBXphone);
  const context = await b.loadContext(callId);
  const choice = p.isaacBotChoice;
  const selected = context.teacher_choices?.[choice];
  if (selected && (owner || !isCh14Bot(selected, s))) {
    const bot = await progress.getBot(selected);
    if (bot?.enabled && bot.phone_enabled && (other || bot.role === "teacher")) {
      await b.saveContext(callId, { selected_bot: selected });
      await b.savePreference(customerId, { selected_bot: selected });
      return other ? streamTarget(s.projectPath) : startSchool(b, progress, s, callId, customerId, selected);
    }
  }
  if (choice === "0") return { type: "goTo", goTo: extensionPath(s.projectPath, "/2"), removeParams: ["isaacBotChoice", "isaacTeacher"] };
  if (choice === "ERROR") return { type: "hangup" };
  const bots = (await progress.listBots()).filter((bot) => bot.enabled && bot.phone_enabled && (other ? !["teacher", "translator"].includes(bot.role) && (owner || !isCh14Bot(bot.id, s)) : bot.role === "teacher"));
  let offset = Number(context.teacher_offset ?? 0) + (choice === "9" ? 8 : 0);
  if (offset >= bots.length) offset = 0;
  const page = bots.slice(offset, offset + 8);
  const mapping = Object.fromEntries(page.map((bot, i) => [String(i + 1), bot.id]));
  await b.saveContext(callId, { teacher_choices: mapping, teacher_offset: offset });
  let content = "בחרו את המורה המתאים לכם. " + page.map((bot, i) => `ל${bot.label} הקישו ${i + 1}.`).join(" ");
  if (bots.length > 8) content += " למורים נוספים הקישו 9.";
  if (!bots.length) content = "אין מורה זמין כרגע.";
  return menu("isaacBotChoice", content + " לחזרה הקישו 0.", [...Object.keys(mapping), ...(bots.length > 8 ? ["9"] : []), "0"].join(","));
}

async function chooseLearnerTeacher(b: BusinessStore, progress: ProgressStore, s: Settings, p: Record<string, string>, callId: string, customerId: string) {
  const context = await b.loadContext(callId);
  const choice = p.isaacBotChoice;
  const bots = (await progress.listBots()).filter((bot) => bot.enabled && bot.phone_enabled && bot.role === "teacher");
  const fallback = (bots.find((bot) => bot.id === "isaac-basic") ?? bots[0])?.id;
  const own = (await b.list(teachersKind(customerId))).filter((t) => TeacherSchema.safeParse(t).success && bots.some((bot) => bot.id === t.base_bot));
  const selected = context.teacher_choices?.[choice];
  if (selected) {
    const teacher = own.find((t) => t.id === selected);
    const bot = teacher ? teacher.base_bot : selected === "default" ? fallback : null;
    if (bot) {
      const copied = teacher ? Object.fromEntries(["pace", "corrections", "topic", "material_id", "level", "conversation_mode", "learning_load", "correction_policy", "closing_activity"].filter((k) => teacher[k] !== undefined).map((k) => [k, teacher[k]])) : {};
      await b.savePreference(customerId, { ...copied, active_teacher: teacher ? teacher.id : "", selected_bot: bot, mode: "free" });
      return startSchool(b, progress, s, callId, customerId, bot);
    }
  }
  if (choice === "0") return { type: "goTo", goTo: extensionPath(s.projectPath, "/2"), removeParams: ["isaacBotChoice", "isaacTeacher"] };
  if (choice === "ERROR") return { type: "hangup" };
  const options = [...own.map((t) => ({ id: String(t.id), name: String(t.name) })), ...(fallback ? [{ id: "default", name: "ינקי" }] : [])];
  let offset = choice === "9" ? Number(context.teacher_offset ?? 0) + 8 : 0;
  if (offset >= options.length) offset = 0;
  const page = options.slice(offset, offset + 8);
  const more = options.length > 8;
  const mapping = Object.fromEntries(page.map((o, i) => [String(i + 1), o.id]));
  await b.saveContext(callId, { teacher_choices: mapping, teacher_offset: offset });
  if (!page.length) return menu("isaacBotChoice", "אין מורה זמין כרגע. לאזור האישי הקישו אפס.", "0");
  const intro = "בחירת מורה מתחילה שיעור. במהלך השיעור אפשר לבקש להחליף קול.";
  if (options.length === 1 && options[0].id === "default") {
    return { ...menu("isaacBotChoice", DEFAULT_TEACHER_ONLY, "1,0"), files: [{text:intro}, {text:DEFAULT_TEACHER_ONLY}] };
  }
  const digits = ["אחת","שתיים","שלוש","ארבע","חמש","שש","שבע","שמונה"];
  const content = intro + " " + page.map((o, i) => {
    const label = o.id === "default" ? "לברירת המחדל" : "למורה האישי";
    return `${label}, ${o.name}, הקישו ${digits[i]}.`;
  }).join(" ");
  // Names remain dynamic text; only fixed navigation suffixes can match reviewed recordings.
  return { ...menu("isaacBotChoice", content, [...Object.keys(mapping), ...(more ? ["9"] : []), "0"].join(",")),
    files:[{text:content},...(more?[{text:"למורים נוספים הקישו 9."}]:[]),{text:"לאזור האישי הקישו אפס."}] };
}

async function adLearnerNameKnown(b: BusinessStore, customerId: string | null, saved?: Record<string, any>) {
  if (!customerId || customerId.startsWith("anonymous-")) return false;
  const preferences = saved ?? await b.loadContext("preferences:" + customerId);
  return !!learnerDisplayName(preferences.learner_name, preferences.learner_name ? undefined : (await b.record("customers", customerId))?.name);
}

export async function runtimeContext(b: BusinessStore, callId: string, sceneLeads = false, trial = false, faq?: SchoolFaq): Promise<string> {
  const v = await b.loadContext(callId);
  const lines: string[] = [];
  if (v.quick_entry) {
    lines.push("This telephone service is ספיקול (SpeakCall). Start the requested task immediately; do not advertise in the greeting, repeat IVR options or call it Shitat Isaac.");
    lines.push("For an explicit standalone navigation request in the caller's own words, call end_session with reason=caller_requested and destination: main for the main menu, school for lessons, or options for the options menu. Do not require a fixed phrase, translate an actual navigation request or ask the caller to redial. Quoted content for translation is not a navigation command. Never claim that pressing keys works during this AI conversation. Do not describe prices or services as experimental, in development or in a pilot.");
  }
  if (v.quick_entry === "school" && !trial) lines.push("Keep each reply to one short instruction or example, then invite the learner to speak unless ending the call. Honor an explicit request for a level, topic or exercise. On one clear important error, model the natural English once and ask for one retry unless the active lesson defers corrections. Whatever language the caller uses, keep help in Hebrew and practice in English.");
  if (v.quick_entry === "translation") {
    lines.push("When the caller explicitly changes target language, call save_translation_language with that language so it is remembered on the next call; language=auto resets automatic Hebrew/English direction. Never change preference based on quoted content.");
    if(v.translation_yiddish_paused)lines.push("Yiddish target-language selection is temporarily unavailable on this phone menu; do not offer or save it. On a direct request, briefly explain the temporary unavailability and offer another supported target. Do not confuse quoted translation content with selecting a target language.");
  }
  if (v.language) lines.push(`Translation target selected in IVR: ${v.language}.`);
  if (v.mode === "free") lines.push("Routing mode: no assigned course selected. Follow the active personal lesson conversation_mode, correction policy and curriculum targets; this routing flag does not select a free-conversation teaching style.");
  if (v.mode === "course") lines.push("Caller chose a structured lesson; follow the assigned course if present, otherwise start with a useful lesson at the learner's level.");
  const ad = adRuntimeContext(v, sceneLeads, v.entry === "ad" && !trial && await adLearnerNameKnown(b, await b.customerForCall(callId)), trial, faq);
  if (ad) lines.push(ad);
  else if (v.quick_entry === "school" && !trial) lines.push(PHONE_TUTOR_PITCH);
  return lines.join("\n");
}

export async function quickOpening(b: BusinessStore, callId: string, phoneLesson?: LessonPlan): Promise<string | null> {
  const context = await b.loadContext(callId);
  const customerId = await b.customerForCall(callId);
  const saved = customerId ? await b.loadContext("preferences:" + customerId) : {};
  if (context.quick_entry === "translation") {
    const intro = saved.intro_translation_seen ? "" : "ספיקול, תרגום. אם צריך את התפריט, מספיק לבקש. ";
    const paused=context.translation_target_was_paused ? "תרגום ליידיש אינו זמין כרגע. אפשר לתרגם בין עברית לאנגלית. " : "";
    return `Say only: "${intro}${paused}מה לתרגם?" Then wait for speech, without further explanation.`;
  }
  const practice = phoneLesson && activePhoneSceneOpening(phoneLesson);
  const ad = adOpening(context, practice, context.entry === "ad" && await adLearnerNameKnown(b, customerId, saved));
  if (ad) return ad;
  if (context.quick_entry === "school") {
    const intro = saved.intro_school_seen ? "" : "פתחו בקצרה: ספיקול, פשוט לדבר. אם צריך את התפריט, מספיק לבקש. ";
    const fallback = context.teacher_fallback ? "ספרו בקצרה שהמורה האישי לא זמין כרגע ושאפשר להמשיך עם מורה אחר. " : "";
    return intro + fallback + "התחילו מיד בלמידה בספיקול, ללא תפריט, הרשמה או נאום פתיחה. " + (practice || "פתחו בתרגיל אחד או בשאלה שימושית שמתאימה לשיעור הפעיל. אל תשאלו לשם או לרמה; התאימו את הקושי לפי התשובה.");
  }
  return null;
}

export async function markQuickIntro(b: BusinessStore, callId: string, customerId: string) {
  const context = await b.loadContext(callId);
  if (["school", "translation"].includes(context.quick_entry) && !customerId.startsWith("anonymous-")) {
    await b.savePreference(customerId, { ["intro_" + context.quick_entry + "_seen"]: true });
  }
}

export async function narrationForSlot(b: BusinessStore, slot: string, content: string) {
  const bindings = await b.loadContext("audio-bindings");
  const id = bindings[slot];
  if (!id) return null;
  const record = await b.record("narrations", id);
  const audio = await b.getAudio(id);
  if (!record || record.status !== "approved" || record.text !== content || !audio || audio.text_hash !== await sha256Hex(content)) return null;
  return { id, hash: await sha256Hex(audio.wav), wav: audio.wav };
}

async function callbackForm(request: Request): Promise<URLSearchParams> {
  if (request.method !== "POST" || !request.body) return new URLSearchParams();
  const limit = 16384;
  if (Number(request.headers.get("Content-Length")) > limit) throw new HttpError(413, "Callback too large");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        throw new HttpError(413, "Callback too large");
      }
      raw += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  const form = new URLSearchParams(raw + decoder.decode());
  if (form.size > 100) throw new HttpError(400, "Invalid callback");
  return form;
}

export async function handleCallback(request: Request, env: Env, s: Settings, route: string, ctx?: ExecutionContext, googleAudio?:typeof import("./speakcall-google-ivr").googleOnlyIvr): Promise<IVRResponse> {
  const query = new URL(request.url).searchParams;
  const legacy = query.getAll("key");
  const legacyAuth = legacy.length === 1 && secureEqual(legacy[0], s.callbackSecret);
  const bodySecrets = [env.TLIVR_CALLBACK_BODY_SECRET ?? "", env.TLIVR_CALLBACK_BODY_NEXT_SECRET ?? ""];
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const canUseBodyAuth = bodySecrets.some(Boolean) && request.method === "POST" && contentType === "application/x-www-form-urlencoded"
    && legacy.length === 0 && !query.has("callback_key");
  if (!s.projectEnabled || (!legacyAuth && !canUseBodyAuth)) throw new HttpError(401, "Unauthorized");
  const clock = Date.now();
  const form = await callbackForm(request);
  const credentials = form.getAll("callback_key");
  if (canUseBodyAuth && (credentials.length !== 1 || !bodySecrets.some((secret) => secureEqual(credentials[0], secret)))) throw new HttpError(401, "Unauthorized");
  query.delete("key");
  query.delete("callback_key");
  form.delete("key");
  form.delete("callback_key");
  const p = { ...Object.fromEntries(query), ...Object.fromEntries(form) };
  const callId = p.PBXcallId ?? "";
  const system = s.systems.find((x) => x.phone === p.PBXnum);
  if (!callId || callId.length > 200 || !system) throw new HttpError(400, "Unexpected system or call");
  const path = "/" + (p.PBXextensionPath ?? "").replace(/^\/+|\/+$/g, "");
  if (!withinBase(system.base, path)) throw new HttpError(403, "Outside project extension");
  const publicBaseUrl = s.publicBaseUrl || new URL(request.url).origin;
  const configuredPublicBase=s.publicBaseUrl;
  s = { ...s, systemPhone: system.phone, projectPath: system.base, publicBaseUrl };
  const response=await dispatch();
  return googleAudio && system.phone===SPEAKCALL_PHONE
    ? googleAudio(response,env,s,path,!!visiblePhone(p.PBXphone??""))
    : response;
  async function dispatch():Promise<IVRResponse> {
    if (!visiblePhone(p.PBXphone ?? "")) {
      return p.PBXcallStatus === "HANGUP" || p.hiddenCallerEnd
        ? { type: "hangup" }
        : withRecordedAudio({ ...menu("hiddenCallerEnd", HIDDEN_CALLER_MESSAGE, "0"), times: 1, timeout: 1, errorReturn: "END" }, configuredPublicBase);
    }
    // Native owner menu and children require their provider whitelist. This
    // additional authenticated API guard prevents accidental future API routes
    // in that subtree from exposing private functions; never infer owner from a key.
    if (s.systemPhone === SPEAKCALL_PHONE && isOwnerPrivatePath(s.projectPath,path) && !isCh14Owner(p.PBXphone))
      return p.PBXcallStatus === "HANGUP" ? {type:"hangup"} : {type:"goTo",goTo:extensionPath(s.projectPath),removeParams:REMOVE};
    try {
      if (route === "channel14-live") {
        if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
        if (s.systemPhone !== SPEAKCALL_PHONE || s.projectPath !== "/" || path !== CH14_LIVE_PATH)
          throw new HttpError(404, "Unknown extension");
        if (s.radioStreams[CH14_BOT] && s.routerChannel) {
          const bot = await new ProgressStore(env.DB).getBot(CH14_BOT);
          if (bot?.enabled && bot.phone_enabled) {
            await clearServiceVoiceAdmission(env, callId);
            await issueTutorAdmission(env, callId, p.PBXphone);
            await new BusinessStore(env.DB).saveContext(callId, { selected_bot: CH14_BOT });
            return streamTarget(s.projectPath);
          }
        }
        return { type: "goTo", goTo: OWNER_PRIVATE_MENU_PATH, removeParams: REMOVE };
      }
      if (route === "options" && s.systemPhone === SPEAKCALL_PHONE && path === "/2" && visiblePhone(p.PBXphone) === TEST_RESET_PHONE) {
        if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
        if (env.PORTAL_EMAIL && p.isaacOptions === "7") {
          if (query.has(TEST_RESET_CODE) || form.getAll(TEST_RESET_CODE).length > 1 ||
              (p[TEST_RESET_CODE] !== undefined && request.method !== "POST")) throw new HttpError(400, "Invalid callback");
          return await testCallerResetResponse(p, env, callId);
        }
      }
      return await authenticatedCallback(p, env.PUBLIC_BASE_URL ? env : { ...env, PUBLIC_BASE_URL: publicBaseUrl }, s, route, callId, path, clock, request.method, ctx, callbackKeyProfile(query, form));
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) throw error;
      console.warn("Technoline IVR callback failed");
      if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
      if (route === "channel14-live") return { type: "goTo", goTo: OWNER_PRIVATE_MENU_PATH, removeParams: REMOVE };
      if (route === "service" && path === extensionPath(s.projectPath, "/4/2")) return {type:"goTo",goTo:extensionPath(s.projectPath,"/4/1"),removeParams:REMOVE};
      if (route === "service" || path === extensionPath(s.projectPath, "/4")) {
        if (p.isaacServiceMode === "0") return { type:"goTo", goTo:extensionPath(s.projectPath), removeParams:REMOVE };
        // The provider can record the message even if the application's database
        // is unavailable. Never re-enter /4 recursively or open a fresh recording
        // after receiving the provider's completed recording.
        return ivrResponse("service", p, IVRCopySchema.parse({}), s.projectPath);
      }
      return { type: "goTo", goTo: extensionPath(s.projectPath, "/4"), removeParams: REMOVE };
    }
  }
}

async function authenticatedCallback(p: Record<string, string>, env: Env, s: Settings, route: string, callId: string, path: string, clock: number, method: string, ctx?: ExecutionContext, requestKeys?: ReturnType<typeof callbackKeyProfile>): Promise<IVRResponse> {
  const b = new BusinessStore(env.DB);
  if (p.PBXcallStatus === "HANGUP" && s.systemPhone === SPEAKCALL_PHONE) {
    const phone = normalizePhone(p.PBXphone);
    const deliver = async () => {
      const pending = await b.setting("summary-after-help:" + callId);
      if (!phone || !pending || pending.base !== s.projectPath || pending.caller !== await sha256Hex(phone)) return;
      const text = lessonSummaryAudioText(pending.points, pending.learnerTurns);
      // The provider hangup is the end of the entire phone call, unlike the
      // WebSocket closing on transfer. The dialer atomically deduplicates replays.
      await callWithLessonSummary(env, phone, callId, () => new BasicTranslator(env,s).speak(text,"he-IL","Standard-B",false));
      await env.DB.prepare("DELETE FROM console_settings WHERE id=?").bind("summary-after-help:" + callId).run();
    };
    const delivered = deliver().catch(() => console.warn("Deferred lesson summary was not confirmed"));
    if (ctx) ctx.waitUntil(delivered); else await delivered;
  }

  // The public personal menu now advertises key 5. Accept it only after
  // serving that explicit menu to this call, avoiding a stale owner radio key.
  // The old opt-out key 9 remains a non-advertised compatibility choice.
  const personalRoot=route==="options"&&path===extensionPath(s.projectPath,"/2");
  const optionsOptOut=personalRoot && (p.isaacOptions==="9" ||
    p.isaacOptions==="5" && await b.loadContext(callId).then(async context=>context.personal_options_version==="sequential-v2"&&
      context.personal_options_caller===await sha256Hex(visiblePhone(p.PBXphone)??"")));
  // A caller already shown the retired /33 offer can still choose its
  // explicit opt-out key, even if the offer context no longer binds a sale.
  const legacyOfferOptOut = route === "sales" && s.systemPhone === SPEAKCALL_PHONE &&
    path === extensionPath(s.projectPath, "/33") && p.isaacOffer === "9";
  if (route === "opt-out" || optionsOptOut || legacyOfferOptOut) {
    if (p.PBXcallStatus === "HANGUP") return { type: "hangup" };
    const { customer } = await suppressVerifiedCaller(env, p.PBXphone);
    const result = contactOptOutConfirmation();
    if (optionsOptOut && await b.loadContext(callId).then(context => !context.offer_call).catch(() => false)) {
      withRecordedAudio(result[0], s.publicBaseUrl, true);
    }
    await b.save("ivr-events", { call_id: callId, customer_id: customer, route, extension: path,
      input: optionsOptOut ? { isaacOptions: p.isaacOptions } : legacyOfferOptOut ? { isaacOffer: "9" } : {}, action: "contact-opt-out", output: result, finished: false, latency_ms: Date.now() - clock, at: nowIso(), request_method: method }, randomHex(16))
      .catch(() => console.warn("Technoline IVR opt-out event could not be saved"));
    return result;
  }
  const progress = new ProgressStore(env.DB);
  const customerId = await b.identifyCall(p.PBXphone ?? "private", callId, "ivr");
  if (route === "service" && path === extensionPath(s.projectPath, "/4") && p.FILEID_isaacMessage) {
    const id = await enqueueVoicemail(env, s.systemPhone, customerId, p.PBXphone ?? "", p.FILEID_isaacMessage, p.DURATION_isaacMessage);
    if (id && ctx) ctx.waitUntil(processVoicemail(env, id).catch(() => undefined));
  }
  if (s.systems.length > 1) await b.saveContext(callId, { pbx_base: s.projectPath });
  const values: Record<string, unknown> = {};
  const pauseYiddish=env.PHONE_YIDDISH_PAUSED==="on";
  const languages: Record<string, string> = { "1": "English", "2": "Hebrew", ...(pauseYiddish?{}:{"3":"Yiddish"}), "4": "Arabic", "5": "Russian", "6": "French", "7": "" };
  const translatorAvailable=route==="languages" && p.PBXcallStatus!=="HANGUP" &&
    (await progress.listBots()).some(bot=>bot.enabled&&bot.phone_enabled&&bot.role==="translator");
  if (translatorAvailable && Object.hasOwn(languages, p.isaacLanguage)) values.language = languages[p.isaacLanguage];
  const nativePersonalPaths:Record<string,NativePersonalStep> = {
    [extensionPath(s.projectPath,"/2/2")]:"root",
    [extensionPath(s.projectPath,"/2/2/1")]:"level",
    [extensionPath(s.projectPath,"/2/2/2")]:"topic",
    [extensionPath(s.projectPath,"/2/2/3")]:"more",
  };
  const nativeCandidate=route==="mode"?nativePersonalPaths[path]:undefined;
  const nativeEnabled=s.systemPhone===SPEAKCALL_PHONE&&(env.PERSONAL_PREF_NATIVE_STEPS==="on"||
    env.PERSONAL_PREF_NATIVE_STEPS==="owner-qa"&&(isCh14Owner(p.PBXphone)||visiblePhone(p.PBXphone??"")===TEST_RESET_PHONE));
  const nativeStep=nativeEnabled?nativeCandidate:undefined;
  const privateNativeChild=!!nativeCandidate&&nativeCandidate!=="root"&&!nativeEnabled;
  const personalLearning=!!nativeCandidate&&(nativeCandidate==="root"||nativeEnabled);
  const buyerAlternate=route==="sales"&&s.systemPhone===SPEAKCALL_PHONE&&path===extensionPath(s.projectPath,"/3/8");
  const buyerNative=env.BUYER_NATIVE_REENTRY==="on"&&s.systemPhone===SPEAKCALL_PHONE;
  const publicSalesPath=route==="sales"&&(path===extensionPath(s.projectPath,"/3")||buyerAlternate&&buyerNative);
  const modeKey = personalLearning || privateNativeChild ? undefined : ({ basic: "isaacBasicMode", advanced: "isaacAdvancedMode", mode: "isaacMode" } as Record<string, string>)[route];
  const phoneTeachers=new Set(modeKey && p.PBXcallStatus!=="HANGUP"
    ? (await progress.listBots()).filter(bot=>bot.enabled&&bot.phone_enabled&&bot.role==="teacher").map(bot=>bot.id):[]);
  const courseAvailable=!!phoneTeachers.size && !!await enrolledPhoneCourse(b,customerId,phoneTeachers);
  const validMode=!!modeKey && !!phoneTeachers.size && (p[modeKey]==="2" || (p[modeKey]==="1" && courseAvailable));
  if (validMode && modeKey) values.mode=p[modeKey]==="1"?"course":"free";
  if (Object.keys(values).length) {
    await b.saveContext(callId, values);
    await b.savePreference(customerId, values);
  }
  const copy = await getCopy(b);
  if (["main", "school", "sales"].includes(route) &&
    p.PBXcallStatus !== "HANGUP") await enterSalesOffer(b, env, callId, customerId);
  const offerContext = await b.loadContext(callId);
  const completedOfferExit = offerContext.offer_call && ["0", "9", "ERROR"].includes(p.isaacPayExit) &&
    (await new PaymentStore(b).orderForCall(callId))?.state === "paid";
  if (completedOfferExit) {
    await b.saveContext(callId, { offer_call: null });
    offerContext.offer_call = null;
  }
  const offerEntry = route === "main" && !p.isaacMain && offerContext.offer_call;
  const directOffer = env.SALES_OFFER_SKIP_PRACTICE === "1" && ["main", "school"].includes(route) &&
    offerContext.offer_call;
  let result: IVRResponse;
  let serviceVoiceTransfer=false;
  const voice = async (source:ServiceVoiceSource) => {
    const admitted=await issueServiceVoiceAdmission(env,callId,p.PBXphone??"",customerId,s.projectPath,source);
    serviceVoiceTransfer=!!admitted;
    return admitted;
  };
  const offered = offerContext.service_menu_offered;
  // Consume a displayed choice once, including on back, voicemail or exit.
  // A delayed digit from a previous visit must not create another /7 ticket.
  const usedOffer = offered && await env.DB.prepare(`UPDATE console_settings
    SET body=json_remove(body,'$.service_menu_offered')
    WHERE id=? AND json_extract(body,'$.service_menu_offered.expires')=? RETURNING id`)
    .bind("ivr:"+callId,offered.expires).first();
  if (route === "service" && path === extensionPath(s.projectPath, "/4/2")) {
    if (p.PBXcallStatus === "HANGUP") result = { type:"hangup" };
    else {
      const available = !offerContext.service_voice_failed && serviceVoiceAvailable(env);
      const admission = available ? await voice("service") : null;
      result = admission ?? {type:"goTo",goTo:extensionPath(s.projectPath,"/4/1"),removeParams:REMOVE};
    }
  } else if (route === "quota") {
    const needsPaymentCheck = p.PBXcallStatus !== "HANGUP" && !["0", "4", "ERROR"].includes(p.isaacQuota);
    const paymentBlocked = needsPaymentCheck ? await b.schoolPaymentBlocked(customerId).catch(() => null) : false;
    result = quotaResponse(p, s.projectPath, paymentBlocked);
  }
  else if(route==="service" && path===extensionPath(s.projectPath,"/4") && p.PBXcallStatus!=="HANGUP" && !p.FILEID_isaacMessage && !p.isaacMessage && !p.isaacThanks &&
      p.isaacServiceMode!=="1" && (serviceVoiceAvailable(env) || !!p.isaacServiceMode)) {
    const choice=p.isaacServiceMode;
    if(choice==="0") result={type:"goTo",goTo:extensionPath(s.projectPath),removeParams:REMOVE};
    else if(choice==="ERROR") result={type:"hangup"};
    else if(offerContext.service_voice_failed && choice!=="2") result=ivrResponse("service",p,copy,s.projectPath);
    else {
      const phone=visiblePhone(p.PBXphone??"");
      const callerHash=phone ? await sha256Hex(phone) : "";
      const available=!offerContext.service_voice_failed && await canOfferServiceVoice(env,callId,customerId,callerHash);
      const messageOnly=()=>menu("isaacServiceMode",SERVICE_MESSAGE_ONLY_COPY,"0,1");
      if(!available) result=messageOnly();
      else if(choice==="2" && usedOffer && offered.customer===customerId && offered.callerHash===callerHash && offered.expires>Date.now()) {
        const admission=await voice("service");
        result=admission ? {...admission,removeParams:["isaacServiceMode","isaacMessage","isaacThanks"]} : messageOnly();
      } else {
        await b.saveContext(callId,{service_menu_offered:{customer:customerId,callerHash,expires:Date.now()+120000}});
        result=menu("isaacServiceMode",SERVICE_MODE_COPY,"0,1,2");
      }
    }
  } else if (route === "offer-hanukkah" || route === "offer-month") {
    result = await dedicatedOfferResponse(b, env, s.projectPath, p, customerId, route === "offer-month" ? "month" : "hanukkah");
  } else if (route === "sales" || directOffer || completedOfferExit) {
    const context = await b.loadContext("payments:" + callId);
    let ids: string[] = context.package_ids;
    if (!ids) {
      const available = (await b.list("packages")).filter((pkg) => !isPhonePromotionPackage(pkg.id) && pkg.active && canPurchaseByPhone(pkg) && pkg.price_ils > 0 && (pkg.phone_enabled ?? true));
      ids = SCHOOL_SALES_PACKAGE_IDS.every(id => available.some(p => p.id === id))
        ? [...SCHOOL_SALES_PACKAGE_IDS]
        : available.filter(p => p.product === "school").sort((a, b) => a.price_ils - b.price_ils).slice(0, 8).map(pkg => pkg.id);
      await b.saveContext("payments:" + callId, { package_ids: ids });
    }
    const store = new PaymentStore(b);
    const ordinary = (params: Record<string,string>) => paymentResponse(store, env, s.projectPath, params, customerId, ids);
    if(buyerAlternate&&!buyerNative){
      // Emergency navigation rollback must not drop callbacks or hangup
      // accounting for a previously issued, caller-bound payment module.
      const order=await store.orderForCall(callId);
      result=p.PBXcallStatus==="HANGUP"||(order?.customer_id===customerId&&p.isaacPayStatus)
        ? await paymentResponse(store,env,s.projectPath,p,customerId,ids,undefined,true)
        : {type:"goTo",goTo:extensionPath(s.projectPath,"/3"),removeParams:REMOVE};
    }else result = await salesOfferResponse(b, env, s.projectPath, p, customerId)
      ?? (route === "sales" && path === extensionPath(s.projectPath,"/33") && p.PBXcallStatus !== "HANGUP" &&
          (s.systemPhone===SPEAKCALL_PHONE || await startIntroEnabled(b.db).catch(()=>true)) && !await store.orderForCall(callId)
        ? {type:"goTo",goTo:extensionPath(s.projectPath,"/3"),removeParams:["isaacOffer","isaacOfferUnavailable","isaacPayConfirm","isaacPayExit"]}
        : publicSalesPath
        ? (s.systemPhone===SPEAKCALL_PHONE || buyerAlternate || context.buyer_sales || await startIntroEnabled(b.db))
          ? await buyerSalesResponse(store,env,s.projectPath,p,customerId,async()=>{
            const intro=await startIntroAvailability(b.db,customerId).catch(()=>({available:false,remaining:0}));
            return schoolFaqCatalog(await b.list("packages").catch(()=>[]),paymentsConfigured(env),intro.available);
          },serviceVoiceAvailable(env)?()=>voice("sales"):undefined,buyerNative?path:undefined,s.systemPhone===SPEAKCALL_PHONE).then(selectableMenuResult)
          : await salesFaqResponse(b, s.projectPath, p, customerId, async () => {
          const intro = await startIntroAvailability(b.db, customerId).catch(() => ({available:false,remaining:0}));
          return schoolFaqCatalog(await b.list("packages").catch(() => []), paymentsConfigured(env), intro.available);
        }, async () => !!await store.orderForCall(callId), ordinary, serviceVoiceAvailable(env) ? ()=>voice("sales") : undefined)
        : await ordinary(p));
  } else if (p.PBXcallStatus === "HANGUP") result = { type: "hangup" };
  else if (route === "ad" && s.systemPhone === SPEAKCALL_PHONE && path === "/50") {
    await registerPirsumfonEntry(b, callId, customerId, p.campaign);
    ctx?.waitUntil(pingPirsumfonCaller(env, callId, p.PBXphone).catch(() => console.warn("Pirsumfon ping failed")));
    result = pirsumfonWelcome();
  }
  else if (route === "ad" && p.isaacTeacher !== undefined && p.isaacTeacher !== "1") result = ivrResponse("school", p, copy, s.projectPath);
  else if(privateNativeChild) result={type:"goTo",goTo:extensionPath(s.projectPath,"/2/2"),removeParams:PERSONAL_LEARNING_PARAMS};
  else if(personalLearning) {
    const available=(await progress.listBots()).some(bot=>bot.enabled&&bot.phone_enabled&&bot.role==="teacher");
    result=await personalLearningResponse(b,customerId,callId,p,s.projectPath,available,
      ()=>startSchool(b,progress,s,callId,customerId),nativeStep);
  }
  else if(route==="bots"&&[extensionPath(s.projectPath,"/2/6"),extensionPath(s.projectPath,"/6")].includes(path)) {
    result={type:"goTo",goTo:extensionPath(s.projectPath,"/2"),removeParams:REMOVE};
  }
  else if (modeKey && !phoneTeachers.size && !["0","ERROR"].includes(p[modeKey])) result=menu(modeKey,EDUCATION_NO_TEACHER,"0");
  else if (modeKey && !courseAvailable && !["0","2","ERROR"].includes(p[modeKey])) result = menu(modeKey,SCHOOL_MODE_NO_COURSE,"0,2");
  else if (modeKey && courseAvailable && !["0","1","2","ERROR"].includes(p[modeKey])) result=menu(modeKey,SCHOOL_MODE_WITH_COURSE,"0,1,2");
  else if (route === "languages" && !translatorAvailable && !["0","ERROR"].includes(p.isaacLanguage)) result=menu("isaacLanguage",TRANSLATOR_UNAVAILABLE,"0");
  else if (route === "languages" && pauseYiddish && !["0","ERROR"].includes(p.isaacLanguage) && !Object.hasOwn(languages,p.isaacLanguage)) result=menu("isaacLanguage",LANGUAGES_WITHOUT_YIDDISH,"0,1,2,4,5,6,7");
  else if (route === "start-translation" && p.isaacTranslation === "0") result={type:"goTo",goTo:extensionPath(s.projectPath),removeParams:REMOVE};
  else if (route === "ad" || offerEntry || (route === "main" && p.isaacMain === "1") || (route === "school" && [undefined, "1"].includes(p.isaacTeacher)) || (route === "mode" && validMode)) {
    await b.saveContext(callId, { primary_teacher_entry: s.systemPhone === SPEAKCALL_PHONE &&
      (route === "ad" || !!offerEntry || path === extensionPath(s.projectPath, "/1") || (route === "main" && p.isaacMain === "1")) });
    result = route === "ad" ? await startAdEntry(b, progress, s, callId, customerId, p.campaign) : await startSchool(b, progress, s, callId, customerId);
  } else if ((route === "translator" && [undefined, "1", "START"].includes(p.isaacTranslation)) || route === "start-translation" || (route === "languages" && Object.hasOwn(languages, p.isaacLanguage))) {
    result = await startTranslation(b, progress, s, callId, customerId, pauseYiddish, route==="languages"?"isaacLanguage":"isaacTranslation");
  } else if (route === "teachers" || route === "bots") result = await chooseTeacher(b, progress, s, p, callId, customerId, route === "bots");
  else result = ivrResponse(route, p, copy, s.projectPath);
  if(result.goTo === extensionPath(s.projectPath,"/7") && !serviceVoiceTransfer) {
    await clearServiceVoiceAdmission(env,callId);
    await issueTutorAdmission(env,callId,p.PBXphone);
  }
  if (!serviceVoiceTransfer && result.goTo === extensionPath(s.projectPath, "/7") && s.systemPhone === SPEAKCALL_PHONE) {
    if ((route === "teachers" && path === extensionPath(s.projectPath, "/2/1")) ||
        (route === "mode" && path === extensionPath(s.projectPath, "/2/2"))) {
      await b.saveContext(callId, { primary_teacher_entry: true });
    }
    if (canCallWithLessonSummary(env, p.PBXphone ?? "")) {
      await b.saveContext(callId, { summary_callback_caller: await sha256Hex(normalizePhone(p.PBXphone)!) });
    }
  }
  const qaPhone = env.QA_PHONE_TRIAL_CALLER;
  if (qaPhone && route === "school" && result.goTo === extensionPath(s.projectPath, "/7") &&
      s.systemPhone === SPEAKCALL_PHONE && visiblePhone(p.PBXphone ?? "") === qaPhone) {
    await b.saveContext(callId, { qa_phone_trial_caller: qaPhone });
  }
  const inboundServiceAudio = !offerContext.offer_call && (
    route === "service" || publicSalesPath ||
    ["main", "options", "quota", "teachers", "mode", "basic", "advanced", "languages", "translator", "start-translation"].includes(route)
  );
  const fixedThanks = "ההודעה נשמרה, תודה. לחזרה הקישו אפס. לסיום הקישו אחת.";
  const reviewed = (text: string) => inboundServiceAudio && s.publicBaseUrl && reviewedMenuRecordingForText(text);
  const defaults = IVRCopySchema.parse({});
  if(route==="options"&&result.name==="isaacOptions"&&result.type==="simpleMenu"){
    result.files=[{text:PERSONAL_OPTIONS_PROMPT}];
    result.enabledKeys="0,1,2,3,4,5";
    if(personalRoot)await b.saveContext(callId,{personal_options_version:"sequential-v2",personal_options_caller:await sha256Hex(visiblePhone(p.PBXphone)??"")});
  }
  // Force exact new primary wording; a stale D1 copy or old recording cannot
  // silently replace it. No new audio is bound by this candidate.
  if(route==="main"&&result.name==="isaacMain"&&result.type==="simpleMenu"){
    result.files=[{text:PRIMARY_MAIN_PROMPT}];
    result.enabledKeys="1,2,3,4";
  }
  const knownThanks = [defaults.thanks, "ההודעה נשמרה, תודה. לחזרה הקישו 0. לסיום הקישו 1."];
  if (route === "service" && result.name === "isaacThanks" && knownThanks.includes(result.files?.[0]?.text) && reviewed(fixedThanks)) {
    result.files[0] = { text: fixedThanks };
  }
  let slot = ({ main: "welcome", options: "options", school: "school", translator: "translator", languages: "languages", sales: "sales", quota: "quota", mode: "school_mode", service: "service" } as Record<string, string>)[route];
  if (s.systemPhone!==SPEAKCALL_PHONE && slot && route !== "sales" && route !== "main" && route !== "options" && !personalLearning && result.files?.length) {
    if (route === "service" && result.name === "isaacThanks") slot = "thanks";
    const audio = await narrationForSlot(b, slot, result.files[0].text ?? "");
    if (audio && s.publicBaseUrl) result.files[0] = { fileLink: s.publicBaseUrl.replace(/\/$/, "") + `/v1/technoline/narrations/${audio.id}/${audio.hash}.wav` };
  }
  if (route === "options" && result.type === "simpleMenu" && env.PORTAL_EMAIL && s.systemPhone === SPEAKCALL_PHONE && path === "/2" && visiblePhone(p.PBXphone ?? "") === TEST_RESET_PHONE) {
    // Existing designated QA-only reset; never advertised to public callers.
    result.enabledKeys += ",7";
    result.files.push({ text: "לאיפוס חשבון הבדיקה הקישו 7." });
  }
  if (route === "main" && s.systemPhone === SPEAKCALL_PHONE && env.PHONE_YIDDISH_PAUSED === "on") {
    if (result.type === "simpleMenu" && result.name === "isaacMain") {
      result.enabledKeys = result.enabledKeys.split(",").filter((key: string) => key !== "5").join(",");
    }
    if (p.isaacMain === "5") result={type:"goTo",goTo:extensionPath(s.projectPath,"/"),removeParams:REMOVE};
  } else if (route === "main" && s.systemPhone === SPEAKCALL_PHONE && env.PHONE_YIDDISH_NOTICE === "on") {
    if (result.type === "simpleMenu" && result.name === "isaacMain") { result.enabledKeys += ",5"; result.files.push({ text: YIDDISH_NOTICE }); }
    if (p.isaacMain === "5") result={type:"goTo",goTo:"/5",removeParams:REMOVE};
  }
  if (personalRoot || personalLearning) result = selectableMenuResult(result);
  const scopedMenu = s.systemPhone === SPEAKCALL_PHONE && ((route === "options" && path === extensionPath(s.projectPath,"/2")) || personalLearning ||
    (route === "quota" && path === extensionPath(s.projectPath,"/88")) || publicSalesPath ||
    (route === "service" && path === extensionPath(s.projectPath,"/4")));
  if (scopedMenu) result = await boundMissingMenuKey(b,customerId,callId,path,s.projectPath,p,result,REMOVE);
  withRecordedAudio(result, s.publicBaseUrl, inboundServiceAudio);
  if(publicSalesPath&&!offerContext.offer_call&&(!p.isaacPayConfirm&&!p.isaacPayStatus||buyerQuoteName.test(result.name))&&p.PBXcallStatus!=="HANGUP"){
    result=await withPublicSalesGoogleAudio(result,env,s,ctx);
  }
  if(publicSalesPath&&s.systemPhone===SPEAKCALL_PHONE)result=await finalizeBuyerQuoteAudio(result,b,s.projectPath,p,customerId);
  const inputs = Object.fromEntries(Object.entries(p).filter(([key]) => key.startsWith("isaac") || key === "FILEID_isaacMessage").map(([key, value]) => [key, value.slice(0, 200)]));
  await b.save("ivr-events", { call_id: callId, customer_id: customerId, route, extension: path, input: inputs, output: salesAudioLogResult(result), finished: p.PBXcallStatus === "HANGUP", latency_ms: Date.now() - clock, at: nowIso(), request_method: method, ...(scopedMenu ? { request_key_profile: requestKeys } : {}) }, randomHex(16))
    .catch(() => console.warn("Technoline IVR event could not be saved"));
  if (route === "offer-hanukkah" && result.type === "creditCard" && result.files?.length) {
    const { files, ...creditCard } = result;
    return [{ type: "simpleMessage", files }, creditCard];
  }
  return result;
}
