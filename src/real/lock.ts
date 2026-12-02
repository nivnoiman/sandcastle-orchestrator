import { uptime } from "node:os";
import { join } from "node:path";
import type { FileSystemPort } from "./fileSystem.js";
import type { SandcastleLayout } from "./paths.js";

export interface LockHolder {
  pid: number;
  startedAt: string;
  bootTime?: string;
}

export interface LockDeps {
  fs: FileSystemPort;
  layout: SandcastleLayout;
  pid: number;
  isAlive: (pid: number) => boolean;
  now: () => Date;
  bootTime?: string;
}

const MINUTE_MS = 60_000;
const BOOT_JITTER_MS = 2 * MINUTE_MS;

/** When this machine booted, to the minute: a pid recorded under another boot is a different process. */
export function currentBootTime(nowMs: number = Date.now(), uptimeSeconds: number = uptime()): string {
  const bootMs = nowMs - uptimeSeconds * 1000;
  return new Date(Math.round(bootMs / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** A record without a boot time predates it and falls back to the pid check alone. */
export function sameBoot(recorded: string | undefined, current: string): boolean {
  if (recorded === undefined) return true;
  const recordedMs = Date.parse(recorded);
  if (Number.isNaN(recordedMs)) return false;
  return Math.abs(recordedMs - Date.parse(current)) <= BOOT_JITTER_MS;
}

/** The pid is alive in this boot; a pid from before a reboot may since belong to an unrelated process. */
export function holderIsAlive(
  holder: { pid: number; bootTime?: string | null | undefined },
  isAlive: (pid: number) => boolean,
  bootTime: string,
): boolean {
  return sameBoot(holder.bootTime ?? undefined, bootTime) && isAlive(holder.pid);
}

export function lockPath(layout: SandcastleLayout): string {
  return join(layout.sandcastleDir, ".orchestrator.lock");
}

export function parseLockHolder(raw: string): LockHolder | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { pid, startedAt, bootTime } = parsed as Record<string, unknown>;
    if (typeof pid !== "number" || typeof startedAt !== "string") return undefined;
    return typeof bootTime === "string" ? { pid, startedAt, bootTime } : { pid, startedAt };
  } catch {
    return undefined;
  }
}

export function acquireLock(deps: LockDeps): string {
  const path = lockPath(deps.layout);
  const bootTime = deps.bootTime ?? currentBootTime();
  const existing = deps.fs.readText(path);
  const holder = existing === undefined ? undefined : parseLockHolder(existing);
  if (holder && sameBoot(holder.bootTime, bootTime)) {
    if (holder.pid === deps.pid) {
      throw new Error(
        `this process still holds the sandcastle lock from a run that has not settled (taken ${holder.startedAt}) — ` +
          "feature verify keeps it until the run finishes; wait for it rather than starting a second run in the same process.",
      );
    }
    if (deps.isAlive(holder.pid)) {
      throw new Error(
        `another sandcastle orchestrator is running (pid ${holder.pid}, since ${holder.startedAt}). ` +
          `Stop it, or delete ${path} if you are certain it is dead — two orchestrators garbage-collect each other's containers.`,
      );
    }
  }
  const taken: LockHolder = { pid: deps.pid, startedAt: deps.now().toISOString(), bootTime };
  deps.fs.writeText(path, JSON.stringify(taken));
  return path;
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}
