import { messageOf } from "../messageOf.js";
import type { LiveRun } from "../ui/liveRuns.js";

export const DOCKER_WAIT_MS = 180_000;
export const DOCKER_POLL_MS = 5_000;

export interface ResumableProject {
  dir: string;
  name: string;
}

/** What a project's config and state say about resuming it; `error` when its config does not load. */
export type ProjectResumeState = { resumeOnBoot: boolean; liveRuns: LiveRun[] } | { error: string };

export interface ResumeAllDeps {
  projects: readonly ResumableProject[];
  stateOf(project: ResumableProject): ProjectResumeState;
  dockerUp(): boolean;
  startDocker(): void;
  sleep(ms: number): Promise<void>;
  /** Relaunches one run through `sandcastle launch`; throws with the launch's own message when it fails. */
  launch(project: ResumableProject, run: LiveRun): void;
  log(message: string): void;
  dockerWaitMs?: number;
}

export interface ResumeAllReport {
  ok: boolean;
  dockerStarted: boolean;
  resumed: { project: string; parent: number }[];
  skipped: { project: string; reason: string }[];
  failed: { project: string; parent?: number; error: string }[];
}

interface ResumePlan {
  project: ResumableProject;
  runs: LiveRun[];
}

/** The logon task: start Docker Desktop if it is down, then relaunch every run that was in flight when the machine went down. */
export async function resumeAll(deps: ResumeAllDeps): Promise<ResumeAllReport> {
  const report: ResumeAllReport = { ok: true, dockerStarted: false, resumed: [], skipped: [], failed: [] };
  const plans = planResumes(deps, report);
  if (plans.length === 0) return finish(report);
  const docker = await ensureDocker(deps);
  report.dockerStarted = docker.started;
  if (docker.error !== undefined) {
    for (const plan of plans) report.failed.push({ project: plan.project.name, error: docker.error });
    return finish(report);
  }
  for (const plan of plans) {
    for (const run of plan.runs) launchRun(deps, report, plan.project, run);
  }
  return finish(report);
}

function planResumes(deps: ResumeAllDeps, report: ResumeAllReport): ResumePlan[] {
  const plans: ResumePlan[] = [];
  for (const project of deps.projects) {
    const state = deps.stateOf(project);
    if ("error" in state) {
      report.failed.push({ project: project.name, error: state.error });
      continue;
    }
    if (state.liveRuns.length === 0) continue;
    if (!state.resumeOnBoot) {
      report.skipped.push({ project: project.name, reason: "resumeOnBoot is false" });
      continue;
    }
    plans.push({ project, runs: state.liveRuns });
  }
  return plans;
}

async function ensureDocker(deps: ResumeAllDeps): Promise<{ started: boolean; error?: string }> {
  if (deps.dockerUp()) return { started: false };
  deps.log("docker is down — starting Docker Desktop");
  try {
    deps.startDocker();
  } catch (cause) {
    return { started: false, error: `could not start Docker Desktop: ${messageOf(cause)}` };
  }
  const waitMs = deps.dockerWaitMs ?? DOCKER_WAIT_MS;
  for (let waited = 0; waited < waitMs; waited += DOCKER_POLL_MS) {
    await deps.sleep(DOCKER_POLL_MS);
    if (deps.dockerUp()) return { started: true };
  }
  return { started: true, error: `docker did not come up within ${Math.round(waitMs / 1000)}s of starting Docker Desktop` };
}

function launchRun(deps: ResumeAllDeps, report: ResumeAllReport, project: ResumableProject, run: LiveRun): void {
  try {
    deps.launch(project, run);
    report.resumed.push({ project: project.name, parent: run.parent });
    deps.log(`resumed ${project.name} #${run.parent} (cap ${run.cap})`);
  } catch (cause) {
    report.failed.push({ project: project.name, parent: run.parent, error: messageOf(cause) });
  }
}

function finish(report: ResumeAllReport): ResumeAllReport {
  report.ok = report.failed.length === 0;
  return report;
}
