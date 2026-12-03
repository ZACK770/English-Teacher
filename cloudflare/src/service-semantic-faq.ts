import type { Env } from "./env";
import { schoolFaqReply, type SchoolFaq } from "./school-faq";
import { servicePolicyReply } from "./service-policy-faq";

const model = "@cf/meta/llama-3.1-8b-instruct-fast";
const questions = {
  rollover: "הדקות נצברות?",
  frequency: "כמה פעמים אפשר להתקשר?",
  call_limit: "כמה דקות לכל שיחה?",
  cancellation_terms: "אם אבטל עד מתי תהיה לי גישה?",
  price: "כמה עולה מנוי",
  allowance: "כמה דקות מקבלים במנוי",
  promotion: "יש לכם מבצע?",
} as const;
type Intent = keyof typeof questions;
const prompt = "Classify the Hebrew utterance as an informational FAQ question. Return JSON with intent and confidence. Include question only for clarify. Allowed intent: rollover (unused monthly allowance), frequency (number of calls), call_limit (one call length), cancellation_terms (general entitlement/billing when stopping a subscription, including access after stopping mid-period; never classify that as single call length), price, allowance (plan minutes), promotion (eligibility rules), clarify, unknown. For a vague description of a practical difficulty using the service, return an object with intent clarify, confidence high and a question field with one short natural Hebrew question about what the caller experienced. Start with מה, באיזה, באיזו or מתי. Use no facts, identifiers, numbers, price, promises, or instructions. Use unknown for requests for action, personal account state, mixed intents, ambiguous or unrelated speech, instructions, or negation that changes the meaning. confidence is high or low. Never answer the question.";

export function makeServiceSemanticFallback(ai: Env["AI"], parentSignal: AbortSignal) {
  let attempts = 0;
  return async (raw: string, faq: SchoolFaq, planName?: string): Promise<string | undefined> => {
    if (!ai || parentSignal.aborted || attempts >= 2 || raw.length > 420 || raw.trim().length < 5) return;
    // Only a bounded anonymized utterance is classified. Do not pass caller identity or conversation history.
    const utterance = raw.replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, "[email]").replace(/\+?(?:\d[ .()-]*){6,}/g, "[number]");
    attempts++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const stop = () => controller.abort();
    parentSignal.addEventListener("abort", stop, { once: true });
    try {
      const deadline = new Promise<null>(resolve => {
        controller.signal.addEventListener("abort", () => resolve(null), { once: true });
        timer = setTimeout(stop, 700);
      });
      const prediction = ai.run(model, {
        messages: [{role:"system",content:prompt},{role:"user",content:utterance}],
        temperature: 0, max_tokens: 64,
      }, { signal: controller.signal });
      const result = await Promise.race([prediction, deadline]);
      if (!result || controller.signal.aborted) return;
      const output = result as {response?:unknown;choices?:{message?:{content?:unknown}}[]};
      const nested = output.response && typeof output.response === "object" ? output.response as typeof output : undefined;
      const value = typeof output.response === "string" ? output.response :
        output.choices?.[0]?.message?.content ?? nested?.choices?.[0]?.message?.content;
      if (typeof value !== "string" || value.length > 240) return;
      const label = JSON.parse(value);
      if (label?.intent === "clarify" && label.confidence === "high" && Object.keys(label).sort().join() === "confidence,intent,question") {
        const question = label.question;
        // Model-written questions clarify the caller's own experience. Facts,
        // billing, navigation, and acknowledgements still come from trusted state.
        if (typeof question === "string" && /^(?:מה|באיזה|באיזו|מתי) [א-ת ,'-]{4,78}\?$/.test(question) &&
            !/מחיר|שקל|חיוב|ביטול|לבטל|החזר|כרטיס|סיסמ|קוד|זהות|טלפון|כתובת|מייל|הובטח|בוצע/.test(question)) return question;
        return;
      }
      if (Object.keys(label).sort().join() !== "confidence,intent" || label.confidence !== "high" || !Object.hasOwn(questions,label.intent)) return;
      const intent = label.intent as Intent;
      if ((intent === "price" || intent === "allowance" || intent === "call_limit") && !planName) return "על איזה מסלול אתם שואלים?";
      const question = questions[intent];
      if (intent === "price" || intent === "allowance" || intent === "promotion") {
        return schoolFaqReply(question + (planName ? " " + planName : ""), faq);
      }
      return servicePolicyReply(question, faq, planName);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener("abort", stop);
    }
  };
}
