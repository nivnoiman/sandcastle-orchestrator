import { boundedTail, fencedBlock } from "../markdown.js";
import { isFailureKind, type FailureKind } from "./failureKind.js";
import { isHumanGate, type HumanGate } from "./humanGate.js";

export const PARK_DETAIL_LIMIT = 3000;
const SENTINEL_REASON_LIMIT = 300;

export interface ParkRecord {
  reason: string;
  kind: FailureKind | undefined;
  gate: HumanGate | undefined;
}

const PARK_SENTINEL = /<!-- sandcastle:park kind="([^"]*)" gate="([^"]*)" reason="([^"]*)" -->/g;

function sentinelText(text: string): string {
  return text.replace(/"/g, "'").replace(/--+>?/g, "—").replace(/\s+/g, " ").slice(0, SENTINEL_REASON_LIMIT);
}

export function parkSentinel(reason: string, kind: FailureKind | undefined, gate: HumanGate | undefined): string {
  return `<!-- sandcastle:park kind="${kind ?? "none"}" gate="${gate ?? "none"}" reason="${sentinelText(reason)}" -->`;
}

export function parkComment(
  reason: string,
  detail: string | undefined,
  record: { kind?: FailureKind | undefined; gate?: HumanGate | undefined } = {},
): string {
  const headline =
    `sandcastle parked this item: ${reason}. ` +
    "Dependents stay blocked; flip ready-for-human back to ready-for-agent to re-queue.";
  const sentinel = parkSentinel(reason, record.kind, record.gate);
  const trimmed = detail?.trim();
  if (!trimmed) return `${headline}\n\n${sentinel}`;
  return `${headline}\n\n${sentinel}\n\n${fencedBlock(boundedTail(trimmed, PARK_DETAIL_LIMIT))}`;
}

export function parkRecordsIn(text: string): ParkRecord[] {
  return [...text.matchAll(PARK_SENTINEL)].map((match) => ({
    kind: isFailureKind(match[1]) ? match[1] : undefined,
    gate: isHumanGate(match[2]) ? match[2] : undefined,
    reason: match[3] ?? "",
  }));
}
