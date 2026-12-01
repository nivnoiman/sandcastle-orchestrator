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
}

type Json = Record<string, unknown>;

function positiveSeconds(raw: Json, key: keyof SelfHealingConfig, fallback: number): number {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_TIMER_SECONDS) {
    throw new Error(`${key} must be a whole number of seconds from 1 to ${MAX_TIMER_SECONDS}, got ${JSON.stringify(value)}`);
  }
  return value;
}

export function parseSelfHealing(raw: Json): SelfHealingConfig {
  return {
    toolTimeoutSeconds: positiveSeconds(raw, "toolTimeoutSeconds", TOOL_TIMEOUT_DEFAULT),
    stageWallClockSeconds: positiveSeconds(raw, "stageWallClockSeconds", STAGE_WALL_CLOCK_DEFAULT),
  };
}
