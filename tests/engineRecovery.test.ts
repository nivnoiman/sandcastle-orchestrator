import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine/engine.js";
import { RecordingAdapters } from "../src/engine/fakes.js";
import { parkComment, parkRecordsIn } from "../src/engine/parkComment.js";
import {
  DEFAULT_POLICIES,
  DEFAULT_RECOVERY,
  decide,
  LOWER_CAP_MS,
  recoveryComment,
  recoveryRecordsIn,
  type RecoverySettings,
} from "../src/engine/recovery.js";
import type { ResumeEvidence } from "../src/engine/resume.js";
import { sentinelEvidence } from "../src/real/resumeEvidence.js";
import { evidence, testItem, testModel } from "./fixtures.js";

const MINUTE = 60_000;
const START = 1_757_000_000_000;

function recoveringRun(items = [testItem(17, "api")], options: { workerCap?: number; recovery?: Partial<RecoverySettings> } = {}) {
  let now = START;
  const adapters = new RecordingAdapters();
  const engine = new Engine(testModel(items), adapters, {
    workerCap: options.workerCap ?? 1,
    now: () => now,
    recovery: { ...DEFAULT_RECOVERY, ...options.recovery },
  });
  const fail = (itemNumber: number, failureKind: "idle-timeout" | "empty-stage" | "salvage-failed", stage = "develop") => {
    const index = adapters.pending.findIndex((entry) => entry.itemNumber === itemNumber && entry.stage === stage);
    if (index !== -1) adapters.pending.splice(index, 1);
    engine.handleStageCompletion({ itemNumber, stage, outcome: "failure", detail: "agent went quiet", failureKind });
  };
  const advance = (ms: number) => {
    now += ms;
    engine.tick(now);
  };
  const item = (itemNumber = 17) => engine.view().find((view) => view.number === itemNumber)!;
  const spawns = (itemNumber = 17) => adapters.spawned.filter((request) => request.itemNumber === itemNumber).length;
  return { adapters, engine, fail, advance, item, spawns };
}

describe("recovery policy", () => {
  it("retries with the policy's backoff, then hands over to the Doctor, then parks", () => {
    const idle = DEFAULT_POLICIES["idle-timeout"];
    expect(decide(idle, { attempts: 0, doctorConsulted: false }, 10)).toEqual({ kind: "retry", afterMs: 2 * MINUTE, adjust: "lower-cap", attempt: 1 });
    expect(decide(idle, { attempts: 1, doctorConsulted: false }, 10)).toEqual({ kind: "retry", afterMs: 10 * MINUTE, adjust: "lower-cap", attempt: 2 });
    expect(decide(idle, { attempts: 2, doctorConsulted: false }, 10)).toEqual({ kind: "doctor" });
    expect(decide(idle, { attempts: 2, doctorConsulted: true }, 10)).toEqual({ kind: "park", gate: "budget-exhausted" });
    expect(decide(DEFAULT_POLICIES["spawn-refused"], { attempts: 3, doctorConsulted: false }, 10)).toEqual({ kind: "park", gate: "budget-exhausted" });
  });

  it("reuses the last backoff once the list runs out, and parks when the run budget is spent", () => {
    expect(decide(DEFAULT_POLICIES["merge-failed"], { attempts: 2, doctorConsulted: false }, 10)).toMatchObject({ kind: "retry", afterMs: 5 * MINUTE });
    expect(decide(DEFAULT_POLICIES["merge-failed"], { attempts: 0, doctorConsulted: false }, 0)).toEqual({ kind: "park", gate: "budget-exhausted" });
  });
});

