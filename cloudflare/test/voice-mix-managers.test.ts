import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { pilotActive, pilotCallEnv } from "../src/voice-mix";

describe("lab manager switches", () => {
  it("defaults to coach on and semantic manager off", () => {
    expect(pilotActive({ model: "a/b", voice: "Amos" })).toMatchObject({ coach: "active", semantic: "off", capture: true });
    expect(pilotCallEnv({ LESSON_COACH_SEMANTIC_MODE: "active" } as Env, {})).toMatchObject({ LESSON_COACH_MODE: "active", LESSON_COACH_SEMANTIC_MODE: "off" });
  });
  it("applies the saved switches to the call", () => {
    expect(pilotCallEnv({} as Env, { coach: "shadow", semantic: "shadow", capture: false }))
      .toMatchObject({ LESSON_COACH_MODE: "shadow", LESSON_COACH_SEMANTIC_MODE: "shadow", PBX_PILOT_CAPTURE: "0" });
    expect(pilotCallEnv({} as Env, { coach: "bogus" }).LESSON_COACH_MODE).toBe("active");
  });
});
