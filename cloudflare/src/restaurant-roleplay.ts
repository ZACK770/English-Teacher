import type { BlueVoice } from "./blue-voices";

export type RestaurantLevel = "beginner" | "advanced" | "guided";

type Line = { speaker: "coach" | "waiter"; text: string };
type Drink = "cola" | "coke" | "water";
export type PiperWaiter = {
  provider: "piper";
  synthesize: (text: string, signal: AbortSignal) => Promise<Uint8Array>;
};
export type RestaurantWaiter = "jonathan" | "noa" | PiperWaiter;

function requestedDrink(text: string): Drink | undefined {
  const drinks = new Set(Array.from(text.matchAll(/\b(cola|coke|water)\b/gi),
    match => match[1].toLowerCase() as Drink));
  return drinks.size === 1 ? drinks.values().next().value : undefined;
}

const DIRECT_ORDER = /\b(?:(?:can|could|may) i (?:have|get)|i(?:'d| would) like|i want)\b/i;
const DENIAL = /\b(?:don't|do not|instead of|rather than)\b/i;
const HELP = /\b(?:how (?:do|can|should) i|what (?:do|should) i say|i (?:don't|do not) (?:understand|know))\b|לא (?:מבינ|יודע)|איך (?:אומרים|אומר)|מה (?:אני|צריך) (?:אמור )?ל(?:ומר|ענות)|רמז/i;
export type RestaurantTurn = {
  lines: Line[];
  order?: { drink: Drink; withoutIce: boolean };
};

export class RestaurantRoleplay {
  private phase: "ordering" | "hinted" | "served" = "ordering";
  private pendingDrink?: Drink;

  constructor(
    private readonly level: RestaurantLevel,
    private readonly waiter: RestaurantWaiter = level === "guided" ? "noa" : "jonathan",
  ) {}

  voiceFor(speaker: Line["speaker"], coachVoice: BlueVoice = "daniel"): BlueVoice | undefined {
    if (this.level === "beginner") return undefined;
    if (speaker === "coach") return coachVoice;
    if (typeof this.waiter !== "string") return undefined;
    if (coachVoice !== this.waiter) return this.waiter;
    return this.waiter === "noa" ? "maya" : "adam";
  }

  markServed() { this.phase = "served"; }

  opening(): RestaurantTurn {
    if (this.level === "guided") return { lines: [
      { speaker: "coach", text: "היי, מה קורה? אני יַנקי. אנחנו בכניסה למסעדה. רגע לפני שניכנס, בוא נתרגל איך להזמין שתייה. אם בא לך קולה, אפשר להגיד." },
      { speaker: "coach", text: "Can I have a cola, please?" },
      { speaker: "coach", text: "ואם בא לך מים." },
      { speaker: "coach", text: "Can I have some water, please?" },
      { speaker: "coach", text: this.waiter === "noa"
        ? "יאללה, נכנסים. הנה המלצרית. אחרי שהיא תשאל מה בא לך לשתות, אפשר לענות לה באחד המשפטים ששמענו. אני פה אם צריך."
        : "יאללה, נכנסים. הנה המלצר. אחרי שהוא ישאל מה בא לך לשתות, אפשר לענות לו באחד המשפטים ששמענו. אני פה אם צריך." },
      { speaker: "waiter", text: "Hi! What can I get you to drink?" },
    ] };
    const host = this.waiter === "noa" ? "המלצרית תדבר" : "המלצר ידבר";
    return { lines: this.level === "beginner" ? [
      { speaker: "coach", text: "אני המלצר. נתרגל להזמין קולה. אחרי השאלה שלי, תורך להגיד רק את זה." },
      { speaker: "coach", text: "Cola, please." },
      { speaker: "waiter", text: "What would you like?" },
    ] : [
      { speaker: "coach", text: `עכשיו נכנסים למסעדה. אני כאן אם צריך עזרה. ${host} באנגלית. מזמינים שתייה באנגלית, בלי קרח.` },
      { speaker: "waiter", text: "Hi! What can I get you to drink?" },
    ] };
  }

  reply(text: string): RestaurantTurn {
    if (this.phase === "served") return { lines: [] };

    const help = text.match(HELP);
    const orderText = help ? text.slice(0, help.index) : text;
    const drink = requestedDrink(orderText);
    const withoutIce = /\b(?:no ice|without (?:any )?ice|hold the ice)\b/i.test(orderText);
    const directRequest = DIRECT_ORDER.test(orderText) && !DENIAL.test(orderText);
    const shortOrder = /^(?:a )?(?:cola|coke|water)(?:[ ,]+please)?[.!?, ]*$/i.test(orderText.trim());
    const shortModifier = /^(?:without (?:any )?ice|no ice|hold the ice)(?:[ ,]+please)?[.!?, ]*$/i.test(orderText.trim());
    if (this.level !== "beginner" && drink && directRequest) this.pendingDrink = drink;

    if (this.level !== "beginner" && !help && drink && /\b(?:do you (?:have|serve)|is there)\b/i.test(orderText)) {
      return { lines: [{ speaker: "waiter", text: `Yes, we have ${drink}.` }] };
    }

    if (!help && !DENIAL.test(orderText)) {
      if (drink && this.level !== "advanced" && (shortOrder || directRequest))
        return { lines: [], order: { drink, withoutIce } };
      if (this.level !== "beginner" && withoutIce && !/\bwith ice\b/i.test(orderText)) {
        const selected = drink && (directRequest || /\bplease\b/i.test(orderText)) ? drink
          : shortModifier ? this.pendingDrink : undefined;
        if (selected) return { lines: [], order: { drink: selected, withoutIce: true } };
      }
    }

    const alreadyHinted = this.phase === "hinted";
    this.phase = "hinted";
    if (this.level === "beginner") return { lines: [
      { speaker: "coach", text: "רמז מהמורה. עכשיו תורך להגיד רק את זה." },
      { speaker: "coach", text: "Cola, please." },
    ] };
    const host = this.waiter === "noa" ? "למלצרית" : "למלצר";
    if (this.level === "guided" && help && /(?:בלי קרח|no ice|without ice)/i.test(text)) return { lines: [
      { speaker: "coach", text: this.pendingDrink
        ? `כבר ביקשת ${this.pendingDrink === "water" ? "מים" : "קולה"}. כדי לבקש בלי קרח, אפשר להוסיף.`
        : "בלי קרח, אומרים." },
      { speaker: "coach", text: "Without ice, please." },
      { speaker: "coach", text: this.pendingDrink
        ? this.waiter === "noa" ? "עכשיו אפשר להגיד לה רק את זה." : "עכשיו אפשר להגיד למלצר רק את זה."
        : `עכשיו אפשר להגיד את כל ההזמנה ${host} ולהוסיף את זה בסוף.` },
    ] };
    if (this.level === "guided" && !this.pendingDrink) return { lines: [
      { speaker: "coach", text: "אפשר להתחיל בשתי מילים." },
      { speaker: "coach", text: "Cola, please." },
      { speaker: "coach", text: `עכשיו אפשר להגיד את ההזמנה ${host}.` },
    ] };
    if (this.pendingDrink) return { lines: [
      { speaker: "coach", text: "להזמנה שכבר התחלת, אפשר להוסיף רק את זה." },
      { speaker: "coach", text: alreadyHinted ? "Without ice, please." : "Without ice." },
      { speaker: "coach", text: `עכשיו אפשר להגיד את זה ${host}.` },
    ] };
    return { lines: [
      { speaker: "coach", text: alreadyHinted
        ? "אפשר להזמין במשפט הזה." : "כדי לבקש בלי קרח, אפשר להוסיף להזמנה שתי מילים." },
      { speaker: "coach", text: alreadyHinted ? "A cola without ice, please." : "Without ice." },
      { speaker: "coach", text: `עכשיו תורך להזמין מול ${this.waiter === "noa" ? "המלצרית" : "המלצר"}.` },
    ] };
  }
}
