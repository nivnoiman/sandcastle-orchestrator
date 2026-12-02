export const FAILURE_KINDS = [
  "idle-timeout",
  "salvage-failed",
  "empty-stage",
  "stage-checks-red",
  "flake",
  "unfixable",
  "rework-limit",
  "transient-exhausted",
  "git-guard",
  "rebase-dirty",
  "rebase-failed",
  "rebase-conflict-survived",
  "branch-create-failed",
  "spawn-refused",
  "merge-failed",
  "cancelled",
] as const;

/** Why a stage or a start failed, so the recovery policy can pick a cure (ADR 0005). */
export type FailureKind = (typeof FAILURE_KINDS)[number];

export function isFailureKind(value: unknown): value is FailureKind {
  return typeof value === "string" && (FAILURE_KINDS as readonly string[]).includes(value);
}

/** An error that already knows its failure kind. */
export class KindedFailure extends Error {
  constructor(
    readonly failureKind: FailureKind,
    message: string,
  ) {
    super(message);
    this.name = "KindedFailure";
  }
}

export function failureKindOf(cause: unknown): FailureKind | undefined {
  return cause instanceof KindedFailure ? cause.failureKind : undefined;
}

/** The first configured flake signature (a regex source) a red check's output matches. */
export function flakeSignature(text: string, patterns: readonly string[]): string | undefined {
  for (const pattern of patterns) {
    const match = new RegExp(pattern, "m").exec(text);
    if (match) return match[0];
  }
  return undefined;
}

const DIRTY_WORKTREE = /uncommitted changes|unstaged changes|would be overwritten|Please commit or stash|cannot (?:rebase|pull) with/i;

/** A rebase that git refused because the worktree was dirty is cured by committing leftovers; anything else is a plain failure. */
export function rebaseFailureKind(detail: string | undefined): FailureKind {
  return detail !== undefined && DIRTY_WORKTREE.test(detail) ? "rebase-dirty" : "rebase-failed";
}
