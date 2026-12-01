import { isDoctorAction, isRisk, type DoctorVerdict } from "../../engine/doctor.js";
import { isHumanGate } from "../../engine/humanGate.js";
import { jsonLines } from "../agentFailure.js";
import { messageOf } from "../../messageOf.js";

export type VerdictReading = { verdict: DoctorVerdict } | { error: string };

const JSON_FENCE = /(`{3,})json[^\n]*\n([\s\S]*?)\n\1/g;

/** The agent's final answer: claude's `result` event when the output is stream-json, else the raw text. */
export function agentResultText(stdout: string): string {
  const results = jsonLines(stdout).filter((event) => event["type"] === "result" && typeof event["result"] === "string");
  const last = results.at(-1);
  return last ? String(last["result"]) : stdout;
}

export function lastJsonFence(text: string): string | undefined {
  return [...text.matchAll(JSON_FENCE)].at(-1)?.[2];
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`"${field}" must be a non-empty string`);
  return value.trim();
}

function textList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`"${field}" must be a non-empty array of strings`);
  return value.map((entry, index) => text(entry, `${field}[${index}]`));
}

function verdictFrom(raw: unknown): DoctorVerdict {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("the verdict must be a JSON object");
  const fields = raw as Record<string, unknown>;
  const risk = fields["risk"];
  if (!isRisk(risk)) throw new Error(`"risk" must be low, medium, high or critical, got ${JSON.stringify(risk)}`);
  const why = text(fields["why"], "why");
  const action = fields["action"];
  if (!isDoctorAction(action)) throw new Error(`"action" ${JSON.stringify(action)} is not a Doctor action`);
  switch (action) {
    case "retry":
      return { risk, why, action };
    case "retry-with-brief":
      return { risk, why, action, brief: text(fields["brief"], "brief") };
    case "split":
      return {
        risk,
        why,
        action,
        humanTitle: text(fields["humanTitle"], "humanTitle"),
        humanBody: text(fields["humanBody"], "humanBody"),
        strippedCriteria: textList(fields["strippedCriteria"], "strippedCriteria"),
      };
    case "apply-default":
      return { risk, why, action, decision: text(fields["decision"], "decision") };
    case "merge-infra-only":
      return { risk, why, action, evidence: text(fields["evidence"], "evidence") };
    case "escalate": {
      const gate = fields["gate"];
      if (!isHumanGate(gate)) throw new Error(`"gate" ${JSON.stringify(gate)} is not a human gate`);
      return { risk, why, action, gate, question: text(fields["question"], "question") };
    }
  }
}

/** The verdict is the last ```json fence of the Doctor's final answer; anything unreadable is an error, never a guess. */
export function readDoctorVerdict(stdout: string): VerdictReading {
  const fence = lastJsonFence(agentResultText(stdout));
  if (fence === undefined) return { error: "the Doctor's answer had no ```json verdict fence" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fence);
  } catch (cause) {
    return { error: `the Doctor's verdict is not valid JSON: ${messageOf(cause)}` };
  }
  try {
    return { verdict: verdictFrom(parsed) };
  } catch (cause) {
    return { error: `the Doctor's verdict is malformed: ${messageOf(cause)}` };
  }
}
