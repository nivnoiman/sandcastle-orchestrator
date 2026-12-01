import { describe, expect, it } from "vitest";
import { MAX_TIMER_SECONDS, parseSelfHealing, STAGE_WALL_CLOCK_DEFAULT, TOOL_TIMEOUT_DEFAULT } from "../../src/project/selfHealingConfig.js";

describe("self-healing config", () => {
  it("defaults the Bash tool timeout to an hour and the stage wall clock to three", () => {
    expect(parseSelfHealing({})).toMatchObject({ toolTimeoutSeconds: TOOL_TIMEOUT_DEFAULT, stageWallClockSeconds: STAGE_WALL_CLOCK_DEFAULT });
    expect(TOOL_TIMEOUT_DEFAULT).toBe(3600);
    expect(STAGE_WALL_CLOCK_DEFAULT).toBe(10_800);
  });

  it("takes whole positive seconds and rejects anything else", () => {
    expect(parseSelfHealing({ toolTimeoutSeconds: 1800, stageWallClockSeconds: 7200 })).toMatchObject({ toolTimeoutSeconds: 1800, stageWallClockSeconds: 7200 });
    expect(() => parseSelfHealing({ toolTimeoutSeconds: 0 })).toThrow(`toolTimeoutSeconds must be a whole number of seconds from 1 to ${MAX_TIMER_SECONDS}, got 0`);
    expect(() => parseSelfHealing({ stageWallClockSeconds: "3h" })).toThrow(/stageWallClockSeconds/);
    expect(() => parseSelfHealing({ stageWallClockSeconds: MAX_TIMER_SECONDS + 1 })).toThrow(/stageWallClockSeconds/);
  });
});
