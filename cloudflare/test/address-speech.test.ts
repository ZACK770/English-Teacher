import { afterEach, expect, it, vi } from "vitest";
import { addressSpeech } from "../src/address-speech";
import { b64encode, wav } from "../src/audio";
import { BasicTranslator } from "../src/basic";
import type { Env, Settings } from "../src/env";
import { ServiceVoiceSession } from "../src/service-voice-session";
import { streamSchoolBlue } from "../src/school-blue";

vi.mock("../src/google", async importOriginal => ({
  ...await importOriginal<typeof import("../src/google")>(),
  googleToken: async () => ({ token:"synthetic" }),
}));

afterEach(() => vi.unstubAllGlobals());
const greeting = "שלום, אני יַנקי מְסְפִיקוֹל.";
it.each(["שלום, אני ינקי מספיקול.", "שלום, אני יַנקי מַספיקוֹל.", greeting])("normalizes the introduction for speech only: %s", raw => {
  expect(addressSpeech(raw)).toBe(greeting);
  expect(addressSpeech(raw, "female")).toBe(greeting);
  expect(addressSpeech("מספיקול.")).toBe("מְסְפִיקוֹל.");
  expect(addressSpeech("שלום, אני דניאל. ינקי לומד. מספיקולים")).toBe("שלום, אני דניאל. ינקי לומד. מספיקולים");
});

const original = "איך אפשר לעזור לך? נתרגל איתך את התשובה שלך. Good job!";
it("points whole words and keeps existing vowels, lexical lookalikes and quotations", () => {
  expect(addressSpeech(original, "male")).toBe("איך אפשר לעזור לְךָ? נתרגל אִיתְּךָ את התשובה שֶׁלְּךָ. Good job!");
  expect(addressSpeech(original, "female")).toBe("איך אפשר לעזור לָךְ? נתרגל אִיתָּךְ את התשובה שֶׁלָּךְ. Good job!");
  expect(addressSpeech("מה שלומך? ולך? לשמוע אותך.", "female")).toBe("מה שְׁלוֹמֵךְ? ולָךְ? לשמוע אוֹתָךְ.");
  const unchanged = 'רוצה את המלך, הולך ושלכם? לך הביתה! יש לָךְ. "מה שלומך?"';
  expect(addressSpeech(unchanged, "male")).toBe(unchanged);
  for (const unknown of [undefined, null, "unknown"] as const) expect(addressSpeech(original, unknown)).toBe(original);
});

const blue = {blueUrl:"https://example.invalid",blueToken:"synthetic",blueVoice:"daniel",failed:false} as const;
const pcm = () => new Response(new Uint8Array(4800),{headers:{"Content-Type":"audio/pcm"}});
it("preserves the introduction and niqqud on the wire to the lesson voice", async () => {
  const request = vi.fn().mockResolvedValue(pcm());
  await streamSchoolBlue(request,blue,addressSpeech("שלום, אני יַנקי מַספיקוֹל. מה שלומך?", "male"),new AbortController().signal,vi.fn());
  expect(JSON.parse(request.mock.calls[0][1].body).text).toBe(greeting+" מה שְׁלוֹמְךָ?");
});

it("sends the caller form to both service providers and keeps the original text for recording", async () => {
  const env = {BLUE_TTS_URL:blue.blueUrl,BLUE_TTS_TOKEN:blue.blueToken,SERVICE_BLUE_TTS:"on"} as Env;
  const session = new ServiceVoiceSession({send:vi.fn()} as unknown as WebSocket,env,{} as Settings,"test",
    {caller:"",callId:"test"},{source:"service"} as never);
  const send = vi.fn();
  Object.assign(session,{callerVoice:"female",blueEnabled:true,recording:{send}});
  const request = vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json({audioContent:b64encode(wav(new Uint8Array(320),8000))}));
  vi.stubGlobal("fetch",request);
  const raw = "נוח לך? שלום, אני יַנקי מספיקול.";
  await session["speak"](new BasicTranslator(env,{} as Settings),raw);
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({voice:"daniel",text:"נוח לָךְ? "+greeting});
  expect(JSON.parse(request.mock.calls[1][1].body).input.text).toBe("נוח לָךְ? "+greeting);
  expect(send).toHaveBeenCalledWith(expect.any(Uint8Array),raw);
});
