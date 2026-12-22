import { describe, expect, it } from "vitest";
import { servicePolicyReply } from "../src/service-policy-faq";
import { schoolFaqCatalog } from "../src/school-faq";
import { ServiceVoiceConversation } from "../src/service-voice-conversation";

const catalog = (minutes = 180, available = false) => schoolFaqCatalog([
  { id: "school-step", product: "school", active: true, phone_enabled: true, billing: "monthly", price_ils: 59, minutes, monthly_minutes: minutes, validity_days: 30 }
], true, available);

describe("spoken service policy", () => {
  it("answers lesson entry questions directly without opening a service case", async () => {
    const service = new ServiceVoiceConversation(async () => catalog(), async () => {
      throw new Error("Unexpected service case");
    }, "", "service");
    for (const question of ["איך מתחילים שיעור באנגלית?", "איך אפשר להתחיל שיעור אנגלית?", "שלום, איך אני מתחילה שיעור?"]) {
      expect(await service.respond(question)).toEqual({ text: "בתפריט הראשי של ספיקול הקישו אחת לשיעור אנגלית." });
    }
    expect(servicePolicyReply("איך מתחילים שיעור בצרפתית?", catalog())).toBeUndefined();
    expect(servicePolicyReply("איך מתחילים שיעור וכמה דקות נשארו לי?", catalog())).toContain("המנוי האישי");
  });
  it("recognizes paraphrases, including a negative, without performing any account action", () => {
    for (const question of ["אם לא ניצלתי את כל הזמן, הוא נשאר לי לחודש שאחרי?", "הדקות נגררות קדימה?", "היתרה לא מצטברת?"]) {
      expect(servicePolicyReply(question, catalog())).toContain("לבדוק את תוקף הדקות");
      expect(servicePolicyReply(question, {...catalog(),monthlyGrantReset:true})).toContain("אינן עוברות");
    }
    expect(servicePolicyReply("כשאני מפסיק באמצע התקופה עד מתי הקו פתוח לי?", catalog())).toContain("מועד סיום הגישה");
    expect(servicePolicyReply("הדקות עוברות לחודש הבא?", {...catalog(),monthlyGrantReset:true})).toContain("לפני השינוי");
    expect(servicePolicyReply("אני לא רוצה לבטל", catalog())).toBeUndefined();
    expect(servicePolicyReply("אחרי שביטלתי מתי יפסיקו לחייב?", catalog())).toContain("לאמת את עצירת החידוש");
  });
  it("uses the current catalog on compound questions and asks when the referenced plan is ambiguous", () => {
    expect(servicePolicyReply("אני יכול לחייג פעמיים ביום?", catalog())).toContain("איזה מסלול");
    const ask = "כמה עולה וכמה שיחות אפשר לעשות?";
    expect(servicePolicyReply(ask, catalog(180, true), "סטארט")).toMatch(/25 שקלים.*180 דקות/s);
    expect(servicePolicyReply(ask, catalog(60), "סטארט")).not.toMatch(/25 שקלים|180 דקות/);
    expect(servicePolicyReply("כמה דקות לכל שיחה?", catalog(), "סטארט")).toContain("אין לי תקרה מאומתת");
    for (const question of ["כמה דקות נשאר לי?", "כמה דקות נותרו לי?", "כמה דקות נשארו לי במנוי?"]) {
      expect(servicePolicyReply(question, catalog(180,true), "סטארט")).toContain("נתוני המנוי האישי");
    }
    for (const question of ["מה המחיר של המנוי שלי?", "כמה אני אשלם?", "מתי תחייבו אותי?"]) {
      const reply = servicePolicyReply(question, catalog(180,true), "סטארט");
      expect(reply).toContain("לאמת את נתוני החשבון");
      expect(reply).not.toMatch(/25|59|180/);
    }
  });
});
