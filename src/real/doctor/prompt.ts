import type { DoctorRequest } from "../../engine/doctor.js";
import { DOCTOR_ACTIONS, RISKS } from "../../engine/doctor.js";
import { HUMAN_GATES } from "../../engine/humanGate.js";
import { boundedTail, fencedBlock } from "../../markdown.js";
import type { ResolvePromptContext } from "../promptBuilder.js";

export const DOCTOR_DETAIL_LIMIT = 6000;
export const DOCTOR_BODY_LIMIT = 8000;

export interface DoctorPromptInput {
  request: DoctorRequest;
  context: ResolvePromptContext;
  pullRequestBody: string | undefined;
  commitSubjects: readonly string[];
}

const VERDICT_SHAPES = [
  '{"risk":"low","why":"…","action":"retry"}',
  '{"risk":"low","why":"…","action":"retry-with-brief","brief":"what the developer must do differently"}',
  '{"risk":"medium","why":"…","action":"split","humanTitle":"…","humanBody":"…","strippedCriteria":["exact criterion line to remove from the item"]}',
  '{"risk":"low","why":"…","action":"apply-default","decision":"the default the item states for an unanswered question"}',
  '{"risk":"low","why":"…","action":"merge-infra-only","evidence":"why the red check is infrastructure, not this change"}',
  '{"risk":"high","why":"…","action":"escalate","gate":"decision","question":"the one question a human must answer"}',
];

export function buildDoctorPrompt(input: DoctorPromptInput): string {
  const { request, context, pullRequestBody, commitSubjects } = input;
  const detail = request.detail?.trim() ? fencedBlock(boundedTail(request.detail.trim(), DOCTOR_DETAIL_LIMIT)) : "(no output was captured)";
  const commits = commitSubjects.length > 0 ? commitSubjects.map((subject) => `- ${subject}`).join("\n") : "- (none)";
  const pullRequest = pullRequestBody ? fencedBlock(boundedTail(pullRequestBody, DOCTOR_BODY_LIMIT), "markdown") : "(no pull request yet)";
  return [
    "# sandcastle Doctor",
    "",
    `You are diagnosing why work item #${request.itemNumber} "${context.item.title}" keeps failing. Sandcastle already retried it ${request.attempts} time(s) by policy; this is Doctor round ${request.round}.`,
    "You are read-only: this container holds a throwaway copy of the item branch. Read code, logs and git history; never commit, push, or edit tracker issues.",
    "",
    "## The failure",
    `- stage: ${request.stage}`,
    `- failure kind: ${request.failureKind}`,
    `- reason: ${request.reason}`,
    `- branch: ${request.branch} (integration branch ${request.integrationBranch}, repo ${request.repo})`,
    "",
    "Last output:",
    detail,
    "",
    "## The item",
    fencedBlock(boundedTail(context.item.body, DOCTOR_BODY_LIMIT), "markdown"),
    "",
    "## Commits on the branch",
    commits,
    "",
    "## Pull request",
    pullRequest,
    "",
    "## Your verdict",
    "Pick the least risky action that unblocks the item without a human, and say plainly how risky it is and why:",
    "- `retry` — the cause was transient or environmental and is gone.",
    "- `retry-with-brief` — the developer took a wrong turn; give the brief a fresh developer needs.",
    "- `split` — part of the item needs a human (an account, a secret, a vendor step). Name that human step and the exact acceptance-criterion lines to strip so the rest can ship.",
    "- `apply-default` — the item waits on a question its own text already answers with a default; apply it.",
    "- `merge-infra-only` — the change is done and only infrastructure is red (a flaky service, a CI outage), with evidence.",
    "- `escalate` — only a human can decide; ask exactly one question.",
    "",
    `Risk is one of ${RISKS.join(", ")}. High or critical risk on split, apply-default or merge-infra-only is escalated to a human automatically. Escalation gates: ${HUMAN_GATES.join(", ")}.`,
    "",
    "End your answer with exactly one ```json fence holding the verdict, in one of these shapes:",
    fencedBlock(VERDICT_SHAPES.join("\n"), "text"),
    `Allowed actions: ${DOCTOR_ACTIONS.join(", ")}. Write a short human-readable diagnosis above the fence.`,
  ].join("\n");
}
