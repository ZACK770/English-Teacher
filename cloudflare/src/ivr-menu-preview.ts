import { decodeChirpWav } from "./chirp-wav";
import { b64decode, downsample24kTo8k, wav } from "./audio";
import { BasicTranslator } from "./basic";
import { estimateGoogleSpeechUsd } from "./pbx-pilot-google";
import { BusinessStore } from "./business";
import { HttpError, sha256Hex, settings as loadSettings, type Env, type Settings } from "./env";
import { acquireGeminiBudget } from "./gemini-budget";
import { providerFixedPreviewScripts } from "./provider-fixed-preview-scripts";

export const menuPreviewScripts = {
  ...providerFixedPreviewScripts,
  "approved-root": "ברוכים הבאים לספיקול. לשיעור אנגלית הקישו אחת. לאזור האישי הקישו שתיים. להצטרפות ורכישת מנוי הקישו שלוש. לשירות לקוחות הקישו ארבע.",
  "approved-service": "להשארת הודעה, הקישו 1. לבירורים ולהשארת פנייה באמצעות נציג שירות וירטואלי, הקישו 2. לתפריט הראשי, הקישו 0.",
  "approved-voicemail": "השאירו הודעה לאחר הצליל. לסיום הקישו סולמית.",
  "approved-owner": "לארכיון ערוץ ארבע עשרה, הקישו אחת. לעוזר האישי, הקישו שתיים. לבדיקת המורה, הקישו שלוש. לתפריט הראשי, הקישו אפס.",
  "approved-personal": "לבחירת מורה הקישו אחת. לבחירת רמה ונושא הקישו שתיים. לרכישת מנוי הקישו שלוש. לשירות לקוחות הקישו ארבע. להסרה משיווק הקישו חמש. לתפריט הראשי הקישו אפס.",
  "approved-voice-welcome": "שלום, אני נציג השירות הווירטואלי של ספיקול. איך אפשר לעזור?",
  "approved-teacher": "לבחירת המורה ינקי הקישו אחת. לאזור האישי הקישו אפס.",
  "approved-preferences": "לבחירת רמה הקישו אחת. לבחירת נושא הקישו שתיים. להתחלת שיעור הקישו שלוש. לאזור האישי הקישו אפס.",
  "approved-no-teacher": "אין מורה זמין כרגע. לאזור האישי הקישו אפס.",
  "approved-levels": "לרמה בסיסית הקישו אחת. לרמת ביניים הקישו שתיים. להעדפות הקישו אפס.",
  "approved-all-levels": "לרמה בסיסית הקישו אחת. לרמת ביניים הקישו שתיים. לרמה מתקדמת הקישו שלוש. להעדפות הקישו אפס.",
  "approved-topics": "לנושא מומלץ הקישו אחת. לחיי היום יום הקישו שתיים. לנדל״ן הקישו שלוש. להעדפות הקישו אפס.",
  "approved-all-topics": "לנושא מומלץ הקישו אחת. לחיי היום יום הקישו שתיים. לנדל״ן הקישו שלוש. לטיולים בחו״ל הקישו ארבע. לעבודה ועסקים הקישו חמש. לקריירה הקישו שש. לבית ספר הקישו שבע. ללימודים הקישו שמונה. לנושאים נוספים הקישו תשע. להעדפות הקישו אפס.",
  "approved-more-topics": "לטיסות הקישו אחת. לרפואה הקישו שתיים. לרכב הקישו שלוש. לעמוד הקודם הקישו תשע. להעדפות הקישו אפס.",
  "approved-level-saved": "הרמה נשמרה.",
  "approved-topic-saved": "הנושא נשמר.",
  "approved-unavailable-choice": "הבחירה אינה זמינה כרגע במסלול שלכם.",
  "approved-packages": "לסטארט הקישו אחת. לסמול טוק הקישו שתיים. לפרו הקישו שלוש. למקס הקישו ארבע. למאסטר הקישו חמש. לשאלות נפוצות הקישו שש. להנהלת חשבונות הקישו שבע. לחזרה הקישו אפס.",
  "approved-faq": "למסלולים הקישו אחת. לתשלום וחידוש הקישו שתיים. לביטול מנוי הקישו שלוש. לחזרה הקישו אפס.",
  "approved-ask-voice": "לשאלה בקול הקישו ארבע.",
  "approved-cancel-faq": "לבירור ולביטול מנוי, חזרו לתפריט החבילות, הקישו שבע ואז שתיים. שמיעת המידע אינה מבטלת מנוי או מבצעת תשלום.",
  "approved-back": "לחזרה הקישו אפס.",
  "approved-voice-offline": "שיחת המידע הקולית אינה זמינה כרגע.",
  "approved-accounting": "לשירות לקוחות הקישו אחת. לביטול מנוי הקישו שתיים. לחזרה הקישו אפס.",
  "approved-personal-back": "לאזור האישי הקישו אפס.",
  "approved-more-teachers": "למורים נוספים הקישו 9.",
  "approved-catalog-offline": "אין לי כרגע מידע מאומת על החבילות החודשיות. אפשר לברר בשירות הלקוחות.",
  "approved-cancelled": "ביטול המנוי הושלם. החיובים העתידיים עבור המנויים שבוטלו יופסקו. הגישה לתקופה שכבר שולמה תישמר. לחזרה לשירות לקוחות הקישו 0.",
  "approved-prepaid": "המסלול שלכם הוא קורס ששולם מראש או בתשלומים, ואינו מנוי חודשי לביטול כאן. לבירור מול שירות הלקוחות הקישו 0.",
  "approved-no-subscription": "לא נמצא מנוי פעיל על שם המתקשר. לחזרה לשירות לקוחות הקישו 0.",
  "approved-cancel-incomplete": "לא הצלחנו להשלים את ביטול כל המנויים. לא התקבל אישור סופי להפסקת כל החיובים. לניסיון נוסף הקישו 1. לחזרה לשירות לקוחות הקישו 0.",
  "approved-card-declined": "הכרטיס לא אושר והמנוי לא נפתח. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-date-unverified": "לא הצלחנו לאמת את מועד החידוש, ולכן לא שלחנו את החיוב הראשון. אל תנסו לשלם שוב לפני בדיקה. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-paid-pending": "התשלום אושר, אך פתיחת המנוי עדיין בטיפול. אין צורך לשלם שוב. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-payment-success": "התשלום אושר והחבילה נפתחה. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-payment-failed": "התשלום לא אושר או שהרכישה בוטלה. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-subscription-pending": "בקשת ההצטרפות נקלטה. המנוי ייפתח בקרוב לאחר קבלת האישור. אין לבצע תשלום נוסף. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-settlement-pending": "ממתינים לאישור חברת הסליקה. החבילה תיפתח אוטומטית לאחר קבלת האישור. אין לבצע תשלום נוסף. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-order-on-hold": "בקשת הרכישה הישנה נמצאת בבדיקה. אין לבצע תשלום נוסף לפני בירור. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-order-closed": "בקשת הרכישה הישנה נסגרה ללא תשלום מאומת. אפשר להתחיל רכישה חדשה בשיחה אחרת. לחזרה הקישו 0. לשירות הקישו 9.",
  "approved-record-failed": "לא הצלחנו לשמור את ההודעה. אפשר להתקשר שוב מאוחר יותר.",
  "main": "ברוכים הבאים לספיקול. פשוט לדבר. לכניסה לשיעור הקישו אחת. לאזור האישי הקישו שתיים. לחבילות ולמידע הקישו שלוש. לשירות הלקוחות הקישו ארבע.",
  "options": "לבחירת מורה הקישו אחת. לבחירת סוג השיעור הקישו שתיים. לחבילות ותשלום הקישו שלוש. לשירות הלקוחות הקישו ארבע. לחזרה הקישו אפס.",
  "options-more": "לשירותים נוספים הקישו שש.",
  "options-optout": "להסרה משיחות וצינתוקים שיווקיים, הקישו תשע.",
  "quota-navigation": "לחבילות הקישו אחת. לחזרה לשיעור הקישו שתיים. לשירות הלקוחות הקישו ארבע. לחזרה לתפריט הראשי הקישו אפס.",
  "sales-voice": "לשאלה בקול עם נציג המידע הממוחשב הקישו שש.",
  "main-append": "לחבילות ולמידע הקישו שלוש. לשירות הלקוחות הקישו ארבע.",
  "options-append": "לשאלות בקול או לשירות הלקוחות הקישו ארבע, ואז שתיים.",
  "service-thanks": "ההודעה נשמרה, תודה. לחזרה הקישו אפס. לסיום הקישו אחת.",
  "payment-blocked": "התשלום לא הצליח. אפשר להשתמש בכרטיס אשראי אחר או לפנות לתמיכה. לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס.",
  "marketing-optout-confirmed": "המספר שלכם הוסר משיחות וצינתוקים שיווקיים. תודה ולהתראות.",
  "school-mode-no-course": "אין כרגע קורס המשויך אליכם. לשיעור אנגלית מותאם הקישו שתיים. לחזרה הקישו אפס.",
  "languages-paused": "לאנגלית הקישו אחת. לעברית הקישו שתיים. לערבית הקישו ארבע. לרוסית הקישו חמש. לצרפתית הקישו שש. לזיהוי אוטומטי ותרגום בין עברית לאנגלית הקישו שבע. לחזרה הקישו אפס.",
  "translator-unavailable": "התרגומון אינו זמין כרגע. לחזרה הקישו אפס.",
  "teacher-default": "לבחירת יַנקי מצוות ספיקול הקישו אחת. לחזרה הקישו אפס.",
  "quota-no-lesson": "הגישה לשיעור אינה זמינה כרגע. לחבילות הקישו אחת. לשירות הלקוחות הקישו ארבע. לחזרה לתפריט הראשי הקישו אפס."
} as const;
const base = "/v1/admin/ivr-menu-previews";
const model = "gemini-3.8-flash-tts";
const voice = "Charon";
const alternateModel = "gemini-2.5-flash-preview-tts";
const cloudVoice = "he-IL-Chirp3-HD-Charon";
const cloudModel = "Google Cloud Chirp 3 HD";

