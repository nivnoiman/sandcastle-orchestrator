import type { HumanGate } from "../engine/humanGate.js";
import type { UiState } from "./state.js";

export const WAIT_UNTILS = ["attention", "complete"] as const;
export type WaitUntil = (typeof WAIT_UNTILS)[number];
export const WAIT_TIMEOUT_MAX_MS = 1_500_000;
/** `sandcastle wait` default: inside a 10-minute agent tool call. */
export const WAIT_CLI_TIMEOUT_MS = 540_000;

export interface GatedItem {
  number: number;
  parent: number;
  gate: HumanGate;
  question: string;
}

export interface WaitEvent {
  event: "gate" | "complete" | "timeout";
  items: GatedItem[];
}

export const WAIT_EXIT_CODES: Readonly<Record<WaitEvent["event"], number>> = { complete: 0, gate: 10, timeout: 2 };

/** `sandcastle wait`'s exit code for an answer from `/api/wait`; throws on anything but a known event. */
export function waitExitCode(event: unknown): number {
  const known = Object.entries(WAIT_EXIT_CODES).find(([name]) => name === event);
  if (known === undefined) throw new Error(`/api/wait answered an unknown event ${JSON.stringify(event)}`);
  return known[1];
}

export interface WaitQuery {
  until: WaitUntil;
  /** Only this run; every run on the control plane when undefined. */
  parent: number | undefined;
  /** Gates the caller already knows about, so a wait after reporting them blocks until something new needs a human. */
  ignore: ReadonlySet<number>;
}

export function isWaitUntil(value: unknown): value is WaitUntil {
  return WAIT_UNTILS.some((until) => until === value);
}

function runsOf(state: UiState, parent: number | undefined): UiState["runs"] {
  return state.runs.filter((run) => parent === undefined || run.parent.number === parent);
}

export function gatedItems(state: UiState, parent: number | undefined): GatedItem[] {
  return runsOf(state, parent).flatMap((run) =>
    run.items.flatMap((item) =>
      item.phase === "parked" && item.gate !== undefined
        ? [{ number: item.number, parent: run.parent.number, gate: item.gate, question: item.parkReason ?? "" }]
        : [],
    ),
  );
}

/**
 * Nothing left to start or advance: every run settled (Feature Verify and polish included, or stopped),
 * nothing queued and nothing still opening (`starting`: parents taken off the queue whose run is not in `state.runs` yet).
 */
export function allSettled(state: UiState, parent: number | undefined, starting: readonly number[]): boolean {
  const pending = [...state.queue, ...starting];
  const waiting = parent === undefined ? pending.length > 0 : pending.includes(parent);
  return !waiting && runsOf(state, parent).every((run) => run.settled);
}

/** The event a waiting caller should wake for now, or undefined to keep waiting. */
export function waitEvent(state: UiState, query: WaitQuery, starting: readonly number[]): WaitEvent | undefined {
  const gates = gatedItems(state, query.parent);
  if (allSettled(state, query.parent, starting)) return { event: "complete", items: gates };
  if (query.until !== "attention") return undefined;
  const fresh = gates.filter((item) => !query.ignore.has(item.number));
  return fresh.length > 0 ? { event: "gate", items: gates } : undefined;
}

export function timeoutEvent(state: UiState, parent: number | undefined): WaitEvent {
  return { event: "timeout", items: gatedItems(state, parent) };
}
