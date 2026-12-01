import { messageOf } from "../messageOf.js";
import { CommandTimeoutError, type CommandRunner } from "./commandRunner.js";

/** Share of one core a container must burn between two samples to count as working. */
const BUSY_CPU_SHARE = 0.05;
/** A sample further apart than this from the previous one only re-baselines. */
const PROBE_WINDOW_MS = 60_000;
const PROBE_TIMEOUT_SECONDS = 15;
const CGROUP_CPU_STAT = "/sys/fs/cgroup/cpu.stat";

export interface ActivityProbe {
  /** True when the container burned CPU since the previous call: silent jest or tsc is still working. */
  busy(): boolean;
}

export interface ActivityProbeOptions {
  now?: () => number;
  onError?: (message: string) => void;
}

export function parseCpuStatUsage(text: string): number | undefined {
  const match = /^usage_usec (\d+)$/m.exec(text);
  return match ? Number(match[1]) : undefined;
}

export function parseDockerCpuPercent(text: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)%/.exec(text);
  return match ? Number(match[1]) : undefined;
}

interface CpuSample {
  usageUsec: number;
  atMs: number;
}

/**
 * cgroup v2 `cpu.stat` deltas via `docker exec` (present under Docker Desktop/WSL2), else `docker stats --no-stream`.
 * A timed-out cgroup read counts as not busy for that call; any other cgroup failure switches to `docker stats` for good.
 */
export function containerActivityProbe(runner: CommandRunner, container: string, options: ActivityProbeOptions = {}): ActivityProbe {
  const now = options.now ?? Date.now;
  let previous: CpuSample | undefined;
  let cgroupReadable = true;

  const cgroupBusy = (usageUsec: number): boolean => {
    const sample = { usageUsec, atMs: now() };
    const last = previous;
    previous = sample;
    if (!last) return false;
    const elapsedMs = sample.atMs - last.atMs;
    if (elapsedMs <= 0 || elapsedMs > PROBE_WINDOW_MS) return false;
    return (sample.usageUsec - last.usageUsec) / 1000 / elapsedMs >= BUSY_CPU_SHARE;
  };

  const statsBusy = (): boolean => {
    try {
      const { stdout } = runner.run({
        command: "docker",
        args: ["stats", "--no-stream", "--format", "{{.CPUPerc}}", container],
        timeoutSeconds: PROBE_TIMEOUT_SECONDS,
      });
      const percent = parseDockerCpuPercent(stdout);
      return percent !== undefined && percent / 100 >= BUSY_CPU_SHARE;
    } catch (cause) {
      options.onError?.(`activity probe of ${container} failed: ${messageOf(cause)}`);
      return false;
    }
  };

  const fallBackToStats = (reason: string): boolean => {
    cgroupReadable = false;
    options.onError?.(`activity probe of ${container}: ${reason} — falling back to docker stats`);
    return statsBusy();
  };

  const cgroupProbe = (): boolean => {
    let stdout: string;
    try {
      ({ stdout } = runner.run({ command: "docker", args: ["exec", container, "cat", CGROUP_CPU_STAT], timeoutSeconds: PROBE_TIMEOUT_SECONDS }));
    } catch (cause) {
      if (cause instanceof CommandTimeoutError) {
        options.onError?.(`activity probe of ${container}: reading ${CGROUP_CPU_STAT} timed out: ${messageOf(cause)}`);
        return false;
      }
      return fallBackToStats(`cannot read ${CGROUP_CPU_STAT}: ${messageOf(cause)}`);
    }
    const usage = parseCpuStatUsage(stdout);
    if (usage === undefined) return fallBackToStats(`${CGROUP_CPU_STAT} has no usage_usec line`);
    return cgroupBusy(usage);
  };

  return { busy: () => (cgroupReadable ? cgroupProbe() : statsBusy()) };
}