export async function menuNarrationPreview(request: Request, env: Env, settings: Settings, path: string) {
  if (path === base && request.method === "GET") {
    const scripts = await Promise.all(Object.entries(menuPreviewScripts).map(async ([slug, text]) => ({ slug, text, text_sha256: await sha256Hex(text) })));
    return Response.json({ model, voice, scripts }, { headers: { "Cache-Control": "no-store" } });
  }
  const slug = path.slice(base.length + 1);
  if (!Object.hasOwn(menuPreviewScripts, slug)) throw new HttpError(404, "Unknown menu preview");
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const { file, sourceModel, sourceVoice } = await renderPreview(env, settings, slug as keyof typeof menuPreviewScripts);
  return new Response(file, { headers: {
    "Content-Type": "audio/wav", "Cache-Control": "private, no-store",
    "Content-Disposition": 'attachment; filename="' + slug + '.wav"',
    "X-Audio-SHA256": await sha256Hex(file), "X-Voice-Model": sourceModel, "X-Voice-Name": sourceVoice,
  } });
}

async function renderPreview(env: Env, settings: Settings, slug: keyof typeof menuPreviewScripts) {
  const text = menuPreviewScripts[slug];
  const sources = await Promise.all([[model, voice], [alternateModel, voice], [cloudModel, cloudVoice]].map(async ([sourceModel, sourceVoice]) => {
    const hash = await sha256Hex(JSON.stringify(["verbatim-v1", sourceModel, sourceVoice, text]));
    return { hash, id: "ivr-preview-" + hash, sourceModel, sourceVoice };
  }));
  const store = new BusinessStore(env.DB);
  for (const source of sources) {
    const file = (await store.getAudio(source.id))?.wav;
    if (file) return { ...source, file };
  }
  const abort = new AbortController();
  let estimatedCost = 0;
  const release = await acquireGeminiBudget(env, () => estimatedCost, () => abort.abort());
  const timer = setTimeout(() => abort.abort(), 60_000);
  try {
    const failures: string[] = [];
    for (const source of sources) {
      if (abort.signal.aborted) throw new HttpError(503, "Speech preview interrupted");
      let pcm8: Uint8Array;
      try {
        if (source.sourceModel === cloudModel) {
          if (!env.GOOGLE_TTS_SERVICE_ACCOUNT_JSON) throw new Error("unconfigured");
          pcm8 = await new BasicTranslator(env, settings).speak(text, "he-IL", "Chirp3-HD-Charon", false);
          estimatedCost += estimateGoogleSpeechUsd(cloudVoice, text);
        } else {
          if (!settings.geminiKey) throw new Error("unconfigured");
          const pcm = await geminiSpeech(settings, source.sourceModel, text, abort.signal);
          pcm8 = downsample24kTo8k(pcm)[0];
          estimatedCost += pcm8.byteLength / 16000 / 60 * settings.pricing.outputAudioMinute;
        }
        if (pcm8.length < 1600 || pcm8.length > 720000 || pcm8.length % 2 || !pcm8.some(byte => byte)) throw new Error("invalid_pcm");
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        const status = (error as {status?:number})?.status;
        const safe = /^(unconfigured|no_audio|invalid_pcm|invalid_wav|oversize|missing_rate|unsupported_format|http_[0-9]{3}|no_candidate)$/.test(reason)
          ? reason : Number.isInteger(status) ? "http_" + status : reason.startsWith("Google token request failed:") ? "oauth_failed" : "request_failed";
        failures.push(safe);
        continue;
      }
      if (abort.signal.aborted) throw new HttpError(503, "Speech preview interrupted");
      const file = wav(pcm8, 8000);
      await store.saveAudio(source.id, source.hash, file);
      return { ...source, file };
    }
    throw new PreviewProviderFailure(failures.join("/"));
  } finally {
    clearTimeout(timer);
    await release();
  }
}

