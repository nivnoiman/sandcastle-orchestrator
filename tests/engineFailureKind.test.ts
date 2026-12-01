import { describe, expect, it } from "vitest";
import { RebaseConflictError } from "../src/engine/adapters.js";
import { rebaseFailureKind } from "../src/engine/failureKind.js";
import { harness, testItem, testModel } from "./fixtures.js";

function kindOf(h: ReturnType<typeof harness>, itemNumber = 17): string | undefined {
  return h.engine.view().find((view) => view.number === itemNumber)?.failureKind;
}

describe("failure kind of a parked item", () => {
  it("carries the kind the sandbox reported for a failed stage", () => {
    const h = harness(testModel([testItem(17, "api")]));
    h.engine.start();
    h.engine.handleStageCompletion({ itemNumber: 17, stage: "develop", outcome: "failure", detail: "boom", failureKind: "idle-timeout" });
    expect(h.engine.phases().get(17)).toBe("parked");
    expect(kindOf(h)).toBe("idle-timeout");
  });

  it("classifies start failures the engine sees itself", () => {
    const refused = harness(testModel([testItem(17, "api")]));
    refused.adapters.failSpawn = () => new Error("docker daemon not running");
    refused.engine.start();
    expect(kindOf(refused)).toBe("spawn-refused");

    const branch = harness(testModel([testItem(17, "api")]));
    branch.adapters.failCreateItemBranch = () => new Error("fatal: not a valid object name");
    branch.engine.start();
    expect(kindOf(branch)).toBe("branch-create-failed");
  });

  it("marks a failed merge and a cancel", () => {
    const merge = harness(testModel([testItem(17, "api")]));
    merge.adapters.failMerge = () => new Error("pull request is not mergeable");
    merge.engine.start();
    for (const stage of ["develop", "simplify", "review", "verify"]) merge.complete(17, stage);
    expect(kindOf(merge)).toBe("merge-failed");

    const cancel = harness(testModel([testItem(17, "api")]));
    cancel.engine.start();
    cancel.engine.cancelItem(17);
    expect(kindOf(cancel)).toBe("cancelled");
  });

  it("tells a dirty rebase from a conflict that survived the resolve pass", () => {
    const dirty = harness(testModel([testItem(17, "api")]));
    dirty.engine.start();
    dirty.complete(17, "develop");
    dirty.adapters.failSync = () => new Error("error: cannot rebase: You have unstaged changes.");
    dirty.complete(17, "simplify");
    expect(kindOf(dirty)).toBe("rebase-dirty");

    const survived = harness(testModel([testItem(17, "api")]));
    survived.adapters.failRebase = () => new RebaseConflictError("api", "b", "i", ["src/a.ts"], "");
    survived.engine.start();
    for (const stage of ["develop", "simplify", "review"]) survived.complete(17, stage);
    survived.engine.handleStageCompletion({ itemNumber: 17, stage: "verify", outcome: "success", resolved: true });
    expect(kindOf(survived)).toBe("rebase-conflict-survived");
  });

  it("forgets the kind once the item is readmitted", () => {
    const h = harness(testModel([testItem(17, "api")]));
    h.engine.start();
    h.engine.handleStageCompletion({ itemNumber: 17, stage: "develop", outcome: "failure", failureKind: "empty-stage" });
    h.engine.retryItem(17);
    expect(kindOf(h)).toBeUndefined();
  });

  it("reads a git refusal over a dirty worktree as rebase-dirty", () => {
    expect(rebaseFailureKind("error: Your local changes to the following files would be overwritten by checkout")).toBe("rebase-dirty");
    expect(rebaseFailureKind("fatal: invalid upstream 'origin/integration/x'")).toBe("rebase-failed");
    expect(rebaseFailureKind(undefined)).toBe("rebase-failed");
  });
});
