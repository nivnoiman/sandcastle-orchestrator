import { describe, expect, it } from "vitest";
import { gateRisk } from "../../src/engine/doctor.js";
import { buildDoctorPrompt } from "../../src/real/doctor/prompt.js";
import { doctorAgent, DOCTOR_MODEL } from "../../src/real/doctor/runDoctor.js";
import { readDoctorVerdict } from "../../src/real/doctor/verdict.js";
import { sentinelEvidence } from "../../src/real/resumeEvidence.js";
import { doctorComment } from "../../src/engine/doctor.js";
import { testConfig } from "./support.js";

function streamJson(result: string): string {
  return [JSON.stringify({ type: "system", subtype: "init" }), JSON.stringify({ type: "result", is_error: false, result })].join("\n");
}

describe("Doctor verdict", () => {
  it("reads the last json fence of claude's final result", () => {
    const answer = [
      "Diagnosis: the jest run was backgrounded.",
      "```json",
      '{"risk":"high","why":"old","action":"retry"}',
      "```",
      "On reflection:",
      "```json",
      '{"risk":"low","why":"tests ran in the background","action":"retry-with-brief","brief":"run jest in the foreground"}',
      "```",
    ].join("\n");
    expect(readDoctorVerdict(streamJson(answer))).toEqual({
      verdict: { risk: "low", why: "tests ran in the background", action: "retry-with-brief", brief: "run jest in the foreground" },
    });
  });

  it("refuses a missing fence, bad JSON, or a verdict without risk and reasoning", () => {
    expect(readDoctorVerdict(streamJson("no verdict here"))).toEqual({ error: expect.stringMatching(/no ```json verdict fence/) });
    expect(readDoctorVerdict(streamJson("```json\n{risk: low}\n```"))).toEqual({ error: expect.stringMatching(/not valid JSON/) });
    expect(readDoctorVerdict(streamJson('```json\n{"action":"retry","why":"w"}\n```'))).toEqual({ error: expect.stringMatching(/"risk"/) });
    expect(readDoctorVerdict(streamJson('```json\n{"risk":"low","why":"w","action":"escalate","gate":"boss","question":"q"}\n```'))).toEqual({
      error: expect.stringMatching(/"gate" "boss" is not a human gate/),
    });
    expect(readDoctorVerdict(streamJson('```json\n{"risk":"low","why":"w","action":"split","humanTitle":"t","humanBody":"b","strippedCriteria":[]}\n```'))).toEqual({
      error: expect.stringMatching(/strippedCriteria/),
    });
  });

  it("escalates a high or critical risk split, default or merge, and lets a high-risk retry through", () => {
    const merge = { risk: "critical", why: "w", action: "merge-infra-only", evidence: "e" } as const;
    expect(gateRisk(merge)).toMatchObject({ action: "escalate", gate: "high-risk", risk: "critical" });
    expect(gateRisk({ risk: "medium", why: "w", action: "merge-infra-only", evidence: "e" })).toMatchObject({ action: "merge-infra-only" });
    expect(gateRisk({ risk: "high", why: "w", action: "retry" })).toMatchObject({ action: "retry" });
  });
});

describe("Doctor agent and prompt", () => {
  it("runs claude opus unless config names a doctor agent", () => {
    expect(doctorAgent(testConfig())).toMatchObject({ provider: { name: "claude" }, model: DOCTOR_MODEL });
    const custom = testConfig({ agents: { default: { provider: "claude", model: undefined }, roles: { doctor: { provider: "claude", model: "sonnet" } } } });
    expect(doctorAgent(custom).model).toBe("sonnet");
  });

  it("tells the Doctor the failure, the item and the verdict contract", () => {
    const prompt = buildDoctorPrompt({
      request: {
        itemNumber: 17,
        stage: "verify",
        repo: "api",
        branch: "feat/17-x",
        integrationBranch: "integration/x",
        failureKind: "flake",
        reason: "verify gate red",
        detail: "Exceeded timeout of 5000 ms",
        round: 1,
        attempts: 2,
      },
      context: {
        item: { number: 17, title: "slice", repo: "api", dependsOn: [], admission: "queued", extraMemories: [], body: "## What to build\nA thing." },
        branch: "feat/17-x",
        integrationBranch: "integration/x",
        requiredReading: [],
        memories: [],
        hubRepo: "example-org/hub",
        parentNumber: 16,
        feature: "x",
      },
      pullRequestBody: undefined,
      commitSubjects: ["feat: a"],
    });
    expect(prompt).toContain("failure kind: flake");
    expect(prompt).toContain("Exceeded timeout of 5000 ms");
    expect(prompt).toContain("A thing.");
    expect(prompt).toContain("- feat: a");
    expect(prompt).toMatch(/End your answer with exactly one ```json fence/);
    expect(prompt).toMatch(/read-only/);
  });
});

describe("Doctor sentinels on resume", () => {
  it("remembers which failure kinds the Doctor already saw since the last park", () => {
    const verdict = { risk: "low", why: "w", action: "retry" } as const;
    expect(sentinelEvidence([doctorComment(1, "idle-timeout", verdict)])).toMatchObject({ doctorConsulted: ["idle-timeout"] });
  });
});
