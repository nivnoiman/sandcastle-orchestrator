import type { CommandRunner } from "../real/commandRunner.js";

export const TASK_NAME = "sandcastle-resume-all";
/** Gives the desktop a minute to settle before Docker Desktop and the runs start. */
export const LOGON_DELAY = "0001:00";

export interface ServiceTarget {
  platform: NodeJS.Platform;
  nodePath: string;
  binPath: string;
}

function requireWindows(target: ServiceTarget): void {
  if (target.platform === "win32") return;
  throw new Error(`sandcastle service uses Windows Task Scheduler; on ${target.platform} run \`sandcastle resume-all\` from your login items instead`);
}

export function installArgs(target: ServiceTarget): string[] {
  return [
    "/Create", "/TN", TASK_NAME,
    "/SC", "ONLOGON",
    "/DELAY", LOGON_DELAY,
    "/RL", "LIMITED",
    "/F",
    "/TR", `"${target.nodePath}" "${target.binPath}" resume-all`,
  ];
}

export function installService(runner: CommandRunner, target: ServiceTarget): string {
  requireWindows(target);
  runner.run({ command: "schtasks", args: installArgs(target) });
  return `installed the logon task ${TASK_NAME}: it runs \`sandcastle resume-all\` a minute after you sign in`;
}

export function uninstallService(runner: CommandRunner, target: ServiceTarget): string {
  requireWindows(target);
  runner.run({ command: "schtasks", args: ["/Delete", "/TN", TASK_NAME, "/F"] });
  return `removed the logon task ${TASK_NAME}`;
}
