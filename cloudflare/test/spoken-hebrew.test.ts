import { describe, expect, it } from "vitest";
import { spokenHebrewText } from "../src/spoken-hebrew";
describe("natural spoken Hebrew", () => {
  it("rephrases the exact dual-gender written forms observed on the phone", () => {
    const text = "אני השכן/השכנה החדש/ה שלך. תארי לי את השכן/השכנה הקודם/ת שלך באנגלית. אני הולך/הולכת עכשיו.";
    expect(spokenHebrewText(text)).toBe("עברתי לגור לידך. אפשר לתאר לי את מי שגר לידך קודם באנגלית. הגיע הזמן להיפרד עכשיו.");
  });
  it("vocalizes a clear name address without changing an ordinary verb", () => {
    expect(spokenHebrewText("נעים מאוד, מרים!")).toBe("נעים מאוד, מִרְיָם!");
    expect(spokenHebrewText("מרים, תודה.")).toBe("מִרְיָם, תודה.");
    expect(spokenHebrewText("הוא מרים כוס.")).toBe("הוא מרים כוס.");
  });
  it("removes paired Markdown emphasis before speech without removing the words", () => {
    expect(spokenHebrewText("Try **competency** and __job title__.")).toBe("Try competency and job title.");
    expect(spokenHebrewText("2 * 3 = 6")).toBe("2 * 3 = 6");
  });
  it("does not change English lesson content, URLs or unrelated slash punctuation", () => {
    const text = "Say he/she, and visit https://example.com/a/b. 1/2.";
    expect(spokenHebrewText(text)).toBe(text);
  });
});
