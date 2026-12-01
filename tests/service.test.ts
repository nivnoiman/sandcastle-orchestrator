import { describe, expect, it } from "vitest";
import { MemoryFileSystem } from "../src/real/fileSystem.js";
import { RecordingCommandRunner } from "../src/real/fakeCommandRunner.js";
import { resumeAll, type ProjectResumeState, type ResumeAllDeps } from "../src/service/resumeAll.js";
import { installArgs, installService, TASK_NAME, uninstallService } from "../src/service/taskScheduler.js";
import { liveRunsStore, readLiveRuns } from "../src/ui/liveRuns.js";

const PATH = "/p/.sandcastle/.live-runs.json";

describe("live runs record", () => {
  it("adds, replaces and removes runs, and refuses a corrupt file by name", () => {
    const fs = new MemoryFileSystem();
    const store = liveRunsStore(fs, PATH);
    store.add({ parent: 16, cap: 2 });
    store.add({ parent: 40, cap: 1 });
    store.add({ parent: 16, cap: 3 });
    expect(readLiveRuns(fs, PATH)).toEqual([{ parent: 40, cap: 1 }, { parent: 16, cap: 3 }]);
    store.remove(40);
    expect(readLiveRuns(fs, PATH)).toEqual([{ parent: 16, cap: 3 }]);
    fs.writeText(PATH, "{not json");
    expect(() => readLiveRuns(fs, PATH)).toThrow(/live-runs record .*\.live-runs\.json is corrupt .*delete it to reset/);
    fs.writeText(PATH, JSON.stringify([{ parent: 16, cap: 0 }]));
    expect(() => readLiveRuns(fs, PATH)).toThrow(/bad entry/);
    expect(() => store.add({ parent: 41, cap: 1 })).toThrow(/is corrupt/);
  });
});

function harness(states: Record<string, ProjectResumeState>, docker: { up: boolean; upAfterPolls?: number } = { up: true }) {
  const launched: string[] = [];
  let polls = 0;
  let started = false;
  const deps: ResumeAllDeps = {
    projects: Object.keys(states).map((name) => ({ dir: `/${name}`, name })),
    stateOf: (project) => states[project.name]!,
    dockerUp: () => {
      if (docker.up) return true;
      if (!started) return false;
      polls += 1;
      return docker.upAfterPolls !== undefined && polls >= docker.upAfterPolls;
    },
    startDocker: () => {
      started = true;
    },
    sleep: () => Promise.resolve(),
    launch: (project, run) => {
      if (run.parent === 99) throw new Error("no such parent");
      launched.push(`${project.name}#${run.parent}@${run.cap}`);
    },
    log: () => undefined,
    dockerWaitMs: 20_000,
  };
  return { deps, launched, started: () => started };
}

describe("resume-all", () => {
  it("relaunches every live run of projects that resume on boot", async () => {
    const { deps, launched, started } = harness({
      api: { resumeOnBoot: true, liveRuns: [{ parent: 16, cap: 2 }] },
      off: { resumeOnBoot: false, liveRuns: [{ parent: 7, cap: 1 }] },
      idle: { resumeOnBoot: true, liveRuns: [] },
    });
    const report = await resumeAll(deps);
    expect(launched).toEqual(["api#16@2"]);
    expect(report).toMatchObject({ ok: true, dockerStarted: false, skipped: [{ project: "off", reason: "resumeOnBoot is false" }] });
    expect(started()).toBe(false);
  });

  it("starts Docker Desktop when the daemon is down and waits for it", async () => {
    const { deps, launched } = harness({ api: { resumeOnBoot: true, liveRuns: [{ parent: 16, cap: 1 }] } }, { up: false, upAfterPolls: 2 });
    expect(await resumeAll(deps)).toMatchObject({ ok: true, dockerStarted: true });
    expect(launched).toEqual(["api#16@1"]);
  });

  it("fails every run when docker never comes up, and reports a launch or config failure", async () => {
    const down = harness({ api: { resumeOnBoot: true, liveRuns: [{ parent: 16, cap: 1 }] } }, { up: false });
    const report = await resumeAll(down.deps);
    expect(report.ok).toBe(false);
    expect(report.failed[0]?.error).toMatch(/docker did not come up within 20s/);
    expect(down.launched).toEqual([]);

    const mixed = harness({
      api: { resumeOnBoot: true, liveRuns: [{ parent: 99, cap: 1 }, { parent: 16, cap: 1 }] },
      bad: { error: "config.json is not valid JSON" },
    });
    const mixedReport = await resumeAll(mixed.deps);
    expect(mixed.launched).toEqual(["api#16@1"]);
    expect(mixedReport.failed).toEqual([
      { project: "bad", error: "config.json is not valid JSON" },
      { project: "api", parent: 99, error: "no such parent" },
    ]);
  });

  it("does not touch docker when nothing was in flight", async () => {
    const { deps, started } = harness({ api: { resumeOnBoot: true, liveRuns: [] } }, { up: false });
    expect(await resumeAll(deps)).toMatchObject({ ok: true, resumed: [] });
    expect(started()).toBe(false);
  });
});

describe("service install", () => {
  const windows = { platform: "win32" as const, nodePath: "C:\\node.exe", binPath: "C:\\sc\\bin\\sandcastle.mjs" };

  it("registers a delayed logon task that runs resume-all, and removes it", () => {
    const runner = new RecordingCommandRunner();
    installService(runner, windows);
    uninstallService(runner, windows);
    expect(runner.lines).toEqual([
      `schtasks ${installArgs(windows).join(" ")}`,
      `schtasks /Delete /TN ${TASK_NAME} /F`,
    ]);
    expect(installArgs(windows)).toContain('"C:\\node.exe" "C:\\sc\\bin\\sandcastle.mjs" resume-all');
    expect(installArgs(windows)).toEqual(expect.arrayContaining(["/SC", "ONLOGON"]));
  });

  it("refuses outside Windows", () => {
    expect(() => installService(new RecordingCommandRunner(), { ...windows, platform: "linux" })).toThrow(/Windows Task Scheduler/);
  });
});
