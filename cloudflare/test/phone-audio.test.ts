import menuReview from "../../docs/phone-menu-audio-review-20261203.json";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { URL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { approvedServiceVoiceRecording, reviewedMenuRecordingForText, reviewedVoiceRecordingForText, withRecordedAudio } from "../src/phone-audio";
import { HIDDEN_CALLER_MESSAGE } from "../src/phone";
import { wavToPcm } from "../src/audio";
import { noticeFile, noticePcm, type PhoneNotice } from "../src/phone-notice";
import { handleCallback } from "../src/pbx";
import { paymentResponse, PaymentStore } from "../src/payments";
import { settings, type Env } from "../src/env";

describe("recorded phone audio", () => {
  it("replaces known prompts with recorded files and keeps unknown text", () => {
    const result = withRecordedAudio({ type: "simpleMenu", files: [{ text: HIDDEN_CALLER_MESSAGE }, { text: "טקסט אחר" }] }, "https://example.test/");
    expect(result.files[0].fileLink).toMatch(/^https:\/\/example\.test\/brand\/phone\/hidden_caller-[0-9a-f]{12}\.wav$/);
    expect(result.files[1]).toEqual({ text: "טקסט אחר" });
  });
  it("leaves text when no public URL is configured", () => {
    expect(withRecordedAudio({ files: [{ text: HIDDEN_CALLER_MESSAGE }] }).files[0]).toEqual({ text: HIDDEN_CALLER_MESSAGE });
  });

  it.each<PhoneNotice>(["fault", "overload", "renew", "ended"])("bundles the same 8 kHz mono PCM used by the IVR file for %s", notice => {
    const url = noticeFile(notice, "https://example.test/").fileLink;
    const bytes = readFileSync(new URL("../../public" + new URL(url).pathname, import.meta.url));
    expect(bytes.readUInt16LE(20)).toBe(1);
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(8000);
    expect(bytes.readUInt16LE(34)).toBe(16);
    expect(Buffer.from(wavToPcm(bytes)).equals(Buffer.from(noticePcm(notice)))).toBe(true);
  });

  it("forwards only authenticated technical faults to shared help; its own failure falls back to provider voicemail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = {} as Env;
    const s = { ...settings(env), projectEnabled: true, callbackSecret: "secret", systems: [{ phone: "0765673575", base: "/" }] };
    const url = "https://example.test/ivr?PBXcallId=fail&PBXnum=0765673575&PBXextensionPath=1&PBXphone=0501111111";
    try {
      await expect(handleCallback(new Request(url), env, s, "school")).rejects.toMatchObject({ status: 401 });
      await expect(handleCallback(new Request(url + "&key=secret"), env, s, "school")).resolves.toMatchObject({type:"goTo", goTo:"/4"});
      const service = url.replace("PBXextensionPath=1", "PBXextensionPath=4") + "&key=secret";
      await expect(handleCallback(new Request(service), env, s, "service")).resolves.toMatchObject({type:"record",name:"isaacMessage"});
      await expect(handleCallback(new Request(service + "&isaacServiceMode=0"), env, s, "service")).resolves.toMatchObject({type:"goTo",goTo:"/"});
      await expect(handleCallback(new Request(service + "&PBXcallStatus=HANGUP"), env, s, "service")).resolves.toEqual({type:"hangup"});
      await expect(handleCallback(new Request(service + "&isaacMessage=ERROR"), env, s, "service")).resolves.toEqual([
        {type:"simpleMessage",files:[{text:"לא הצלחנו לשמור את ההודעה. אפשר להתקשר שוב מאוחר יותר."}]},{type:"hangup"}
      ]);
    } finally { warn.mockRestore(); }
  });

  it("redirects an unavailable payment processor to the shared help extension", async () => {
    const env = { PUBLIC_BASE_URL: "https://example.test" } as Env;
    const response = await paymentResponse({} as PaymentStore, env, "/", { PBXcallId: "call" }, "learner", []);
    expect(response).toMatchObject({
      type: "goTo", goTo:"/4",
    });
  });
});

describe("options menu prompt", () => {
  it("plays one recorded file with a cache name, including the extra services key", () => {
    const text = "לבחירת מורה הקישו 1. לבחירת סוג השיעור 2. לחבילות ותשלום 3. להשארת הודעה 4. לחזרה 0. לשירותים נוספים הקישו 6.";
    const result = withRecordedAudio({ type: "simpleMenu", files: [{ text }] }, "https://example.test/");
    expect(result.files).toEqual([{ fileLink: "https://example.test/brand/phone/options_all-975042e435c2.wav", fileName: "options_all-975042e435c2" }]);
  });
});