describe("engine recovery", () => {
  it("waits out an idle-timeout and re-runs the same stage, leaving a sentinel on the hub", () => {
    const run = recoveringRun();
    run.engine.start();
    run.fail(17, "idle-timeout");

    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "recovery", failureKind: "idle-timeout" });
    expect(run.adapters.comments.at(-1)?.body).toContain("<!-- sandcastle:recovery kind=idle-timeout n=1 -->");
    expect(run.adapters.notes.join("\n")).toMatch(/auto-retry 1\/2 in 2m/);

    run.advance(MINUTE);
    expect(run.spawns()).toBe(1);
    run.advance(MINUTE);
    expect(run.item()).toMatchObject({ phase: "running", stage: "develop", failureKind: undefined });
    expect(run.spawns()).toBe(2);
    expect(run.adapters.log).not.toContain("label-add #17 sc:needs-human");
  });

  it("hands over to the Doctor once the retries are spent", () => {
    const run = recoveringRun();
    run.engine.start();
    run.fail(17, "idle-timeout");
    run.advance(2 * MINUTE);
    run.fail(17, "idle-timeout");
    run.advance(10 * MINUTE);
    run.fail(17, "idle-timeout");

    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "doctor", failureKind: "idle-timeout" });
    const ledger = run.engine.recoveryView().ledger.map((entry) => `${entry.action}:${entry.attempt}`);
    expect(ledger).toEqual(["retry:1", "retry:2", "doctor:1"]);
  });

  it("lowers the worker cap by one for half an hour without stacking", () => {
    const run = recoveringRun([testItem(17, "api"), testItem(18, "api"), testItem(19, "api")], { workerCap: 2 });
    run.engine.start();
    run.fail(17, "idle-timeout");
    expect(run.engine.effectiveCap()).toBe(1);
    run.fail(18, "idle-timeout");
    expect(run.engine.effectiveCap()).toBe(1);
    expect(run.adapters.notes.filter((note) => note.includes("worker cap lowered"))).toHaveLength(1);

    run.advance(LOWER_CAP_MS);
    expect(run.engine.effectiveCap()).toBe(2);
    expect(run.adapters.notes.join("\n")).toMatch(/worker cap back to 2/);
  });

  it("commits leftovers before retrying a rebase git refused over a dirty worktree", () => {
    const run = recoveringRun();
    run.adapters.leftovers = ["src/a.ts"];
    run.engine.start();
    run.engine.handleStageCompletion({ itemNumber: 17, stage: "develop", outcome: "success" });
    run.adapters.failSync = () => new Error("error: cannot rebase: You have unstaged changes.");
    run.adapters.pending.splice(0);
    run.engine.handleStageCompletion({ itemNumber: 17, stage: "simplify", outcome: "success" });

    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "recovery", failureKind: "rebase-dirty" });
    expect(run.adapters.log).toContain("git commit-leftovers [api] feat/17-slice-17");
    run.adapters.failSync = undefined;
    run.advance(0);
    expect(run.item()).toMatchObject({ phase: "running", stage: "review" });
  });

  it("re-runs a verify gate that went red on a known flake", () => {
    const run = recoveringRun();
    run.engine.start();
    for (const stage of ["develop", "simplify", "review"]) run.engine.handleStageCompletion({ itemNumber: 17, stage, outcome: "success" });
    run.adapters.pending.splice(0);
    run.engine.handleStageCompletion({ itemNumber: 17, stage: "verify", outcome: "failure", failureKind: "flake" });

    expect(run.item()).toMatchObject({ phase: "waiting", waitReason: "recovery", failureKind: "flake", reworkRound: 0 });
    run.advance(MINUTE);
    expect(run.item()).toMatchObject({ phase: "running", stage: "verify" });
  });

  it("reworks a flake like before when self-healing is off", () => {
    const run = recoveringRun();
    run.engine.setRecoveryEnabled(false);
    run.engine.start();
    for (const stage of ["develop", "simplify", "review"]) run.engine.handleStageCompletion({ itemNumber: 17, stage, outcome: "success" });
    run.adapters.pending.splice(0);
    run.engine.handleStageCompletion({
      itemNumber: 17,
      stage: "verify",
      outcome: "failure",
      failureKind: "flake",
      rework: { source: "verify", story: "checks red" },
    });

    expect(run.item()).toMatchObject({ phase: "running", stage: "develop", reworkRound: 1 });
  });

  it("stops retrying once the run budget is spent", () => {
    const run = recoveringRun([testItem(17, "api"), testItem(18, "api")], { recovery: { runBudget: 1 } });
    run.engine.start();
    run.fail(17, "idle-timeout");
    expect(run.item(18)).toMatchObject({ phase: "running" });
    run.fail(18, "idle-timeout");

    expect(run.item(17)).toMatchObject({ phase: "waiting", waitReason: "recovery" });
    expect(run.item(18)).toMatchObject({ phase: "parked", gate: "budget-exhausted" });
    expect(run.engine.recoveryView()).toMatchObject({ budget: 1, budgetLeft: 0 });
  });

  it("parks like before when the kill switch is off or the failure has no known kind", () => {
    const off = recoveringRun();
    off.engine.setRecoveryEnabled(false);
    off.engine.start();
    off.fail(17, "idle-timeout");
    expect(off.item()).toMatchObject({ phase: "parked", gate: "decision" });
    expect(off.adapters.notes.join("\n")).toMatch(/self-healing off/);

    const unknown = recoveringRun();
    unknown.engine.start();
    unknown.engine.handleStageCompletion({ itemNumber: 17, stage: "develop", outcome: "failure", detail: "npm ci exploded" });
    expect(unknown.item()).toMatchObject({ phase: "parked", failureKind: undefined, gate: "decision" });
  });

  it("continues counting from the hub sentinels after a crash", () => {
    const adapters = new RecordingAdapters();
    const resumed: ResumeEvidence = {
      ...evidence({ itemNumber: 17, stageLabels: ["sc:developing"] }),
      recoveryAttempts: { "idle-timeout": 2 },
      doctorConsulted: ["idle-timeout"],
    };
    const engine = Engine.resume(testModel([testItem(17, "api")]), adapters, [resumed], {
      workerCap: 1,
      recovery: DEFAULT_RECOVERY,
    });
    adapters.pending.splice(0);
    engine.handleStageCompletion({ itemNumber: 17, stage: "develop", outcome: "failure", failureKind: "idle-timeout" });

    expect(engine.view()[0]).toMatchObject({ phase: "parked", gate: "budget-exhausted" });
    expect(adapters.doctors).toEqual([]);
    expect(engine.recoveryView().budgetLeft).toBe(1);
  });

  it("restores a parked item's reason, kind and gate from its park sentinel", () => {
    const adapters = new RecordingAdapters();
    const parked: ResumeEvidence = {
      ...evidence({ itemNumber: 17, stageLabels: ["sc:developing", "sc:needs-human"] }),
      park: { reason: "develop stage failed", kind: "idle-timeout", gate: "budget-exhausted" },
    };
    const engine = Engine.resume(testModel([testItem(17, "api", [], "held")]), adapters, [parked], { workerCap: 1 });

    expect(engine.view()[0]).toMatchObject({ phase: "parked", parkReason: "develop stage failed", failureKind: "idle-timeout", gate: "budget-exhausted" });
    expect(adapters.comments).toEqual([]);
  });
});

