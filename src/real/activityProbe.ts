import { messageOf } from "../messageOf.js";
import type { CommandRunner } from "./commandRunner.js";

/** Share of one core a container must burn between two samples to count as working. */
export const BUSY_CPU_SHARE = 0.05;
/** A sample further apart than this from the previous one only re-baselines. */
export const PROBE_WINDOW_MS = 60_000;
const PROBE_TIMEOUT_SECONDS = 15;
const CGROUP_CPU_STAT = "/sys/fs/cgroup/cpu.stat";

export interface ActivityProbe {
  /** True when the container burned CPU since the previous call: silent jest or tsc is still working. */
  busy(): boolean;
}

export interface ActivityProbeOptions {
  now?: () => number;
  threshold?: number;
  windowMs?: number;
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

/** cgroup v2 `cpu.stat` deltas via `docker exec` (present under Docker Desktop/WSL2), else `docker stats --no-stream`. */
export function containerActivityProbe(runner: CommandRunner, container: string, options: ActivityProbeOptions = {}): ActivityProbe {
  const now = options.now ?? Date.now;
  const threshold = options.threshold ?? BUSY_CPU_SHARE;
  const windowMs = options.windowMs ?? PROBE_WINDOW_MS;
  let previous: CpuSample | undefined;
  let cgroupReadable = true;

  const readCgroupUsage = (): number | undefined => {
    try {
      const { stdout } = runner.run({ command: "docker", args: ["exec", container, "cat", CGROUP_CPU_STAT], timeoutSeconds: PROBE_TIMEOUT_SECONDS });
      return parseCpuStatUsage(stdout);
    } catch {
      return undefined;
    }
  };

  const cgroupBusy = (usageUsec: number): boolean => {
    const sample = { usageUsec, atMs: now() };
    const last = previous;
    previous = sample;
    if (!last) return false;
    const elapsedMs = sample.atMs - last.atMs;
    if (elapsedMs <= 0 || elapsedMs > windowMs) return false;
    return (sample.usageUsec - last.usageUsec) / 1000 / elapsedMs >= threshold;
  };

  const statsBusy = (): boolean => {
    try {
      const { stdout } = runner.run({
        command: "docker",
        args: ["stats", "--no-stream", "--format", "{{.CPUPerc}}", container],
        timeoutSeconds: PROBE_TIMEOUT_SECONDS,
      });
      const percent = parseDockerCpuPercent(stdout);
      return percent !== undefined && percent / 100 >= threshold;
    } catch (cause) {
      options.onError?.(`activity probe of ${container} failed: ${messageOf(cause)}`);
      return false;
    }
  };

  return {
    busy: () => {
      if (cgroupReadable) {
        const usage = readCgroupUsage();
        if (usage !== undefined) return cgroupBusy(usage);
        cgroupReadable = false;
      }
      return statsBusy();
    },
  };
}
