import { setTimeout as sleep } from "node:timers/promises";
import type { UiSink } from "../engine/adapters.js";
import { Engine } from "../engine/engine.js";
import { HOUR_MS } from "../engine/spike.js";
import { createRunReader, ensureLocalRemote, localIssueStore } from "../tracker/index.js";
import type { RunModel } from "../model/runModel.js";
import { activeProject, integrationBase, type ProjectConfig } from "../project/projectConfig.js";
import { WatchLoop } from "../watch/pollDriver.js";
import { createRealAdapters } from "./adapters.js";
import { AttemptLogStore } from "./attemptLog.js";
import type { AuthRecheck } from "./authHold.js";
import { controlPlaneHost, type ControlPlaneHost, type ControlPlaneOptions } from "./controlPlane.js";
import { createVerifyHarness } from "./featureVerify/verifyStrategy.js";
import { RecheckLedger } from "./featureVerify/recheck.js";
import type { FeatureFixBrief, FeatureRound } from "./featureVerify/featureBrief.js";
import { FEATURE_FIX_STAGE, runFeatureFix, runFeatureVerifyLoop } from "./featureVerify/featureRework.js";
import type { FeatureRecheck } from "./featureVerify/focusedRecheck.js";
import {
  idleFeatureVerify,
  involvedRepos,
  runFeatureVerify,
  type FeatureVerifyStatus,
} from "./featureVerify/runFeatureVerify.js";
import type { OrchestratorConfig } from "./env.js";
import { resolveAgent } from "./agents/index.js";
import { loadMemories } from "./memories.js";
import { DockerIntegrationHarness } from "./integrationHarness.js";
import { createHoldGate } from "./holdGate.js";
import { idlePolish, POLISH_COMMAND_FILES, runPolish, type PolishStatus } from "./polish/runPolish.js";
import { staleSkills } from "../skills/install.js";
import { TOOL_DIR } from "./paths.js";
import { assertPreflight } from "./preflight.js";
import { collectResumeEvidence } from "./resumeEvidence.js";
import { RunContext } from "./runContext.js";
import { messageOf } from "../messageOf.js";

export interface ParentRunOptions {
  model: RunModel;
  workerCap: number;
  pollIntervalSeconds: number;
  skipVerify?: boolean | undefined;
  log: (message: string) => void;
  ui?: UiSink | undefined;
  onSnapshotApplied?: ((engine: Engine) => void) | undefined;
}

export type RealRunOptions = ParentRunOptions & Pick<ControlPlaneOptions, "hubRepo" | "idleTimeoutSeconds" | "skipGc">;

export interface RealRun {
  engine: Engine;
  config: OrchestratorConfig;
  finished: Promise<void>;
  featureVerify(): FeatureVerifyStatus;
  polish(): PolishStatus;
  logs: AttemptLogStore;
  recheckAuth(): Promise<AuthRecheck>;
  tick(): void;
  stop(): void;
}

function withProjectAtRunStart(shared: OrchestratorConfig, project: ProjectConfig): OrchestratorConfig {
  return {
    ...shared,
    agents: project.agents,
    stages: project.stages,
    stageChecks: Object.fromEntries(Object.entries(shared.stageChecks).map(([repo, checks]) => [repo, project.repos[repo]?.stageChecks ?? checks])),
  };
}

export function startRealRun(options: RealRunOptions): Promise<RealRun> {
  const host = controlPlaneHost({
    hubRepo: options.hubRepo,
    idleTimeoutSeconds: options.idleTimeoutSeconds,
    skipGc: options.skipGc,
    globalCap: options.workerCap,
    log: options.log,
  });
  return startParentRun(host, options);
}

