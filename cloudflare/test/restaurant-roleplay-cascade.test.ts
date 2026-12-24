import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CascadeLive } from "../src/cascade";
import type { GeminiEvent } from "../src/gemini";
import { RestaurantRoleplay, type RestaurantLevel, type RestaurantWaiter } from "../src/restaurant-roleplay";
import { blueSpeech } from "../src/plan-speech";
import { trialModel } from "../src/trial-model";

const clips = process.env.SPEAKCALL_RESTAURANT_QA_CLIPS;
const live = !!clips && process.env.SPEAKCALL_RESTAURANT_QA_LIVE === "1";
const blueEndpoint = "http://127.0.0.1:18769";
const piperEndpoint = "http://127.0.0.1:18770";

function rehearsal(level: RestaurantLevel, waiter: RestaurantWaiter | "piper-joe", useProviders = false) {
  const listeners = new Map<string, (event: { data: string }) => void>();
  const socket = {
    accept() {},
    send(_data: string | ArrayBuffer) {},
    close() {},
    addEventListener(name: string, listener: (event: { data: string }) => void) {
      listeners.set(name, listener);
    },
  };
  const voices: string[] = [];
  const modelStatuses: number[] = [];
  const modelPicks: string[] = [];
  const transcribe = (text: string, final = true) => listeners.get("message")!({
    data: JSON.stringify({ tokens: [
      { text, is_final: final }, ...(final ? [{ text: "<fin>", is_final: true }] : []),
    ] }),
  });
  const request = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "stt-rt.soniox.com") return { webSocket: socket } as unknown as Response;
    if (url.hostname === "blue.rehearsal.invalid") {
      const { voice } = JSON.parse(String(init.body));
      voices.push(voice);
      if (useProviders) return fetch(blueEndpoint, init);
      return new Response(new Uint8Array(48), { headers: { "Content-Type": "audio/pcm", "X-Blue-Voice": voice } });
    }
    if (url.hostname === "openrouter.ai") {
      const response = useProviders
        ? await fetch(input, init)
        : Response.json({ choices: [{ message: { content: "2" } }] });
      modelStatuses.push(response.status);
      if (response.ok) {
        const result = await response.clone().json() as { choices?: { message?: { content?: string } }[] };
        modelPicks.push(result.choices?.[0]?.message?.content?.trim() ?? "");
      }
      return response;
    }
    throw new Error("Unexpected provider");
  }) as typeof fetch;
  const engine = new CascadeLive({
    restaurantRoleplay: level,
    restaurantWaiter: waiter === "piper-joe" ? {
      provider: "piper",
      async synthesize(text, signal) {
        voices.push("piper-joe");
        expect(text).not.toMatch(/[א-ת]/);
        if (!useProviders) return new Uint8Array(48);
        const response = await fetch(piperEndpoint, {
          method: "POST", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("X-Piper-Voice")).toBe("en_US-joe-medium");
        return new Uint8Array(await response.arrayBuffer());
      },
    } : waiter, sonioxKey: "synthetic-endpoints",
    openrouterKey: useProviders ? process.env.OPENROUTER_API_KEY! : "mock", inworldKey: "unused",
    model: trialModel, trialRoute: true, voice: "Amos", schoolVad: true,
    blue: { blueVoice: "daniel", blueUrl: "https://blue.rehearsal.invalid", blueToken: "local", failed: false },
  }, { setup: { systemInstruction: { parts: [{ text: "Example from another activity: answer as the customer." }] } } },
  request, undefined, () => true, undefined, undefined, { level: level === "beginner" ? "beginner" : "fluent" });

  async function complete() {
    const events: GeminiEvent[] = [];
    for (;;) {
      const event = await engine.next();
      if (event.type === "closed") throw new Error("Teacher closed: " + event.reason);
      events.push(event);
      if (event.type === "turn_complete") break;
    }
    const pcm = Buffer.concat(events.flatMap(event => event.type === "audio" ? [Buffer.from(event.pcm24k)] : []));
    const lines = events.flatMap(event =>
      event.type === "transcript" && event.role === "tutor" && event.text
        ? [{ speaker: event.sceneSpeaker, text: event.text }] : []);
    await new Promise(resolve => setTimeout(resolve, pcm.length / 48 + 20));
    return { events, lines, pcm };
  }

  return { engine, transcribe, complete, modelStatuses, modelPicks, voices };
}