/** Exact public quote text enters only through the separately authorized
 * buyer-media renderer. No arbitrary scripts are exposed to a public route. */
export async function renderBuyerQuoteGemini(env:Env, settings:Settings, text:string):Promise<Uint8Array> {
  if(!settings.geminiKey)throw new Error("unconfigured");
  const abort=new AbortController();
  let estimatedCost=0;
  const release=await acquireGeminiBudget(env,()=>estimatedCost,()=>abort.abort());
  const timer=setTimeout(()=>abort.abort(),60_000);
  try{
    const pcm=await geminiSpeech(settings,model,text,abort.signal);
    const pcm8=downsample24kTo8k(pcm)[0];
    estimatedCost+=pcm8.byteLength/16000/60*settings.pricing.outputAudioMinute;
    if(abort.signal.aborted||pcm8.length<1600||pcm8.length>720000||pcm8.length%2||!pcm8.some(byte=>byte))throw new Error("invalid_pcm");
    return pcm8;
  }finally{clearTimeout(timer);await release();}
}

class PreviewProviderFailure extends HttpError {
  constructor(readonly codes: string) { super(502, "No usable speech from Google: " + codes); }
}

async function geminiSpeech(settings: Settings, selectedModel: string, text: string, signal: AbortSignal) {
  const response = await fetch(settings.geminiRestUrl + "/models/" + selectedModel + ":generateContent", {
    method: "POST", redirect: "manual", signal,
    headers: { "Content-Type": "application/json", "x-goog-api-key": settings.geminiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
      } },
    }),
  });
  if (!response.ok) throw new Error("http_" + response.status);
  type Inline = { mimeType?: string; mime_type?: string; data?: string };
  type AudioPart = { inlineData?: Inline; inline_data?: Inline };
  const body = await response.json<{ candidates?: { content?: { parts?: AudioPart[] } }[] }>();
  const candidate = body.candidates?.[0];
  if (!candidate) throw new Error("no_candidate");
  const audio = candidate.content?.parts?.map(part => part.inlineData ?? part.inline_data).find(part => part?.data);
  if (!audio?.data) throw new Error("no_audio");
  if (audio.data.length > 2_880_000) throw new Error("oversize");
  const bytes = b64decode(audio.data);
  if (String.fromCharCode(...bytes.slice(0,4)) === "RIFF") {
    try { return decodeChirpWav(bytes).pcm; } catch { throw new Error("invalid_wav"); }
  }
  const mime = (audio.mimeType ?? audio.mime_type ?? "").toLowerCase();
  const [codec, ...params] = mime.split(";").map(part => part.trim());
  if (!["audio/l16", "audio/pcm"].includes(codec)) throw new Error("unsupported_format");
  if (!params.some(p => /^rate\s*=\s*"?24000"?$/.test(p))) throw new Error("missing_rate");
  if (bytes.byteLength < 4800 || bytes.byteLength % 2) throw new Error("invalid_pcm");
  return bytes;
}

