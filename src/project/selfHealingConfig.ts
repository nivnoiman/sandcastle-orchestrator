import { messageOf } from "../messageOf.js";
import { FAILURE_KINDS, isFailureKind } from "../engine/failureKind.js";
import { DEFAULT_RECOVERY, RECOVERY_ADJUSTS, type PolicyOverride, type PolicyOverrides, type RecoverySettings } from "../engine/recovery.js";

export const TOOL_TIMEOUT_DEFAULT = 3600;
export const STAGE_WALL_CLOCK_DEFAULT = 10_800;
/** Longest delay a Node timer holds (2^31-1 ms); a larger one fires at once. */
export const MAX_TIMER_SECONDS = Math.floor(0x7fffffff / 1000);

/** config.json keys of the self-healing engine (ADR 0005). */
export interface SelfHealingConfig {
  /** Claude Code's Bash tool timeout inside agent containers; separate from the idle timeout. */
  toolTimeoutSeconds: number;
  /** Hard stop for one agent or check command, however busy it looks. */
  stageWallClockSeconds: number;
  recovery: RecoverySettings;
  /** Per repo: regex sources whose match in a red check's output marks the failure a flake, retried instead of reworked. */
  flakeSignatures: Record<string, string[]>;
  /** Fallback wait before a held spike's `## Default if unanswered` applies; undefined never applies one without `default_after`. */
  spikeDefaultAfterHours: number | undefined;
  /** `sandcastle resume-all` (the logon task) relaunches this project's in-flight runs. */
  resumeOnBoot: boolean;
}

type Json = Record<string, unknown>;

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveSeconds(raw: Json, key: keyof SelfHealingConfig, fallback: number): number {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_TIMER_SECONDS) {
    throw new Error(`${key} must be a whole number of seconds from 1 to ${MAX_TIMER_SECONDS}, got ${JSON.stringify(value)}`);
  }
  return value;
}

function wholeNumber(raw: unknown, key: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new Error(`${key} must be a whole number ≥ 0, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

function parsePolicy(raw: unknown, key: string): PolicyOverride {
  if (!isJson(raw)) throw new Error(`${key} must be an object`);
  const override: PolicyOverride = {};
  if (raw["retries"] !== undefined) override.retries = wholeNumber(raw["retries"], `${key}.retries`);
  if (raw["backoffMs"] !== undefined) {
    const backoff = raw["backoffMs"];
    if (!Array.isArray(backoff)) throw new Error(`${key}.backoffMs must be an array of milliseconds`);
    override.backoffMs = backoff.map((value, index) => wholeNumber(value, `${key}.backoffMs[${index}]`));
  }
  const adjust = raw["adjust"];
  if (adjust !== undefined) {
    const known = RECOVERY_ADJUSTS.find((candidate) => candidate === adjust);
    if (!known) throw new Error(`${key}.adjust must be one of ${RECOVERY_ADJUSTS.join(", ")}, got ${JSON.stringify(adjust)}`);
    override.adjust = known;
  }
  const then = raw["then"];
  if (then !== undefined) {
    if (then !== "doctor" && then !== "park") throw new Error(`${key}.then must be "doctor" or "park", got ${JSON.stringify(then)}`);
    override.then = then;
  }
  return override;
}

function parsePolicies(raw: unknown): PolicyOverrides {
  if (raw === undefined) return {};
  if (!isJson(raw)) throw new Error("recovery.policies must be an object keyed by failure kind");
  const policies: PolicyOverrides = {};
  for (const [kind, value] of Object.entries(raw)) {
    if (!isFailureKind(kind)) throw new Error(`recovery.policies.${kind} is not a failure kind (${FAILURE_KINDS.join(", ")})`);
    policies[kind] = parsePolicy(value, `recovery.policies.${kind}`);
  }
  return policies;
}

export function parseRecovery(raw: unknown): RecoverySettings {
  if (raw === undefined) return DEFAULT_RECOVERY;
  if (!isJson(raw)) throw new Error("recovery must be an object");
  const enabled = raw["enabled"] ?? DEFAULT_RECOVERY.enabled;
  if (typeof enabled !== "boolean") throw new Error(`recovery.enabled must be true or false, got ${JSON.stringify(enabled)}`);
  const budget = raw["runBudget"];
  return {
    enabled,
    runBudget: budget === undefined ? undefined : wholeNumber(budget, "recovery.runBudget"),
    policies: parsePolicies(raw["policies"]),
  };
}

function parseFlakeSignatures(raw: unknown): Record<string, string[]> {
  if (raw === undefined) return {};
  if (!isJson(raw)) throw new Error("flakeSignatures must be an object keyed by repo");
  const signatures: Record<string, string[]> = {};
  for (const [repo, patterns] of Object.entries(raw)) {
    if (!Array.isArray(patterns) || !patterns.every((pattern) => typeof pattern === "string")) {
      throw new Error(`flakeSignatures.${repo} must be an array of regex strings`);
    }
    for (const pattern of patterns) {
      try {
        new RegExp(pattern, "m");
      } catch (cause) {
        throw new Error(`flakeSignatures.${repo} has an invalid regex ${JSON.stringify(pattern)}: ${messageOf(cause)}`);
      }
    }
    signatures[repo] = [...patterns];
  }
  return signatures;
}

function flag(raw: Json, key: keyof SelfHealingConfig, fallback: boolean): boolean {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${key} must be true or false, got ${JSON.stringify(value)}`);
  return value;
}

function positiveHours(raw: Json, key: keyof SelfHealingConfig): number | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${key} must be a positive number of hours, got ${JSON.stringify(value)}`);
  }
  return value;
}

export function parseSelfHealing(raw: Json): SelfHealingConfig {
  return {
    toolTimeoutSeconds: positiveSeconds(raw, "toolTimeoutSeconds", TOOL_TIMEOUT_DEFAULT),
    stageWallClockSeconds: positiveSeconds(raw, "stageWallClockSeconds", STAGE_WALL_CLOCK_DEFAULT),
    recovery: parseRecovery(raw["recovery"]),
    flakeSignatures: parseFlakeSignatures(raw["flakeSignatures"]),
    spikeDefaultAfterHours: positiveHours(raw, "spikeDefaultAfterHours"),
    resumeOnBoot: flag(raw, "resumeOnBoot", true),
  };
}