export async function startParentRun(host: ControlPlaneHost, options: ParentRunOptions): Promise<RealRun> {
  const { model, log } = options;
  const lease = host.acquire();
  const { plane } = lease;
  const { runner, fs, layout, verifyMutex } = plane;
  const config = withProjectAtRunStart(plane.config, activeProject());
  lease.track(config);
  let engineRef: Engine | undefined;
  const slots = plane.broker.slotsFor({ refill: () => engineRef?.refill() });

  try {
    if (activeProject().tracker === "local") {
      const remote = { runner, fs, layout, integrationBase: integrationBase(), log };
      for (const repo of new Set(model.items.map((item) => item.repo))) ensureLocalRemote(remote, repo);
    }
    await assertPreflight({
      runner,
      fs,
      layout,
      config,
      model,
      skipVerify: options.skipVerify === true,
      ...(config.tracker === "local" ? { localStore: localIssueStore(activeProject()) } : {}),
      claudeHomeInUse: lease.shared,
      skillsCheck: () => staleSkills({ sourceRoot: TOOL_DIR, claudeDir: layout.claudeDir }),
      log,
    });

    const context = new RunContext(model, {
      loadMemories: (slugs) => loadMemories(fs, layout, slugs),
      hubRepo: config.hubRepo,
      tracker: config.tracker,
    });
    for (const item of model.items) context.memories(item.number);

    const logs = new AttemptLogStore({ fs, layout, parentNumber: model.parentNumber });
    const bundle = createRealAdapters({ runner, fs, layout, config, context, log, ui: options.ui, logs });
    const engine = new Engine(model, bundle.adapters, {
      workerCap: options.workerCap,
      reworkLimit: config.reworkLimit,
      stages: config.stages,
      slots,
      hold: plane.hold,
      recovery: activeProject().selfHealing.recovery,
      spikeDefaultAfterMs: hoursToMs(activeProject().selfHealing.spikeDefaultAfterHours),
    });
    engineRef = engine;
    bundle.attach(engine);
    lease.attach(engine);

    log(
      `sandcastle — ${model.title} (#${model.parentNumber}) → ${model.integrationBranch},` +
        ` cap ${options.workerCap}, idle ${config.idleTimeoutSeconds}s`,
    );
    const evidence = collectResumeEvidence(model, {
      stageLabels: (itemNumber) => bundle.gh.stageLabels(itemNumber),
      remoteRefExists: (repo, branch) => bundle.git.remoteRefExists(repo, branch),
      findPullRequest: (repo, branch, baseBranch) => bundle.gh.findPullRequest(repo, branch, baseBranch),
      issueComments: (itemNumber) => bundle.gh.issueComments(itemNumber),
      warn: bundle.adapters.ui.warn,
    });
    if (evidence.some((entry) => entry.stageLabels.length > 0 || entry.auditedStageIndex > 0)) {
      log("[resume] items already in flight — placing them from their labels and pull-request audit trail");
      engine.resumeFrom(evidence);
    } else {
      engine.start();
    }

    const warn = bundle.adapters.ui.warn;

    const tick = (): void => {
      engine.tick(Date.now());
    };

    const pollEngine = (): void => {
      tick();
      plane.pollAuth();
    };

    const pollIntervalMs = options.pollIntervalSeconds * 1000;
    let stopped = false;

    const runReader = createRunReader(activeProject(), config.hubRepo);
    const watch = new WatchLoop({
      fetchSnapshot: () => runReader.fetchRunSnapshot(model.parentNumber),
      engine: {
        applySnapshot: (next) => {
          context.update(next);
          bundle.gh.flushPendingLabels();
          engine.applySnapshot(next);
          pollEngine();
          options.onSnapshotApplied?.(engine);
        },
      },
      intervalMs: pollIntervalMs,
      stopWhen: () => engine.complete(),
      onInvalidSnapshot: (errors) =>
        warn(model.parentNumber, `parent issue no longer satisfies the publish contract, ignoring this poll: ${errors.join("; ")}`),
      onError: (error) => warn(model.parentNumber, `poll failed: ${error.message}`),
    });

    const awaitHold = createHoldGate({
      hold: plane.hold,
      poll: pollEngine,
      sleep,
      intervalMs: pollIntervalMs,
      stopped: () => stopped,
      log,
    });

    let verifyStatus = idleFeatureVerify();

    const featureVerify = async (): Promise<void> => {
      if (!engine.complete()) {
        log("[feature-verify] the run ended with items still open — feature verify did not run");
        return;
      }
      if (options.skipVerify) {
        verifyStatus = idleFeatureVerify("skipped");
        log(
          "[feature-verify] SKIPPED by --skip-verify — no throwaway environment, no report on the parent," +
            ` and no ${model.integrationBranch} → ${integrationBase()} pull request was opened`,
        );
        return;
      }
      verifyStatus = idleFeatureVerify("running");
      const verifyModel = context.runModel();
      const recheckLedger = new RecheckLedger();
      const verifyRound = (round: FeatureRound, recheck: FeatureRecheck | undefined) =>
        runFeatureVerify({
          harness: createVerifyHarness({
            runner,
            fs,
            layout,
            config,
            git: bundle.git,
            parentNumber: model.parentNumber,
            logs,
            feature: model.feature,
            integrationBranch: model.integrationBranch,
            involvedRepos: involvedRepos(verifyModel),
            log,
            recheckLedger,
          }),
          gh: bundle.gh,
          model: verifyModel,
          hubRepo: config.hubRepo,
          tracker: config.tracker,
          rework: round,
          recheck,
          log,
          warn,
        });
      const verify = (round: FeatureRound, recheck: FeatureRecheck | undefined) => {
        const rework = verifyStatus.rework;
        if (verifyMutex.busy()) {
          verifyStatus = { ...idleFeatureVerify("waiting"), rework };
          log("[feature-verify] another parent's Feature Verify holds the verify environment — waiting for it");
        }
        return verifyMutex.runExclusive(() => {
          verifyStatus = { ...idleFeatureVerify("running"), rework };
          return verifyRound(round, recheck);
        });
      };
      const fix = (briefs: readonly FeatureFixBrief[], round: FeatureRound) =>
        runFeatureFix({
          harness: new DockerIntegrationHarness({
            agent: { stage: FEATURE_FIX_STAGE, agent: resolveAgent(config, "feature-fix"), requiredCommands: [] },
            runner,
            fs,
            layout,
            config,
            git: bundle.git,
            parentNumber: model.parentNumber,
            integrationBranch: model.integrationBranch,
            log,
            logs,
          }),
          model: verifyModel,
          hubRepo: config.hubRepo,
          briefs,
          round,
          awaitHold,
          warn,
        });
      try {
        verifyStatus = await runFeatureVerifyLoop({
          gh: bundle.gh,
          model: verifyModel,
          limit: config.featureReworkLimit,
          recheckMode: config.featureRecheck,
          verify,
          fix,
          awaitHold,
          onStatus: (status) => {
            verifyStatus = status;
          },
          log,
          warn,
        });
      } catch (cause) {
        const reason = messageOf(cause);
        verifyStatus = { ...idleFeatureVerify("red"), reason };
        warn(model.parentNumber, `feature verify crashed: ${reason}`);
      }
    };

    let polishStatus = idlePolish();

    const polish = async (): Promise<void> => {
      if (!engine.complete()) return;
      if (options.skipVerify) {
        polishStatus = idlePolish("skipped", `feature verify was skipped, so no integration → ${integrationBase()} pull request exists`);
        return;
      }
      if (verifyStatus.phase !== "green") return;
      polishStatus = idlePolish("running");
      const harness = new DockerIntegrationHarness({
        agent: { stage: "polish", agent: resolveAgent(config, "polish"), requiredCommands: POLISH_COMMAND_FILES },
        runner,
        fs,
        layout,
        config,
        git: bundle.git,
        parentNumber: model.parentNumber,
        integrationBranch: model.integrationBranch,
        log,
        logs,
      });
      try {
        polishStatus = await runPolish({ harness, gh: bundle.gh, model: context.runModel(), hubRepo: config.hubRepo, tracker: config.tracker, awaitHold, log, warn });
      } catch (cause) {
        const reason = messageOf(cause);
        polishStatus = idlePolish("reverted", reason);
        warn(model.parentNumber, `polish crashed: ${reason}`);
      }
    };

    const finished = watch
      .run()
      .finally(() => slots.detach())
      .then(featureVerify)
      .then(polish)
      .finally(() => lease.release());

    const stop = (): void => {
      stopped = true;
      watch.stop();
      slots.detach();
    };

    return { engine, config, finished, featureVerify: () => verifyStatus, polish: () => polishStatus, logs, recheckAuth: () => plane.recheckAuth(), tick, stop };
  } catch (cause) {
    slots.detach();
    lease.release();
    throw cause;
  }
}

function hoursToMs(hours: number | undefined): number | undefined {
  return hours === undefined ? undefined : hours * HOUR_MS;
}
