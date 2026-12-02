import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine/engine.js";
import { RecordingAdapters } from "../src/engine/fakes.js";
import { spikeDefaultOf } from "../src/engine/spike.js";
import { parseSelfHealing } from "../src/project/selfHealingConfig.js";
import { testItem, testModel } from "./fixtures.js";

const HOUR = 3_600_000;
const START = 1_757_000_000_000;

const SPIKE_BODY = [
  "default_after: 2h",
  "",
  "## Question",
  "Postgres or SQLite?",
  "",
  "## Default if unanswered",
  "Use SQLite.",
  "",
  "## Acceptance criteria",
  "- [ ] store chosen",
].join("\n");

function spikeRun(body: string, spikeDefaultAfterMs?: number) {
  let now = START;
  const adapters = new RecordingAdapters();
  const spike = { ...testItem(17, "api", [], "held"), body };
  const engine = new Engine(testModel([spike]), adapters, { workerCap: 1, now: () => now, spikeDefaultAfterMs });
  engine.start();
  const advance = (ms: number) => {
    now += ms;
    engine.tick(now);
  };
  const phase = () => engine.view().find((view) => view.number === 17)!.phase;
  const poll = () => engine.applySnapshot(testModel([spike]));
  return { adapters, advance, phase, poll };
}

describe("spike default", () => {
  it("reads the default section and the ticket's default_after", () => {
    expect(spikeDefaultOf(SPIKE_BODY)).toEqual({ decision: "Use SQLite.", afterMs: 2 * HOUR });
    expect(spikeDefaultOf("## Default if unanswered\nShip it.\n")).toEqual({ decision: "Ship it.", afterMs: undefined });
    expect(spikeDefaultOf("default_after: 30m\n## Default if unanswered\nx")?.afterMs).toBe(30 * 60_000);
    expect(spikeDefaultOf("## Default if unanswered\n\n## Next")).toBeUndefined();
    expect(spikeDefaultOf("## What to build\nA thing.")).toBeUndefined();
  });

  it("applies the default once the ticket's deadline passes and admits the spike", () => {
    const { adapters, advance, phase } = spikeRun(SPIKE_BODY, 24 * HOUR);
    advance(HOUR);
    expect(phase()).toBe("held");
    advance(HOUR);
    expect(phase()).not.toBe("held");
    expect(adapters.comments).toContainEqual({ itemNumber: 17, body: expect.stringContaining("Use SQLite.") });
    expect(adapters.comments.at(-1)?.body).toContain("nobody answered within 2h");
    expect(adapters.spawned.some((request) => request.itemNumber === 17)).toBe(true);
  });

  it("keeps the deadline clock running across polls of a still-held spike", () => {
    const { advance, phase, poll } = spikeRun(SPIKE_BODY);
    for (let step = 0; step < 4; step += 1) {
      advance(HOUR / 2);
      poll();
    }
    expect(phase()).not.toBe("held");
  });

  it("keeps the spike held and the tick alive when admitting it fails, then admits it once the hub recovers", () => {
    const { adapters, advance, phase } = spikeRun(SPIKE_BODY);
    adapters.failSwap = new Error("gh: 502");
    expect(() => advance(2 * HOUR)).not.toThrow();
    advance(HOUR);
    expect(phase()).toBe("held");
    expect(adapters.comments).toEqual([]);
    expect(adapters.warnings.filter((line) => line.includes("admitting it failed"))).toHaveLength(1);
    adapters.failSwap = undefined;
    advance(1000);
    expect(phase()).not.toBe("held");
    expect(adapters.comments).toHaveLength(1);
  });

  it("falls back to the global deadline, and never applies without one", () => {
    const body = "## Default if unanswered\nUse SQLite.";
    const fallback = spikeRun(body, 3 * HOUR);
    fallback.advance(2 * HOUR);
    expect(fallback.phase()).toBe("held");
    fallback.advance(HOUR);
    expect(fallback.phase()).not.toBe("held");

    const none = spikeRun(body);
    none.advance(1000 * HOUR);
    expect(none.phase()).toBe("held");
    expect(none.adapters.comments).toEqual([]);
  });

  it("takes spikeDefaultAfterHours as a positive number of hours", () => {
    expect(parseSelfHealing({}).spikeDefaultAfterHours).toBeUndefined();
    expect(parseSelfHealing({ spikeDefaultAfterHours: 24 }).spikeDefaultAfterHours).toBe(24);
    expect(() => parseSelfHealing({ spikeDefaultAfterHours: 0 })).toThrow(/spikeDefaultAfterHours must be a positive number of hours/);
  });
});
