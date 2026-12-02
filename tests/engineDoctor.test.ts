import { describe, expect, it } from "vitest";
import type { DoctorVerdict } from "../src/engine/doctor.js";
import { Engine, SPLIT_SETTLE_MS } from "../src/engine/engine.js";
import { RecordingAdapters } from "../src/engine/fakes.js";
import { OperatorError } from "../src/engine/operatorError.js";
import { DEFAULT_RECOVERY } from "../src/engine/recovery.js";
import { testItem, testModel } from "./fixtures.js";

const START = 1_757_000_000_000;

function doctoredRun(reworkLimit?: number) {
  let now = START;
  const adapters = new RecordingAdapters();
  const engine = new Engine(testModel([testItem(17, "api")]), adapters, {
    workerCap: 1,
    now: () => now,
    recovery: DEFAULT_RECOVERY,
    ...(reworkLimit === undefined ? {} : { reworkLimit }),
  });
  engine.start();
  const item = () => engine.view()[0]!;
  const finish = (stage: string) => {
    adapters.pending.splice(0);
    engine.handleStageCompletion({ itemNumber: 17, stage, outcome: "success" });
  };
  const failEmpty = (stage = "develop") => {
    adapters.pending.splice(0);
    engine.handleStageCompletion({ itemNumber: 17, stage, outcome: "failure", detail: "no commits", failureKind: "empty-stage" });
  };
  const verdict = (stage: string, value: DoctorVerdict | undefined, detail?: string) =>
    engine.handleStageCompletion({
      itemNumber: 17,
      stage,
      outcome: value ? "success" : "failure",
      ...(value ? { verdict: value } : {}),
      ...(detail ? { detail } : {}),
    });
  const advance = (ms: number) => {
    now += ms;
    engine.tick(now);
  };
  return { adapters, engine, item, finish, failEmpty, verdict, advance };
}