const guided = {
  name: "guided", level: "guided", waiterVoice: "noa", learnerVoice: "jonathan",
  stuck: "Can I have a cola? רגע, איך אומרים בלי קרח?", order: "Without ice, please.", drink: "cola without ice",
} as const;
const guidedJoe = { ...guided, name: "guided-joe", waiterVoice: "piper-joe" } as const;
const guidedVoices = (waiter: string) => ["daniel", "daniel", "daniel", "daniel", "daniel", waiter, "daniel", "daniel", "daniel", waiter];
const calls = [
  { name: "beginner", level: "beginner", waiterVoice: "jonathan", learnerVoice: "noa",
    stuck: "לא הבנתי, מה להגיד?", order: "Cola, please.", drink: "cola" },
  { name: "advanced", level: "advanced", waiterVoice: "jonathan", learnerVoice: "noa",
    stuck: "How do I ask for no ice?", order: "Could I have a cola without ice, please?", drink: "cola without ice" },
  { name: "contrasting", level: "advanced", waiterVoice: "noa", learnerVoice: "jonathan",
    stuck: "I'd like a cola. איך אומרים בלי קרח?", order: "Without ice, please.", drink: "cola without ice" },
] as const;

describe("the restaurant scene on the actual Cascade teacher", () => {
  it.each(calls)("leaves an actionable learner turn in $name", async ({level, stuck, order, drink, waiterVoice}) => {
    const call = rehearsal(level, waiterVoice);
    await call.engine.connect();
    try {
      call.engine.startGreeting("Legacy greeting should not be spoken in this isolated scene.");
      const opening = await call.complete();
      expect(opening.lines.map(line => line.speaker)).toEqual(level === "beginner"
        ? ["coach", "coach", "waiter"] : ["coach", "waiter"]);
      expect(opening.lines.at(-1)?.text).toMatch(/\?$/);
      expect(opening.lines[0].text).toContain(level === "beginner" ? "תורך להגיד" : "בלי קרח");
      if (level === "beginner") expect(opening.lines[1].text).toBe("Cola, please.");
      expect(call.modelStatuses).toEqual([]);

      call.transcribe(stuck);
      const hint = await call.complete();
      expect(hint.lines.every(line => line.speaker === "coach")).toBe(true);
      expect(hint.lines.map(line => line.text).join(" ")).toContain(level === "beginner" ? "Cola, please." : "Without ice.");
      expect(call.modelStatuses).toEqual([]);

      call.transcribe(order);
      const waiter = await call.complete();
      expect(waiter.lines).toEqual([{ speaker: "waiter", text: `Here you go. One ${drink}.` }]);
      expect(call.modelStatuses).toEqual([200]);
      expect(call.voices).toEqual(level === "beginner" ? Array(6).fill("daniel")
        : ["daniel", waiterVoice, "daniel", "daniel", "daniel", waiterVoice]);
      expect([opening, hint, waiter].flatMap(turn => turn.events).some(event => event.type === "tool_call")).toBe(false);
    } finally {
      call.engine.close();
    }
  });

  it.each([guided, guidedJoe])("waits for the learner after each $name handoff and keeps the partial order", async (scene) => {
    const call = rehearsal(scene.level, scene.waiterVoice);
    await call.engine.connect();
    try {
      call.engine.startGreeting("Isolated guided opening.");
      const opening = await call.complete();
      expect(opening.lines.map(line => line.speaker)).toEqual(["coach", "coach", "coach", "coach", "coach", "waiter"]);
      expect(opening.lines[0].text).toContain("אני יַנקי");
      expect(opening.lines[1].text).toBe("Can I have a cola, please?");
      expect(opening.lines[3].text).toBe("Can I have some water, please?");
      expect(opening.lines[4].text).toContain(scene.waiterVoice === "noa" ? "אפשר לענות לה" : "אפשר לענות לו");
      expect(opening.lines.at(-1)?.text).toMatch(/\?$/);

      call.transcribe("Can I have a cola", false);
      await new Promise(resolve => setTimeout(resolve, 15));
      expect(call.voices).toEqual(guidedVoices(scene.waiterVoice).slice(0, 6));
      expect(call.modelStatuses).toEqual([]);
      call.transcribe(scene.stuck);
      const hint = await call.complete();
      expect(hint.lines.map(line => line.speaker)).toEqual(["coach", "coach", "coach"]);
      expect(hint.lines[0].text).toContain("כבר ביקשת קולה");
      expect(hint.lines[1].text).toBe("Without ice, please.");
      expect(hint.lines[2].text).toContain(scene.waiterVoice === "noa" ? "לה רק את זה" : "למלצר רק את זה");
      expect(call.modelStatuses).toEqual([]);

      call.transcribe(scene.order);
      const waiter = await call.complete();
      expect(waiter.lines).toEqual([{ speaker: "waiter", text: "Here you go. One cola without ice." }]);
      expect(call.voices).toEqual(guidedVoices(scene.waiterVoice));
    } finally {
      call.engine.close();
    }
  });

  it("lets a guided learner use either sample phrase as a complete order", () => {
    const lesson = new RestaurantRoleplay("guided");
    expect(lesson.reply("Can I have some water, please?").order).toEqual({drink: "water", withoutIce: false});
    expect(lesson.reply("Cola, please.").order).toEqual({drink: "cola", withoutIce: false});
  });

  it("does not mistake a request for words, an acknowledgement, or an iced order for success", () => {
    const scene = new RestaurantRoleplay("advanced");
    for (const input of ["yes", "How do I ask for cola without ice?", "Could I get water with ice, please?"]) {
      const turn = scene.reply(input);
      expect(turn.order).toBeUndefined();
      expect(turn.lines).toHaveLength(3);
      expect(turn.lines[0].speaker).toBe("coach");
    }
    expect(scene.reply("I'd like a water, no ice please.").order).toEqual({ drink: "water", withoutIce: true });
    const beginner = new RestaurantRoleplay("beginner");
    expect(beginner.reply("Cola is my favorite.").order).toBeUndefined();
    expect(beginner.reply("Cola, please.").order).toEqual({ drink: "cola", withoutIce: false });
    expect(beginner.reply("A Coke, please.").order).toEqual({ drink: "coke", withoutIce: false });
    expect(scene.voiceFor("waiter", "jonathan")).toBe("adam");
    const newOrder = new RestaurantRoleplay("advanced", "noa");
    expect(newOrder.reply("Do you have cola?").lines).toEqual([{ speaker: "waiter", text: "Yes, we have cola." }]);
    expect(newOrder.reply("How do I say I'd like a cola?").lines[0].speaker).toBe("coach");
    expect(newOrder.reply("Without ice, please.").order).toBeUndefined();
    expect(newOrder.voiceFor("waiter", "noa")).toBe("maya");
  });

  it.runIf(live).each([...calls, guided, guidedJoe])("records the isolated $name teacher with the named voices", async ({name, level, stuck, order, drink, waiterVoice, learnerVoice}) => {
    const call = rehearsal(level, waiterVoice, true);
    const audio: Buffer[] = [];
    function pause(ms: number) { audio.push(Buffer.alloc(ms * 48)); }
    async function participant(text: string) {
      const response = await fetch(blueEndpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: blueSpeech(text), voice: learnerVoice }),
      });
      expect(response.status).toBe(200);
      const pcm = Buffer.from(await response.arrayBuffer());
      audio.push(pcm);
      for (let offset = 0; offset < pcm.length; offset += 960) {
        // Observe the same 16 kHz input format the tutor normally receives.
        const frame = pcm.subarray(offset, offset + 960);
        const samples = Buffer.alloc(Math.floor(frame.length / 6) * 4);
        for (let index = 0; index < samples.length / 2; index++) {
          samples.writeInt16LE(frame.readInt16LE(Math.floor(index * 1.5) * 2), index * 2);
        }
        call.engine.sendAudio(samples);
      }
      call.transcribe(text);
    }
    await call.engine.connect();
    try {
      call.engine.startGreeting("Isolated restaurant opening.");
      const opening = await call.complete();
      audio.push(opening.pcm);
      pause(level === "beginner" ? 1800 : 1400);
      await participant(stuck);
      pause(450);
      const hint = await call.complete();
      audio.push(hint.pcm);
      pause(1700);
      await participant(order);
      pause(500);
      const waiter = await call.complete();
      audio.push(waiter.pcm);
      pause(550);
      expect(waiter.lines[0]).toMatchObject({ speaker: "waiter", text: expect.stringContaining(drink) });
      expect(call.voices).toEqual(level === "guided" ? guidedVoices(waiterVoice)
        : level === "beginner" ? Array(6).fill("daniel")
        : ["daniel", waiterVoice, "daniel", "daniel", "daniel", waiterVoice]);
      expect([opening, hint, waiter].every(turn => turn.pcm.length > 10000)).toBe(true);
      await writeFile(join(clips!, name + ".pcm"), Buffer.concat(audio));
      await writeFile(join(clips!, name + ".json"), JSON.stringify({
        level, teacher: [opening.lines, hint.lines, waiter.lines], learner: [stuck, order],
        modelStatuses: call.modelStatuses, modelPicks: call.modelPicks, voices: call.voices,
      }, null, 2));
      expect(call.modelStatuses).toEqual([200]);
      expect(call.modelPicks).toMatchObject([expect.stringMatching(/^[123]$/)]);
    } finally {
      call.engine.close();
    }
  }, 100000);
});
