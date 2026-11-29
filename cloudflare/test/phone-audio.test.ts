import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { withRecordedAudio } from "../src/phone-audio";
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

  it("plays a recorded fault only after callback authentication and hangs up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = {} as Env;
    const s = { ...settings(env), projectEnabled: true, callbackSecret: "secret", systems: [{ phone: "0765673575", base: "/" }] };
    const url = "https://example.test/ivr?PBXcallId=fail&PBXnum=0765673575&PBXextensionPath=1&PBXphone=0501111111";
    try {
      await expect(handleCallback(new Request(url), env, s, "school")).rejects.toMatchObject({ status: 401 });
      await expect(handleCallback(new Request(url + "&key=secret"), env, s, "school")).resolves.toEqual([
        { type: "simpleMessage", files: [noticeFile("fault", "https://example.test")] }, { type: "hangup" },
      ]);
    } finally { warn.mockRestore(); }
  });

  it("uses a versioned recording when payment is unavailable and preserves the exit keys", async () => {
    const env = { PUBLIC_BASE_URL: "https://example.test" } as Env;
    const response = await paymentResponse({} as PaymentStore, env, "/", { PBXcallId: "call" }, "learner", []);
    expect(response).toMatchObject({
      type: "simpleMenu", name: "isaacPayExit", enabledKeys: "0,9",
      files: [noticeFile("fault", env.PUBLIC_BASE_URL!), { text: "לחזרה הקישו 0. לשירות הקישו 9." }],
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
