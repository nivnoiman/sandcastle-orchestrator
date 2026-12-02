import { describe, expect, it } from "vitest";
import { Engine } from "../../src/engine/engine.js";
import { RecordingAdapters } from "../../src/engine/fakes.js";
import { MemoryFileSystem } from "../../src/real/fileSystem.js";
import { UiController, type Session, type StartSessionRequest } from "../../src/ui/controller.js";
import { liveRunsStore, readLiveRuns } from "../../src/ui/liveRuns.js";
import { RunQueue } from "../../src/ui/runQueue.js";
import { item, parent, snapshot } from "../fixtures.js";

const PATH = "/p/.sandcastle/.live-runs.json";

async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

describe("live runs record", () => {
  it("lists a run while it is in flight and drops it once it settles", async () => {
    const fs = new MemoryFileSystem();
    let settle = (): void => undefined;
    const controller = new UiController({
      mode: "real",
      hubRepo: "example-org/hub",
      startCap: 1,
      listParents: () => Promise.resolve([]),
      loadSnapshot: () => Promise.resolve(snapshot({ parent: parent({ number: 100 }), subIssues: [item({ number: 101 })] })),
      startSession: (request: StartSessionRequest): Session => {
        const engine = new Engine(request.model, new RecordingAdapters(), { workerCap: request.workerCap });
        engine.start();
        const finished = new Promise<void>((resolve) => {
          settle = resolve;
        });
        return { engine, finished, tick: () => undefined, stop: () => undefined };
      },
      queue: new RunQueue(undefined, { globalCap: 4, parentCap: 1 }, () => undefined),
      now: () => new Date("2026-12-01T09:00:00.000Z"),
      liveRuns: liveRunsStore(fs, PATH),
    });

    await controller.startRun({ parent: 100, cap: 2 });
    expect(readLiveRuns(fs, PATH)).toEqual([{ parent: 100, cap: 2 }]);

    settle();
    await flush();
    expect(readLiveRuns(fs, PATH)).toEqual([]);
  });
});
