import { join } from "node:path";
import { messageOf } from "../messageOf.js";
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

/** A missing record holds no live runs; a corrupt one throws, naming the file to delete. */
export function readLiveRuns(fs: FileSystemPort, path: string): LiveRun[] {
  const raw = fs.readText(path);
  if (raw === undefined) return [];
  const corrupt = (why: string) => new Error(`the live-runs record ${path} is corrupt (${why}); delete it to reset`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw corrupt(messageOf(cause));
  }
  if (!Array.isArray(parsed)) throw corrupt("not a JSON array");
  const badIndex = parsed.findIndex((entry) => !isLiveRun(entry));
  if (badIndex !== -1) throw corrupt(`bad entry ${JSON.stringify(parsed[badIndex])}`);
  return parsed.filter(isLiveRun).map(({ parent, cap }) => ({ parent, cap }));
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
