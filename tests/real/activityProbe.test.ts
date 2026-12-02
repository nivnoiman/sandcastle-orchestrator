import { describe, expect, it } from "vitest";
import { containerActivityProbe, parseCpuStatUsage, parseDockerCpuPercent } from "../../src/real/activityProbe.js";
import { CommandFailure, CommandTimeoutError } from "../../src/real/commandRunner.js";
import { RecordingCommandRunner } from "../../src/real/fakeCommandRunner.js";

const CPU_STAT = (usage: number) => `usage_usec ${usage}\nuser_usec 1\nsystem_usec 1\nnr_periods 0\n`;

function clock(start = 0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("parsing", () => {
  it("reads usage_usec from a cgroup v2 cpu.stat", () => {
    expect(parseCpuStatUsage(CPU_STAT(439249))).toBe(439249);
    expect(parseCpuStatUsage("user_usec 3\n")).toBeUndefined();
  });

  it("reads the percentage docker stats prints", () => {
    expect(parseDockerCpuPercent("12.50%\n")).toBe(12.5);
    expect(parseDockerCpuPercent("--\n")).toBeUndefined();
  });
});

describe("containerActivityProbe", () => {
  it("calls a container busy while its cgroup burns CPU between two samples", () => {
    const runner = new RecordingCommandRunner();
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(1_000_000), 1);
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(4_000_000), 1);
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(4_010_000), 1);
    const time = clock();
    const probe = containerActivityProbe(runner, "sc-demo-develop-17-a", { now: time.now });

    expect(probe.busy()).toBe(false);
    time.advance(15_000);
    expect(probe.busy()).toBe(true);
    time.advance(15_000);
    expect(probe.busy()).toBe(false);
    expect(runner.lines[0]).toBe("docker exec sc-demo-develop-17-a cat /sys/fs/cgroup/cpu.stat");
  });

  it("treats a sample after a long gap as a fresh baseline, not a busy average", () => {
    const runner = new RecordingCommandRunner();
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(0), 1);
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(600_000_000), 1);
    const time = clock();
    const probe = containerActivityProbe(runner, "c", { now: time.now });
    probe.busy();
    time.advance(20 * 60_000);
    expect(probe.busy()).toBe(false);
  });

  it("falls back to docker stats when the cgroup file cannot be read, and stays on it", () => {
    const runner = new RecordingCommandRunner();
    runner.fail("cat /sys/fs/cgroup/cpu.stat", new CommandFailure("docker", ["exec"], 1, "", "No such file or directory"));
    runner.respond("docker stats", "37.20%\n", 1);
    runner.respond("docker stats", "0.40%\n", 1);
    const probe = containerActivityProbe(runner, "c", { now: clock().now });

    expect(probe.busy()).toBe(true);
    expect(probe.busy()).toBe(false);
    expect(runner.findAll("cat /sys/fs/cgroup/cpu.stat")).toHaveLength(1);
    expect(runner.find("docker stats")?.line).toBe('docker stats --no-stream --format {{.CPUPerc}} c');
  });

  it("says why it left the cgroup source", () => {
    const runner = new RecordingCommandRunner();
    runner.fail("cat /sys/fs/cgroup/cpu.stat", new CommandFailure("docker", ["exec"], 1, "", "No such file or directory"));
    runner.respond("docker stats", "0.10%\n");
    const errors: string[] = [];
    containerActivityProbe(runner, "c", { now: clock().now, onError: (message) => errors.push(message) }).busy();
    expect(errors).toEqual([expect.stringMatching(/cannot read \/sys\/fs\/cgroup\/cpu\.stat: .*No such file or directory — falling back to docker stats/)]);
  });

  it("keeps the cgroup source after a one-off timed-out read", () => {
    const runner = new RecordingCommandRunner();
    runner.fail("cat /sys/fs/cgroup/cpu.stat", new CommandTimeoutError("docker", ["exec"], 15, "", ""), 1);
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(0), 1);
    runner.respond("cat /sys/fs/cgroup/cpu.stat", CPU_STAT(3_000_000), 1);
    const time = clock();
    const errors: string[] = [];
    const probe = containerActivityProbe(runner, "c", { now: time.now, onError: (message) => errors.push(message) });

    expect(probe.busy()).toBe(false);
    expect(probe.busy()).toBe(false);
    time.advance(15_000);
    expect(probe.busy()).toBe(true);
    expect(runner.find("docker stats")).toBeUndefined();
    expect(errors).toEqual([expect.stringContaining("timed out")]);
  });

  it("reports not busy when neither source answers, so the idle timeout still applies", () => {
    const runner = new RecordingCommandRunner();
    runner.fail("docker", new CommandFailure("docker", [], 1, "", "No such container"));
    const errors: string[] = [];
    const probe = containerActivityProbe(runner, "c", { now: clock().now, onError: (message) => errors.push(message) });
    expect(probe.busy()).toBe(false);
    expect(errors[0]).toContain("No such container");
  });
});
