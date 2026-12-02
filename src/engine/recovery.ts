import { FAILURE_KINDS, isFailureKind, type FailureKind } from "./failureKind.js";
import type { HumanGate } from "./humanGate.js";

export const RECOVERY_ADJUSTS = ["commit-leftovers", "lower-cap", "none"] as const;
export type RecoveryAdjust = (typeof RECOVERY_ADJUSTS)[number];

export interface RecoveryPolicy {
  kind: FailureKind;
  retries: number;
  backoffMs: readonly number[];
  adjust: RecoveryAdjust;
  then: "doctor" | "park";
}

export type RecoveryDecision =
  | { kind: "retry"; afterMs: number; adjust: RecoveryAdjust; attempt: number }
  | { kind: "doctor" }
  | { kind: "park"; gate: HumanGate };

export interface RecoveryHistory {
  attempts: number;
  doctorConsulted: boolean;
}

export const MINUTE = 60_000;
export const LOWER_CAP_MS = 30 * MINUTE;
export const RUN_BUDGET_PER_ITEM = 4;

function policy(kind: FailureKind, retries: number, backoffMinutes: number[], adjust: RecoveryAdjust, then: RecoveryPolicy["then"]): RecoveryPolicy {
  return { kind, retries, backoffMs: backoffMinutes.map((minutes) => minutes * MINUTE), adjust, then };
}

export const DEFAULT_POLICIES: Readonly<Record<FailureKind, RecoveryPolicy>> = {
  "idle-timeout": policy("idle-timeout", 2, [2, 10], "lower-cap", "doctor"),
  "salvage-failed": policy("salvage-failed", 2, [2, 10], "lower-cap", "doctor"),
  "rebase-dirty": policy("rebase-dirty", 1, [0], "commit-leftovers", "doctor"),
  "rebase-failed": policy("rebase-failed", 2, [2, 10], "none", "doctor"),
  "branch-create-failed": policy("branch-create-failed", 2, [1, 5], "none", "park"),
  "spawn-refused": policy("spawn-refused", 3, [1, 5, 15], "none", "park"),
  "merge-failed": policy("merge-failed", 3, [5], "none", "doctor"),
  flake: policy("flake", 2, [1, 5], "lower-cap", "doctor"),
  "empty-stage": policy("empty-stage", 0, [], "none", "doctor"),
  unfixable: policy("unfixable", 0, [], "none", "doctor"),
  "rework-limit": policy("rework-limit", 0, [], "none", "doctor"),
  "transient-exhausted": policy("transient-exhausted", 0, [], "none", "doctor"),
  "stage-checks-red": policy("stage-checks-red", 0, [], "none", "doctor"),
  "rebase-conflict-survived": policy("rebase-conflict-survived", 0, [], "none", "doctor"),
  "git-guard": policy("git-guard", 1, [0], "none", "park"),
  cancelled: policy("cancelled", 0, [], "none", "park"),
};

export type PolicyOverride = Partial<Omit<RecoveryPolicy, "kind">>;
export type PolicyOverrides = Partial<Record<FailureKind, PolicyOverride>>;

export interface RecoverySettings {
  enabled: boolean;
  /** Retries plus Doctor consults the whole run may spend; defaults to RUN_BUDGET_PER_ITEM per item. */
  runBudget: number | undefined;
  policies: PolicyOverrides;
}

export const DEFAULT_RECOVERY: RecoverySettings = { enabled: true, runBudget: undefined, policies: {} };
export const RECOVERY_OFF: RecoverySettings = { ...DEFAULT_RECOVERY, enabled: false };

export function resolvePolicies(overrides: PolicyOverrides = {}): Record<FailureKind, RecoveryPolicy> {
  const resolved = { ...DEFAULT_POLICIES };
  for (const kind of FAILURE_KINDS) {
    const override = overrides[kind];
    if (override) resolved[kind] = { ...DEFAULT_POLICIES[kind], ...override, kind };
  }
  return resolved;
}

function backoffAt(policy: RecoveryPolicy, attempts: number): number {
  return policy.backoffMs[Math.min(attempts, policy.backoffMs.length - 1)] ?? 0;
}

export function decide(policy: RecoveryPolicy, history: RecoveryHistory, budgetLeft: number): RecoveryDecision {
  if (budgetLeft <= 0) return { kind: "park", gate: "budget-exhausted" };
  if (history.attempts < policy.retries) {
    return { kind: "retry", afterMs: backoffAt(policy, history.attempts), adjust: policy.adjust, attempt: history.attempts + 1 };
  }
  if (policy.then === "doctor" && !history.doctorConsulted) return { kind: "doctor" };
  return { kind: "park", gate: "budget-exhausted" };
}

export type LedgerAction = "retry" | "doctor" | "park";

export interface LedgerEntry {
  itemNumber: number;
  kind: FailureKind;
  action: LedgerAction;
  attempt: number;
  at: string;
  reason: string;
  afterMs?: number;
  adjust?: RecoveryAdjust;
}

const RECOVERY_SENTINEL = /<!-- sandcastle:recovery kind=([a-z-]+) n=(\d+) -->/g;

export function recoverySentinel(kind: FailureKind, attempt: number): string {
  return `<!-- sandcastle:recovery kind=${kind} n=${attempt} -->`;
}

/** When a retry fires, as prose: "now", "in Ns" or "in Nm". */
export function minutesText(ms: number): string {
  if (ms === 0) return "now";
  if (ms < MINUTE) return `in ${Math.ceil(ms / 1000)}s`;
  return `in ${Math.round(ms / MINUTE)}m`;
}

export function recoveryComment(entry: { kind: FailureKind; attempt: number; retries: number; reason: string; afterMs: number; adjust: RecoveryAdjust }): string {
  const adjust = entry.adjust === "none" ? "" : ` (${entry.adjust})`;
  return (
    `${recoverySentinel(entry.kind, entry.attempt)}\n` +
    `sandcastle auto-retry ${entry.attempt}/${entry.retries} after ${entry.kind}: ${entry.reason} — retrying ${minutesText(entry.afterMs)}${adjust}.`
  );
}

export interface RecoveryRecord {
  kind: FailureKind;
  attempt: number;
}

export function recoveryRecordsIn(text: string): RecoveryRecord[] {
  const records: RecoveryRecord[] = [];
  for (const match of text.matchAll(RECOVERY_SENTINEL)) {
    const kind = match[1];
    if (!isFailureKind(kind)) continue;
    records.push({ kind, attempt: Number(match[2]) });
  }
  return records;
}

/** Highest recorded attempt per kind: a crash-resumed run continues counting where it stopped. */
export function attemptsByKind(records: readonly RecoveryRecord[]): Partial<Record<FailureKind, number>> {
  const attempts: Partial<Record<FailureKind, number>> = {};
  for (const record of records) attempts[record.kind] = Math.max(attempts[record.kind] ?? 0, record.attempt);
  return attempts;
}
