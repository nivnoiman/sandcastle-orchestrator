import { fencedBlock } from "../markdown.js";
import type { TargetRepo } from "../model/runModel.js";
import { isFailureKind, type FailureKind } from "./failureKind.js";
import type { HumanGate } from "./humanGate.js";

export const RISKS = ["low", "medium", "high", "critical"] as const;
export type Risk = (typeof RISKS)[number];

export const DOCTOR_ACTIONS = ["retry", "retry-with-brief", "split", "apply-default", "merge-infra-only", "escalate"] as const;
export type DoctorAction = (typeof DOCTOR_ACTIONS)[number];

/** The Doctor's diagnosis of a failure the recovery policy could not cure (ADR 0005). Every verdict states its risk and reasoning. */
export type DoctorVerdict = { risk: Risk; why: string } & (
  | { action: "retry" }
  | { action: "retry-with-brief"; brief: string }
  | { action: "split"; humanTitle: string; humanBody: string; strippedCriteria: string[] }
  | { action: "apply-default"; decision: string }
  | { action: "merge-infra-only"; evidence: string }
  | { action: "escalate"; gate: HumanGate; question: string }
);

export interface DoctorRequest {
  itemNumber: number;
  stage: string;
  repo: TargetRepo;
  branch: string;
  integrationBranch: string;
  failureKind: FailureKind;
  reason: string;
  detail: string | undefined;
  round: number;
  attempts: number;
}

export function isRisk(value: unknown): value is Risk {
  return typeof value === "string" && (RISKS as readonly string[]).includes(value);
}

export function isDoctorAction(value: unknown): value is DoctorAction {
  return typeof value === "string" && (DOCTOR_ACTIONS as readonly string[]).includes(value);
}

const RISK_GATED_ACTIONS: ReadonlySet<DoctorAction> = new Set(["merge-infra-only", "split", "apply-default"]);

/** A high or critical risk never acts on its own: the engine escalates it to a human instead. */
export function gateRisk(verdict: DoctorVerdict): DoctorVerdict {
  if (verdict.risk !== "high" && verdict.risk !== "critical") return verdict;
  if (!RISK_GATED_ACTIONS.has(verdict.action)) return verdict;
  return {
    risk: verdict.risk,
    why: verdict.why,
    action: "escalate",
    gate: "high-risk",
    question: `The Doctor proposed "${verdict.action}" at ${verdict.risk} risk — approve it or decide otherwise: ${verdict.why}`,
  };
}

function actionSummary(verdict: DoctorVerdict): string {
  switch (verdict.action) {
    case "retry":
      return "retry the stage as is";
    case "retry-with-brief":
      return `send it back to develop with this brief: ${verdict.brief}`;
    case "split":
      return `split the human step "${verdict.humanTitle}" into its own issue and retry the rest`;
    case "apply-default":
      return `apply the default decision: ${verdict.decision}`;
    case "merge-infra-only":
      return `merge — the red check is infrastructure only: ${verdict.evidence}`;
    case "escalate":
      return `ask a human (${verdict.gate}): ${verdict.question}`;
  }
}

export function doctorSentinel(round: number, kind: FailureKind): string {
  return `<!-- sandcastle:doctor round=${round} kind=${kind} -->`;
}

export function riskLine(verdict: DoctorVerdict): string {
  return `Risk: **${verdict.risk}** — ${verdict.why}`;
}

export function doctorComment(round: number, kind: FailureKind, verdict: DoctorVerdict): string {
  return [
    doctorSentinel(round, kind),
    `**sandcastle Doctor** (round ${round}, after ${kind}) — ${actionSummary(verdict)}.`,
    "",
    riskLine(verdict),
    "",
    fencedBlock(JSON.stringify(verdict, null, 2), "json"),
  ].join("\n");
}

const DOCTOR_SENTINEL = /<!-- sandcastle:doctor round=(\d+)(?: kind=([a-z-]+))? -->/g;

export interface DoctorRecord {
  round: number;
  kind: FailureKind | undefined;
}

export function doctorRecordsIn(text: string): DoctorRecord[] {
  return [...text.matchAll(DOCTOR_SENTINEL)].map((match) => ({
    round: Number(match[1]),
    kind: isFailureKind(match[2]) ? match[2] : undefined,
  }));
}