describe("the Doctor", () => {
  it("is consulted once retries are spent and its retry verdict re-runs the stage", () => {
    const run = doctoredRun();
    run.failEmpty();

    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "doctor", failureKind: "empty-stage" });
    expect(run.adapters.doctors).toEqual([
      expect.objectContaining({ itemNumber: 17, stage: "develop", failureKind: "empty-stage", round: 1, detail: "no commits" }),
    ]);

    run.verdict("develop", { risk: "low", why: "the agent backgrounded its tests", action: "retry" });
    expect(run.item()).toMatchObject({ phase: "running", stage: "develop", failureKind: undefined });
    const comment = run.adapters.comments.at(-1)?.body ?? "";
    expect(comment).toContain("<!-- sandcastle:doctor round=1 kind=empty-stage -->");
    expect(comment).toContain("Risk: **low** — the agent backgrounded its tests");
    expect(comment).toContain('"action": "retry"');
  });

  it("sees each failure kind once, then parks it for a human", () => {
    const run = doctoredRun();
    run.failEmpty();
    run.verdict("develop", { risk: "low", why: "w", action: "retry" });
    run.failEmpty();

    expect(run.item()).toMatchObject({ phase: "parked", gate: "budget-exhausted", failureKind: "empty-stage" });
    expect(run.adapters.doctors).toHaveLength(1);
  });

  it("parks with budget-exhausted when the Doctor gives no usable verdict or cannot start", () => {
    const silent = doctoredRun();
    silent.failEmpty();
    silent.verdict("develop", undefined, "the Doctor's answer had no ```json verdict fence");
    expect(silent.item()).toMatchObject({ phase: "parked", gate: "budget-exhausted" });
    expect(silent.item().parkReason).toMatch(/no usable verdict/);

    const refused = doctoredRun();
    refused.adapters.failDoctor = () => new Error("docker is down");
    refused.failEmpty();
    expect(refused.item()).toMatchObject({ phase: "parked", gate: "budget-exhausted" });
    expect(refused.item().parkReason).toMatch(/the Doctor could not start/);
  });

  it("escalates a high-risk merge instead of merging", () => {
    const run = doctoredRun();
    for (const stage of ["develop", "simplify", "review"]) run.finish(stage);
    run.failEmpty("verify");
    run.verdict("verify", { risk: "high", why: "the red test touches payments", action: "merge-infra-only", evidence: "staging db down" });

    expect(run.item()).toMatchObject({ phase: "parked", gate: "high-risk" });
    expect(run.adapters.log.some((line) => line.startsWith("merge-pr"))).toBe(false);
    expect(run.adapters.comments.some((comment) => comment.body.includes('"action": "escalate"'))).toBe(true);
  });

  it.each(["low", "medium"] as const)("merges an infra-only red verify gate at %s risk, stating risk and why", (risk) => {
    const run = doctoredRun();
    for (const stage of ["develop", "simplify", "review"]) run.finish(stage);
    run.failEmpty("verify");
    run.verdict("verify", { risk, why: "only the e2e runner is red", action: "merge-infra-only", evidence: "runner OOM" });

    expect(run.item().phase).toBe("done");
    expect(run.adapters.log).toContain("merge-pr #17");
    const mergeNote = run.adapters.comments.find((comment) => comment.body.includes("merges despite the red gate"))?.body ?? "";
    expect(mergeNote).toContain(`Risk: **${risk}** — only the e2e runner is red`);
    expect(mergeNote).toContain("runner OOM");
  });

  it("refuses an infra-only merge for a stage before the verify gate", () => {
    const run = doctoredRun();
    run.failEmpty();
    run.verdict("develop", { risk: "low", why: "w", action: "merge-infra-only", evidence: "e" });
    expect(run.item()).toMatchObject({ phase: "parked", gate: "decision" });
  });

  it("splits a human step off the item and retries the rest one poll later", () => {
    const run = doctoredRun();
    run.failEmpty();
    run.verdict("develop", {
      risk: "medium",
      why: "the Stripe account must be created by a human",
      action: "split",
      humanTitle: "Create the Stripe account",
      humanBody: "Create it and store the key.",
      strippedCriteria: ["Stripe account exists"],
    });

    expect(run.adapters.humanSteps).toEqual([
      { parentNumber: 1, repo: "api", title: "Create the Stripe account", body: expect.stringContaining("Split off #17") },
    ]);
    expect(run.adapters.log).toContain("strip #17 Stripe account exists");
    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "recovery" });
    run.advance(SPLIT_SETTLE_MS);
    expect(run.item()).toMatchObject({ phase: "running", stage: "develop" });
  });

  it("sends the item back to develop with the Doctor's brief", () => {
    const run = doctoredRun();
    run.finish("develop");
    run.failEmpty("simplify");
    run.verdict("simplify", { risk: "low", why: "w", action: "retry-with-brief", brief: "split the 900-line file first" });

    expect(run.item()).toMatchObject({ phase: "running", stage: "develop", reworkRound: 1 });
    expect(run.adapters.spawned.at(-1)?.rework?.briefs).toEqual([{ round: 1, source: "doctor", story: "split the 900-line file first" }]);
  });

  it("grants the extra rework round a brief needs after the rework limit", () => {
    const run = doctoredRun(0);
    run.finish("develop");
    run.adapters.pending.splice(0);
    run.engine.handleStageCompletion({ itemNumber: 17, stage: "simplify", outcome: "failure", rework: { source: "review", story: "still wrong" } });
    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "doctor", failureKind: "rework-limit" });

    run.verdict("simplify", { risk: "low", why: "w", action: "retry-with-brief", brief: "use the existing parser" });
    expect(run.item()).toMatchObject({ phase: "running", stage: "develop", reworkRound: 1 });
    expect(run.adapters.spawned.at(-1)?.rework?.briefs.at(-1)).toEqual({ round: 1, source: "doctor", story: "use the existing parser" });
  });

  it("refuses an operator retry while the Doctor is diagnosing", () => {
    const run = doctoredRun();
    run.failEmpty();
    expect(() => run.engine.retryItem(17)).toThrow(OperatorError);
    expect(() => run.engine.retryItem(17)).toThrow(/the Doctor is diagnosing #17/);
    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "doctor" });
    expect(run.adapters.pending).toEqual([]);
  });

  it("parks a split that matches no criterion line without opening a human step", () => {
    const run = doctoredRun();
    run.adapters.strippedLines = 0;
    run.failEmpty();
    run.verdict("develop", { risk: "medium", why: "w", action: "split", humanTitle: "T", humanBody: "B", strippedCriteria: ["not in the body"] });
    expect(run.item()).toMatchObject({ phase: "parked", gate: "decision" });
    expect(run.item().parkReason).toMatch(/matched no line of #17/);
    expect(run.adapters.humanSteps).toEqual([]);
  });

  it("parks a split whose human step could not be opened, naming the stripped lines", () => {
    const run = doctoredRun();
    run.adapters.failSplit = new Error("gh: 502");
    run.failEmpty();
    run.verdict("develop", { risk: "medium", why: "w", action: "split", humanTitle: "T", humanBody: "B", strippedCriteria: ["a"] });
    expect(run.item()).toMatchObject({ phase: "parked", gate: "decision" });
    expect(run.item().parkReason).toMatch(/stripped 1 line\(s\) from #17 but could not open the human step "T"/);
  });

  it("parks with the Doctor's gate and question on escalate", () => {
    const run = doctoredRun();
    run.failEmpty();
    run.verdict("develop", { risk: "medium", why: "w", action: "escalate", gate: "vendor-or-secret", question: "Which SMTP vendor?" });
    expect(run.item()).toMatchObject({ phase: "parked", gate: "vendor-or-secret" });
    expect(run.item().parkReason).toMatch(/the Doctor asks: Which SMTP vendor\?/);
  });
});