describe("recovery sentinels", () => {
  it("round-trips the park and recovery sentinels", () => {
    const park = parkComment('rebase "failed" --> badly', "detail", { kind: "rebase-failed", gate: "budget-exhausted" });
    expect(parkRecordsIn(park)).toEqual([{ reason: "rebase 'failed' — badly", kind: "rebase-failed", gate: "budget-exhausted" }]);
    const retry = recoveryComment({ kind: "flake", attempt: 2, retries: 2, reason: "verify gate red", afterMs: 5 * MINUTE, adjust: "lower-cap" });
    expect(recoveryRecordsIn(retry)).toEqual([{ kind: "flake", attempt: 2 }]);
  });

  it("counts only the attempts since the item was last parked", () => {
    const comments = [
      recoveryComment({ kind: "idle-timeout", attempt: 1, retries: 2, reason: "r", afterMs: 0, adjust: "none" }),
      recoveryComment({ kind: "idle-timeout", attempt: 2, retries: 2, reason: "r", afterMs: 0, adjust: "none" }),
      parkComment("develop stage failed", undefined, { kind: "idle-timeout", gate: "budget-exhausted" }),
      recoveryComment({ kind: "salvage-failed", attempt: 1, retries: 2, reason: "r", afterMs: 0, adjust: "none" }),
    ];
    expect(sentinelEvidence(comments)).toEqual({
      recoveryAttempts: { "salvage-failed": 1 },
      park: { reason: "develop stage failed", kind: "idle-timeout", gate: "budget-exhausted" },
    });
  });
});
