export const TOOL_TIMEOUT_DEFAULT = 3600;
export const STAGE_WALL_CLOCK_DEFAULT = 10_800;

/** config.json keys of the self-healing engine (ADR 0005). */
export interface SelfHealingConfig {
  /** Claude Code's Bash tool timeout inside agent containers; separate from the idle timeout. */
  toolTimeoutSeconds: number;
  /** Hard stop for one agent or check command, however busy it looks. */
  stageWallClockSeconds: number;
}

type Json = Record<string, unknown>;

export function positiveSeconds(raw: unknown, key: string, fallback: number): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new Error(`${key} must be a positive whole number of seconds, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

export function parseSelfHealing(raw: Json): SelfHealingConfig {
  return {
    toolTimeoutSeconds: positiveSeconds(raw["toolTimeoutSeconds"], "toolTimeoutSeconds", TOOL_TIMEOUT_DEFAULT),
    stageWallClockSeconds: positiveSeconds(raw["stageWallClockSeconds"], "stageWallClockSeconds", STAGE_WALL_CLOCK_DEFAULT),
  };
}
