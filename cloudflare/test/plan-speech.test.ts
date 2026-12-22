import {expect,it} from "vitest";
import {blueSpeech,planSpeech} from "../src/plan-speech";
it("pronounces plan names as English for both Blue voices",()=>{
  expect(blueSpeech("סמוּל טוּק ופרוּ.")).toBe("<en>Small Talk</en> ו <en>Pro</en>.");
  expect(blueSpeech("מסלול סמולטוק, מסלול פרו")).toBe("מסלול <en>Small Talk</en>, מסלול <en>Pro</en>");
  expect(blueSpeech("<en>Small Talk</en>")).toBe("<en>Small Talk</en>");
  expect(planSpeech("פרויקט וספרות, פרופיל")).toBe("פרויקט וספרות, פרופיל");
});
