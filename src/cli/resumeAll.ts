import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { SANDCASTLE_BIN } from "../dashboard/launcher.js";
import { messageOf } from "../messageOf.js";
import { CONFIG_FILE, PROJECT_FOLDER, readProjectConfig } from "../project/projectConfig.js";
import { NodeCommandRunner } from "../real/commandRunner.js";
import { nodeFileSystem } from "../real/fileSystem.js";
import { createInstanceRegistry } from "../registry/index.js";
import { resumeAll, type ProjectResumeState, type ResumableProject } from "../service/resumeAll.js";
import { liveRunsPath, readLiveRuns } from "../ui/liveRuns.js";

const LAUNCH_TIMEOUT_SECONDS = 120;

if (process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h")) {
  console.log("usage: sandcastle resume-all\n  start Docker Desktop if it is down, then relaunch every run that was in flight in a Known Project (resumeOnBoot)");
  process.exit(0);
}

const registry = createInstanceRegistry();
const runner = new NodeCommandRunner();
const logPath = join(dirname(registry.file), "resume-all.log");

function log(message: string): void {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${line}\n`);
  } catch (cause) {
    console.error(`[resume-all][warn] could not write ${logPath}: ${messageOf(cause)}`);
  }
}

function stateOf(project: ResumableProject): ProjectResumeState {
  try {
    const config = readProjectConfig(join(project.dir, PROJECT_FOLDER, CONFIG_FILE));
    const sandcastleDir = config.stateDir ?? join(config.projectRoot, PROJECT_FOLDER);
    return { resumeOnBoot: config.selfHealing.resumeOnBoot, liveRuns: readLiveRuns(nodeFileSystem, liveRunsPath(sandcastleDir)) };
  } catch (cause) {
    return { error: messageOf(cause) };
  }
}

let lastDockerError: string | undefined;

function dockerUp(): boolean {
  try {
    runner.run({ command: "docker", args: ["info", "--format", "{{.ServerVersion}}"], timeoutSeconds: 20 });
    return true;
  } catch (cause) {
    const reason = messageOf(cause);
    if (reason !== lastDockerError) log(`docker is not reachable: ${reason}`);
    lastDockerError = reason;
    return false;
  }
}

function dockerDesktopPath(): string {
  const programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files";
  return join(programFiles, "Docker", "Docker", "Docker Desktop.exe");
}

function startDocker(): void {
  if (process.platform === "darwin") {
    spawn("open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (process.platform !== "win32") throw new Error("start the docker daemon yourself (systemctl start docker)");
  const exe = dockerDesktopPath();
  if (!existsSync(exe)) throw new Error(`Docker Desktop is not at ${exe}`);
  spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

const report = await resumeAll({
  projects: registry.list(),
  stateOf,
  dockerUp,
  startDocker,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  launch: (project, run) => {
    runner.run({
      command: process.execPath,
      args: [SANDCASTLE_BIN, "launch", String(run.parent), `--cap=${run.cap}`, `--config=${project.dir}`],
      cwd: project.dir,
      timeoutSeconds: LAUNCH_TIMEOUT_SECONDS,
    });
  },
  log,
});
log(JSON.stringify(report));
if (!report.ok) process.exit(1);