describe("reviewed inbound recording boundary", () => {
  const review = JSON.parse(readFileSync(new URL("../../docs/phone-faq-audio-review-20261203.json", import.meta.url), "utf8")) as Record<string, { text: string; sha256: string; text_sha256: string; asr_verified_exact: boolean; ivr_static_map_candidate: boolean; voice_session_map_candidate: boolean; status: string }>;
  it("uses reviewed bytes only in the inbound service scope", () => {
    for (const [slug, clip] of Object.entries(review)) {
      const file = {text:clip.text};
      expect(withRecordedAudio({files:[file]}, "https://example.test/").files).toEqual([file]);
      const approved = withRecordedAudio({files:[file]}, "https://example.test/", true).files[0];
      if (clip.ivr_static_map_candidate) expect(approved.fileLink).toContain(slug + "-" + clip.sha256.slice(0,12));
      else expect(approved).toEqual(file);
    }
  });
  it("rejects altered PCM assets and plays only the verified voice recording", async () => {
    const clip=review["service-voice-intro"];
    const file="service-voice-intro-"+clip.sha256.slice(0,12)+".wav";
    const bytes=readFileSync(new URL("../../public/brand/phone/"+file,import.meta.url));
    const fetch=vi.fn().mockResolvedValueOnce(new Response(bytes)).mockResolvedValueOnce(new Response(new Uint8Array(64)));
    const env={ASSETS:{fetch}} as unknown as Env;
    expect(Buffer.from((await approvedServiceVoiceRecording(clip.text,env))!)).toEqual(Buffer.from(wavToPcm(bytes)));
    expect(await approvedServiceVoiceRecording(clip.text,env)).toBeNull();
  });
  it.each(Object.entries(review))("verifies the owner-review bytes and exact wording of %s", (slug, record) => {
    const bytes = readFileSync(new URL(`../../public/brand/phone/${slug}-${record.sha256.slice(0,12)}.wav`, import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(record.sha256);
    expect(createHash("sha256").update(record.text, "utf8").digest("hex")).toBe(record.text_sha256);
    expect(bytes.readUInt16LE(20)).toBe(1);
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(8000);
    expect(bytes.readUInt16LE(34)).toBe(16);
    expect(record.asr_verified_exact).toBe(true);
    expect(record.status).toBe("approved_inbound_service_navigation");
    expect(reviewedMenuRecordingForText(record.text)).toBe(record.ivr_static_map_candidate ? `${slug}-${record.sha256.slice(0,12)}.wav` : undefined);
    expect(reviewedMenuRecordingForText(record.text + " מחיר חדש.")).toBeUndefined();
    expect(reviewedVoiceRecordingForText(record.text)).toEqual(record.voice_session_map_candidate ? { file: `${slug}-${record.sha256.slice(0,12)}.wav`, sha256: record.sha256 } : undefined);
    expect(reviewedVoiceRecordingForText(record.text + " מחיר חדש.")).toBeUndefined();
    if (record.voice_session_map_candidate) {
      const pcm = wavToPcm(bytes);
      expect(pcm.length).toBeGreaterThan(0);
      expect(pcm.length % 2).toBe(0);
    }
  });
});


describe("verified inbound menu recordings", () => {
  for (const [slug, clip] of Object.entries(menuReview)) {
    it("serves the exact reviewed WAV for " + slug + " only in an incoming menu", () => {
      const data = readFileSync(new URL("../../public/brand/phone/" + clip.file, import.meta.url));
      expect(createHash("sha256").update(data).digest("hex")).toBe(clip.sha256);
      expect(createHash("sha256").update(clip.text).digest("hex")).toBe(clip.text_sha256);
      expect(data.readUInt32LE(24)).toBe(8000);
      expect(data.readUInt16LE(22)).toBe(1);
      expect(data.readUInt16LE(34)).toBe(16);
      expect(clip.asr_verified_exact).toBe(true);
      const incoming = withRecordedAudio({ files: [{text:clip.text}] }, "https://site.test", true);
      if (!clip.ivr_static_map_candidate) {
        expect(incoming.files[0]).toEqual({text:clip.text});
        return;
      }
      expect(incoming.files[0].fileLink).toBe("https://site.test/brand/phone/" + clip.file);
      const outbound = withRecordedAudio({ files: [{text:clip.text}] }, "https://site.test");
      expect(outbound.files[0].fileLink).not.toBe(incoming.files[0].fileLink);
    });
  }
});
