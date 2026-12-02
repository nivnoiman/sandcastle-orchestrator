export const HUMAN_GATES = ["decision", "credentials", "vendor-or-secret", "budget-exhausted", "high-risk"] as const;

/** Why a parked item truly needs a human; only a gated park pushes a notification (ADR 0005). */
export type HumanGate = (typeof HUMAN_GATES)[number];

export function isHumanGate(value: unknown): value is HumanGate {
  return typeof value === "string" && (HUMAN_GATES as readonly string[]).includes(value);
}
