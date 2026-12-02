import { SANDCASTLE_BIN } from "../dashboard/launcher.js";
import { messageOf } from "../messageOf.js";
import { NodeCommandRunner } from "../real/commandRunner.js";
import { installService, uninstallService } from "../service/taskScheduler.js";
import { fail } from "./args.js";

const USAGE = [
  "usage: sandcastle service install|uninstall",
  "  install     a Windows logon task runs `sandcastle resume-all`: Docker Desktop starts and in-flight runs relaunch",
  "  uninstall   remove that logon task",
].join("\n");

const [action] = process.argv.slice(2);
const target = { platform: process.platform, nodePath: process.execPath, binPath: SANDCASTLE_BIN };
const runner = new NodeCommandRunner();

try {
  if (action === "install") console.log(installService(runner, target));
  else if (action === "uninstall") console.log(uninstallService(runner, target));
  else fail(USAGE);
} catch (cause) {
  fail(`sandcastle service ${action} failed: ${messageOf(cause)}`);
}
