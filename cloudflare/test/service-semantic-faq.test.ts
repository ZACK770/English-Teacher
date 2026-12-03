import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { makeServiceSemanticFallback } from "../src/service-semantic-faq";
import { schoolFaqCatalog } from "../src/school-faq";

const faq = schoolFaqCatalog([], false);
const ai = (run: ReturnType<typeof vi.fn>) => ({run}) as unknown as Env["AI"];
describe("bounded semantic routing for unknown service questions", () => {
  it("renders only a vetted answer for a paraphrase, including a price without a selected plan", async () => {
    const run = vi.fn().mockResolvedValueOnce({response:'{"intent":"rollover","confidence":"high"}'})
      .mockResolvedValueOnce({choices:[{message:{content:'{"intent":"price","confidence":"high"}'}}]});
    const reply = makeServiceSemanticFallback(ai(run), new AbortController().signal);
    expect(await reply("אם נשאר לי קצת בסוף הוא הולך איתי הלאה?", faq)).toContain("לבדוק את תוקף הדקות");
    expect(await reply("באיזה סדר גודל ההוצאה?", faq)).toContain("איזה מסלול");
    expect(await reply("ועוד שאלה אפשר?", faq)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("asks an original short clarifying question but never requests payment identifiers", async () => {
    const classification=(question:string)=>({response:JSON.stringify({intent:"clarify",confidence:"high",question})});
    const run=vi.fn().mockResolvedValueOnce(classification("באיזה שלב הפסיקה השיחה?")).mockResolvedValueOnce(classification("מה מספר כרטיס האשראי?"));
    const respond=makeServiceSemanticFallback(ai(run),new AbortController().signal);
    expect(await respond("זה קרה באמצע התרגול",faq)).toBe("באיזה שלב הפסיקה השיחה?");
    expect(await respond("המערכת קפצה פתאום",faq)).toBeUndefined();
  });
  it("reads nested completions without accepting arbitrary response objects", async () => {
    const run = vi.fn().mockResolvedValueOnce({response:{choices:[{message:{content:'{"intent":"cancellation_terms","confidence":"high"}'}}]}})
      .mockResolvedValueOnce({response:{intent:"price",confidence:"high"}});
    const reply = makeServiceSemanticFallback(ai(run), new AbortController().signal);
    expect(await reply("אחרי שאעזוב תישאר לי גישה?", faq)).toContain("מועד סיום הגישה");
    expect(await reply("ואיך זה עובד?", faq)).toBeUndefined();
  });
  it.each(['{"intent":"cancel_account","confidence":"high"}', '{"intent":"price","confidence":"low"}',
    '{"intent":"price","confidence":"high","answer":"החזר כספי בוצע"}', 'not json'])("discards unsafe or uncertain output", async serialized => {
    const run = vi.fn().mockResolvedValue({response:serialized});
    expect(await makeServiceSemanticFallback(ai(run),new AbortController().signal)("במה מדובר בכלל?",faq)).toBeUndefined();
  });
  it("aborts at 700 ms, drops late output and redacts numbers and emails", async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn(() => new Promise(() => {}));
      const reply = makeServiceSemanticFallback(ai(run), new AbortController().signal);
      const waiting = reply("איך בודקים 0501234567 או example@example.net?", faq);
      await vi.advanceTimersByTimeAsync(700);
      expect(await waiting).toBeUndefined();
      const [, body, options] = run.mock.calls[0] as unknown as [string, {messages:{content:string}[]}, {signal:AbortSignal}];
      expect(options.signal.aborted).toBe(true);
      expect(body.messages[1].content).not.toMatch(/0501234567|example@example.net/);
    } finally { vi.useRealTimers(); }
  });
});