// A private operations record opts one exact script into rendering. No scheduling
// records are created by the Worker, and the resulting WAV is never bound to a slot.
const previewQueue = "ivr-menu-preview-jobs";
export async function processMenuPreviewQueue(env: Env) {
  for (let i = 0; i < Object.keys(menuPreviewScripts).length; i++) {
    const now = Date.now();
    const job = await env.DB.prepare(`UPDATE console_records SET updated_at=datetime('now'), body=json_set(body,
      '$.state','running','$.lease_until',?,'$.attempts',coalesce(json_extract(body,'$.attempts'),0)+1)
      WHERE rowid=(SELECT rowid FROM console_records WHERE kind=? AND json_extract(body,'$.state') IN ('pending','running')
        AND coalesce(json_extract(body,'$.lease_until'),0) < ? ORDER BY rowid LIMIT 1)
      RETURNING id AS slug, json_extract(body,'$.text_sha256') AS requestedHash, json_extract(body,'$.attempts') AS attempts`)
      .bind(now + 120_000, previewQueue, now).first<{ slug: string; requestedHash: string; attempts: number }>();
    if (!job) break;
    const { slug, requestedHash, attempts } = job;
    let failure = "";
    let cacheId: string | null = null;
    let audioHash: string | null = null;
    let sourceModel: string | null = null;
    let sourceVoice: string | null = null;
    const approvedSlug = slug as keyof typeof menuPreviewScripts;
    const exact = Object.hasOwn(menuPreviewScripts, slug) && await sha256Hex(menuPreviewScripts[approvedSlug]) === requestedHash;
    if (!exact) failure = "script_mismatch";
    else if (attempts > 3) failure = "retry_limit";
    else {
      try {
        const clip = await renderPreview(env, loadSettings(env), approvedSlug);
        cacheId = clip.id;
        sourceModel = clip.sourceModel;
        sourceVoice = clip.sourceVoice;
        audioHash = await sha256Hex(clip.file);
      } catch (error) {
        failure = error instanceof PreviewProviderFailure ? "google:" + error.codes : error instanceof HttpError ? "render_http_" + error.status : "render_failed";
      }
    }
    const state = audioHash ? "ready" : exact && attempts < 3 ? "pending" : "failed";
    const leaseUntil = state === "pending" ? now + 300_000 : 0;
    await env.DB.prepare(`UPDATE console_records SET updated_at=datetime('now'), body=json_set(body,'$.state',?,
      '$.lease_until',?,'$.cache_id',?,'$.audio_sha256',?,'$.model',?,'$.voice',?,'$.failure',?)
      WHERE kind=? AND id=? AND json_extract(body,'$.attempts')=? AND json_extract(body,'$.state')='running'
      AND json_extract(body,'$.text_sha256') IS ?`)
      .bind(state, leaseUntil, cacheId, audioHash, sourceModel, sourceVoice, failure || null, previewQueue, slug, attempts, requestedHash).run();
  }
}
