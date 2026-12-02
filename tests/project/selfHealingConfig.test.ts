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

  it("turns recovery on by default and takes the kill switch, run budget and per-kind overrides", () => {
    expect(parseSelfHealing({}).recovery).toEqual({ enabled: true, runBudget: undefined, policies: {} });
    expect(
      parseSelfHealing({ recovery: { enabled: false, runBudget: 6, policies: { "idle-timeout": { retries: 1, backoffMs: [60000], then: "park" } } } }).recovery,
    ).toEqual({ enabled: false, runBudget: 6, policies: { "idle-timeout": { retries: 1, backoffMs: [60000], then: "park" } } });
  });

  it("takes flake signatures per repo and refuses a regex that does not compile", () => {
    expect(parseSelfHealing({}).flakeSignatures).toEqual({});
    expect(parseSelfHealing({ flakeSignatures: { api: ["Exceeded timeout of \\d+ ms"] } }).flakeSignatures).toEqual({ api: ["Exceeded timeout of \\d+ ms"] });
    expect(() => parseSelfHealing({ flakeSignatures: { api: ["(unclosed"] } })).toThrow(/flakeSignatures.api has an invalid regex/);
    expect(() => parseSelfHealing({ flakeSignatures: { api: "timeout" } })).toThrow(/array of regex strings/);
  });

  it("resumes in-flight runs at logon unless resumeOnBoot is false", () => {
    expect(parseSelfHealing({}).resumeOnBoot).toBe(true);
    expect(parseSelfHealing({ resumeOnBoot: false }).resumeOnBoot).toBe(false);
    expect(() => parseSelfHealing({ resumeOnBoot: "no" })).toThrow(/resumeOnBoot must be true or false/);
  });

  it("names the bad recovery key", () => {
    expect(() => parseSelfHealing({ recovery: { enabled: "yes" } })).toThrow(/recovery.enabled/);
    expect(() => parseSelfHealing({ recovery: { policies: { "made-up": {} } } })).toThrow(/made-up is not a failure kind/);
    expect(() => parseSelfHealing({ recovery: { policies: { flake: { adjust: "reboot" } } } })).toThrow(/recovery.policies.flake.adjust/);
  });
});
