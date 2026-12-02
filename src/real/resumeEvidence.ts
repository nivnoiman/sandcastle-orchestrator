import { itemBranch } from "../engine/engine.js";
import { auditedStageIndex, resumePlacement, type ResumeEvidence } from "../engine/resume.js";
import { parkRecordsIn } from "../engine/parkComment.js";
import { attemptsByKind, recoveryRecordsIn, type RecoveryRecord } from "../engine/recovery.js";
import { doctorRecordsIn } from "../engine/doctor.js";
import type { FailureKind } from "../engine/failureKind.js";
import type { StageLabel } from "../engine/adapters.js";
import { activeStageChain, type StageSpec } from "../engine/stageChain.js";
import type { RunModel, TargetRepo } from "../model/runModel.js";
import type { PullRequestRef } from "./ghClient.js";
import { hasPrSection, reworkBriefsIn } from "./stageAudit.js";
import { messageOf } from "../messageOf.js";

export interface ResumeEvidenceSources {
  stageLabels(itemNumber: number): StageLabel[];
  remoteRefExists(repo: TargetRepo, branch: string): boolean;
  findPullRequest(repo: TargetRepo, branch: string, baseBranch?: string): PullRequestRef | undefined;
  /** The item's hub comments, oldest first: the recovery and park sentinels a crash must not forget. */
  issueComments?(itemNumber: number): string[];
  warn(itemNumber: number, message: string): void;
}

/** Recovery attempts since the latest park, plus that park: a readmitted item starts a fresh recovery budget. */
export function sentinelEvidence(comments: readonly string[]): Pick<ResumeEvidence, "recoveryAttempts" | "doctorConsulted" | "park"> {
  let lastPark: ResumeEvidence["park"];
  let records: RecoveryRecord[] = [];
  let consulted: FailureKind[] = [];
  for (const comment of comments) {
    const parks = parkRecordsIn(comment);
    if (parks.length > 0) {
      lastPark = parks.at(-1);
      records = [];
      consulted = [];
    }
    records.push(...recoveryRecordsIn(comment));
    for (const doctor of doctorRecordsIn(comment)) {
      if (doctor.kind && !consulted.includes(doctor.kind)) consulted.push(doctor.kind);
    }
  }
  return {
    recoveryAttempts: attemptsByKind(records),
    ...(consulted.length > 0 ? { doctorConsulted: consulted } : {}),
    ...(lastPark ? { park: lastPark } : {}),
  };
}

function commentsOf(sources: ResumeEvidenceSources, itemNumber: number): string[] {
  if (!sources.issueComments) return [];
  try {
    return sources.issueComments(itemNumber);
  } catch (cause) {
    sources.warn(itemNumber, `could not read its hub comments to restore recovery counters: ${messageOf(cause)}`);
    return [];
  }
}

export function collectResumeEvidence(
  model: RunModel,
  sources: ResumeEvidenceSources,
  chain: readonly StageSpec[] = activeStageChain(),
): ResumeEvidence[] {
  const evidence: ResumeEvidence[] = [];
  for (const item of model.items) {
    if (item.admission === "done") continue;
    const branch = itemBranch(item);
    const stageLabels = sources.stageLabels(item.number);
    const branchExists = sources.remoteRefExists(item.repo, branch);
    const pullRequest = branchExists ? sources.findPullRequest(item.repo, branch, model.integrationBranch) : undefined;
    const body = pullRequest?.body;
    const reworkBriefs = reworkBriefsIn(body ?? "");
    const entry: ResumeEvidence = {
      itemNumber: item.number,
      stageLabels,
      branchExists,
      pullRequestExists: pullRequest !== undefined,
      pullRequestMerged: false,
      auditedStageIndex: auditedStageIndex(body, hasPrSection, reworkBriefs.at(-1)?.round ?? 0, chain),
      reworkBriefs,
      ...sentinelEvidence(commentsOf(sources, item.number)),
    };
    evidence.push(trustable(entry, item.admission, sources, chain));
  }
  return evidence;
}

function trustable(
  entry: ResumeEvidence,
  admission: RunModel["items"][number]["admission"],
  sources: ResumeEvidenceSources,
  chain: readonly StageSpec[],
): ResumeEvidence {
  try {
    resumePlacement(entry, admission, chain);
    return entry;
  } catch (cause) {
    sources.warn(
      entry.itemNumber,
      `stage labels [${entry.stageLabels.join(", ")}] cannot be resumed from (${messageOf(cause)}) — placing it from its pull request instead`,
    );
    return { ...entry, stageLabels: [] };
  }
}
