import { join } from "node:path";
import type { FileSystemPort } from "../real/fileSystem.js";

/** A run that was in flight; one still listed at logon died with the machine and `sandcastle resume-all` relaunches it. */
export interface LiveRun {
  parent: number;
  cap: number;
}

export interface LiveRunsStore {
  add(run: LiveRun): void;
  remove(parent: number): void;
}

export function liveRunsPath(sandcastleDir: string): string {
  return join(sandcastleDir, ".live-runs.json");
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isLiveRun(value: unknown): value is LiveRun {
  if (typeof value !== "object" || value === null) return false;
  const { parent, cap } = value as Record<string, unknown>;
  return isPositiveInteger(parent) && isPositiveInteger(cap);
}

/** An unreadable record reads as no live runs: resuming is best effort, the hub keeps the real state. */
export function readLiveRuns(fs: FileSystemPort, path: string): LiveRun[] {
  const raw = fs.readText(path);
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isLiveRun).map(({ parent, cap }) => ({ parent, cap }));
  } catch {
    return [];
  }
}

export function liveRunsStore(fs: FileSystemPort, path: string): LiveRunsStore {
  const write = (runs: LiveRun[]): void => {
    const tempPath = `${path}.tmp`;
    fs.writeText(tempPath, `${JSON.stringify(runs, null, 2)}\n`);
    fs.rename(tempPath, path);
  };
  return {
    add(run) {
      write([...readLiveRuns(fs, path).filter((entry) => entry.parent !== run.parent), run]);
    },
    remove(parent) {
      const runs = readLiveRuns(fs, path);
      if (!runs.some((entry) => entry.parent === parent)) return;
      write(runs.filter((entry) => entry.parent !== parent));
    },
  };
}
