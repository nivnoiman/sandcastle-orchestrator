import { describe, expect, it } from "vitest";
import { Engine } from "../../src/engine/engine.js";
import { RecordingAdapters } from "../../src/engine/fakes.js";
import { SlotBroker } from "../../src/ui/slotBroker.js";
import { UiController, type Session, type StartSessionRequest } from "../../src/ui/controller.js";
import { RunQueue } from "../../src/ui/runQueue.js";
import { item, parent, snapshot } from "../fixtures.js";

const PARENT = 100;
const ITEM = 101;

interface StartedRun {
  engine: Engine;
  adapters: RecordingAdapters;
  settle(): void;
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

function harness() {
  const broker = new SlotBroker(4, { schedule: (work) => work() });
  const runs: StartedRun[] = [];
  const controller = new UiController({
    mode: "real",
    hubRepo: "example-org/hub",
    startCap: 1,
    listParents: () => Promise.resolve([]),
    loadSnapshot: () => Promise.resolve(snapshot({ parent: parent({ number: PARENT }), subIssues: [item({ number: ITEM })] })),
    startSession: (request: StartSessionRequest): Session => {
      let engineRef: Engine | undefined;
      const slots = broker.slotsFor({ refill: () => engineRef?.refill() });
      const adapters = new RecordingAdapters();
      const engine = new Engine(request.model, adapters, { workerCap: request.workerCap, slots });
      engineRef = engine;
      engine.start();
      let settle = (): void => undefined;
      const finished = new Promise<void>((resolve) => {
        settle = resolve;
      }).finally(() => slots.detach());
      runs.push({ engine, adapters, settle });
      return { engine, finished, tick: () => undefined, stop: () => slots.detach() };
    },
    queue: new RunQueue(undefined, { globalCap: 4, parentCap: 1 }, () => undefined),
    now: () => new Date("2026-12-01T09:00:00.000Z"),
  });
  return { controller, runs };
}

function parkFirstRun(runs: StartedRun[]): StartedRun {
  const first = runs[0]!;
  first.engine.handleStageCompletion({ itemNumber: ITEM, stage: "develop", outcome: "failure", detail: "boom" });
  expect(first.engine.phases().get(ITEM)).toBe("parked");
  return first;
}

describe("an ended run whose parked item is re-queued", () => {
  it("starts the parent again instead of readmitting the item into the dead engine", async () => {
    const { controller, runs } = harness();
    await controller.startRun({ parent: PARENT, cap: 1 });
    const first = parkFirstRun(runs);
    controller.stopRun(PARENT);
    first.settle();
    await flush();
    expect(controller.state().runs[0]?.settled).toBe(true);

    controller.retryItem(ITEM);
    await flush();

    expect(first.adapters.log).toContain("swap-labels #101 ready-for-human→ready-for-agent");
    expect(runs).toHaveLength(2);
    expect(runs[1]!.adapters.spawned.map((spawn) => spawn.itemNumber)).toEqual([ITEM]);
  });

  it("waits for a stopped run to settle, then starts it again", async () => {
    const { controller, runs } = harness();
    await controller.startRun({ parent: PARENT, cap: 1 });
    const first = parkFirstRun(runs);
    controller.stopRun(PARENT);

    controller.retryItem(ITEM);
    await flush();
    expect(runs).toHaveLength(1);
    expect(controller.state().feed.at(-1)?.message).toContain("starts again once it settles");

    first.settle();
    await flush();
    expect(runs).toHaveLength(2);
  });

  it("retries in place while the run is live", async () => {
    const { controller, runs } = harness();
    await controller.startRun({ parent: PARENT, cap: 1 });
    const first = parkFirstRun(runs);
    controller.retryItem(ITEM);
    await flush();
    expect(runs).toHaveLength(1);
    expect(first.adapters.spawned.map((spawn) => spawn.itemNumber)).toEqual([ITEM, ITEM]);
  });
});
