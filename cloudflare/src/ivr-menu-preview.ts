import { downsample24kTo8k, wav } from "./audio";
import { BusinessStore } from "./business";
import { HttpError, sha256Hex, settings as loadSettings, type Env, type Settings } from "./env";
import { acquireGeminiBudget } from "./gemini-budget";

export const menuPreviewScripts = {
  "main": "ברוכים הבאים לספיקול. פשוט לדבר. לכניסה לשיעור הקישו אחת. לאזור האישי הקישו שתיים. לחבילות ולמידע הקישו שלוש. לשירות הלקוחות הקישו ארבע.",
  "options": "לבחירת מורה הקישו אחת. לבחירת סוג השיעור הקישו שתיים. לחבילות ותשלום הקישו שלוש. לשירות הלקוחות הקישו ארבע. לחזרה הקישו אפס.",
  "options-more": "לשירותים נוספים הקישו שש.",
  "options-optout": "להסרה משיחות וצינתוקים שיווקיים, הקישו תשע.",
  "quota-navigation": "לחבילות הקישו אחת. לחזרה לשיעור הקישו שתיים. לשירות הלקוחות הקישו ארבע. לחזרה לתפריט הראשי הקישו אפס.",
  "sales-voice": "לשאלה בקול עם נציג המידע הממוחשב הקישו שש.",
  "main-append": "לחבילות ולמידע הקישו שלוש. לשירות הלקוחות הקישו ארבע.",
  "options-append": "לשאלות בקול או לשירות הלקוחות הקישו ארבע, ואז שתיים."
} as const;
const base = "/v1/admin/ivr-menu-previews";
const model = "gemini-3.8-flash-tts";
const voice = "Charon";
const direction = "Read the Hebrew script verbatim in native Israeli Hebrew. Professional warm baritone, brisk pace, clear consonants. Pause briefly before each keypad number. Speak only the script.";

export async function menuNarrationPreview(request: Request, env: Env, settings: Settings, path: string) {
  if (path === base && request.method === "GET") {
    const scripts = await Promise.all(Object.entries(menuPreviewScripts).map(async ([slug, text]) => ({ slug, text, text_sha256: await sha256Hex(text) })));
    return Response.json({ model, voice, scripts }, { headers: { "Cache-Control": "no-store" } });
  }
  const slug = path.slice(base.length + 1);
  if (!Object.hasOwn(menuPreviewScripts, slug)) throw new HttpError(404, "Unknown menu preview");
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const { file } = await renderPreview(env, settings, slug as keyof typeof menuPreviewScripts);
  return new Response(file, { headers: {
    "Content-Type": "audio/wav", "Cache-Control": "private, no-store",
    "Content-Disposition": 'attachment; filename="' + slug + '.wav"',
    "X-Audio-SHA256": await sha256Hex(file),
  } });
}

async function renderPreview(env: Env, settings: Settings, slug: keyof typeof menuPreviewScripts) {
  const text = menuPreviewScripts[slug];
  const hash = await sha256Hex(JSON.stringify([direction, model, voice, text]));
  const id = "ivr-preview-" + hash;
  const store = new BusinessStore(env.DB);
  let file = (await store.getAudio(id))?.wav;
  if (!file) {
    if (!settings.geminiKey) throw new HttpError(503, "Gemini speech is unavailable");
    const abort = new AbortController();
    let estimatedCost = 0;
    const release = await acquireGeminiBudget(env, () => estimatedCost, () => abort.abort());
    const timer = setTimeout(() => abort.abort(), 60_000);
    try {
      const response = await fetch(settings.geminiRestUrl + "/models/" + model + ":generateContent", {
        method: "POST", redirect: "error", signal: abort.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": settings.geminiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: direction + "\n\n" + text }] }],
          generationConfig: { responseModalities: ["AUDIO"], speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
          } },
        }),
      });
      if (!response.ok) throw new HttpError(502, "Google speech returned HTTP " + response.status);
      type AudioPart = { inlineData?: { mimeType?: string; data?: string } };
      const body = await response.json<{ candidates?: { content?: { parts?: AudioPart[] } }[] }>();
      const audio = body.candidates?.[0]?.content?.parts?.find(part => part.inlineData)?.inlineData;
      if (!audio?.data || !/^audio\/(?:L16|pcm)(?:;[^;]+)*;\s*rate=24000(?:;|$)/i.test(audio.mimeType ?? "") || audio.data.length > 2_880_000) {
        throw new HttpError(502, "Google speech returned invalid audio");
      }
      const pcm = Uint8Array.from(atob(audio.data), character => character.charCodeAt(0));
      if (pcm.byteLength < 4800 || pcm.byteLength % 2 || !pcm.some(byte => byte)) throw new HttpError(502, "Invalid PCM data");
      estimatedCost = pcm.byteLength / 48000 / 60 * settings.pricing.outputAudioMinute;
      file = wav(downsample24kTo8k(pcm)[0], 8000);
      await store.saveAudio(id, hash, file);
    } finally {
      clearTimeout(timer);
      await release();
    }
  }
  return { id, file };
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
    const approvedSlug = slug as keyof typeof menuPreviewScripts;
    const exact = Object.hasOwn(menuPreviewScripts, slug) && await sha256Hex(menuPreviewScripts[approvedSlug]) === requestedHash;
    if (!exact) failure = "script_mismatch";
    else if (attempts > 3) failure = "retry_limit";
    else {
      try {
        const { id, file } = await renderPreview(env, loadSettings(env), approvedSlug);
        cacheId = id;
        audioHash = await sha256Hex(file);
      } catch (error) {
        failure = error instanceof HttpError ? "render_http_" + error.status : "render_failed";
      }
    }
    const state = audioHash ? "ready" : exact && attempts < 3 ? "pending" : "failed";
    const leaseUntil = state === "pending" ? now + 300_000 : 0;
    await env.DB.prepare(`UPDATE console_records SET updated_at=datetime('now'), body=json_set(body,'$.state',?,
      '$.lease_until',?,'$.cache_id',?,'$.audio_sha256',?,'$.failure',?)
      WHERE kind=? AND id=? AND json_extract(body,'$.attempts')=? AND json_extract(body,'$.state')='running'
      AND json_extract(body,'$.text_sha256') IS ?`)
      .bind(state, leaseUntil, cacheId, audioHash, failure || null, previewQueue, slug, attempts, requestedHash).run();
  }
}
