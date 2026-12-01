export const SPIKE_DEFAULT_HEADING = "Default if unanswered";
export const DEFAULT_APPLIED_SENTINEL = "<!-- sandcastle:default-applied -->";

export const HOUR_MS = 3_600_000;
const UNIT_MS = { m: 60_000, h: HOUR_MS, d: 24 * HOUR_MS } as const;

export interface SpikeDefault {
  decision: string;
  /** From the ticket's `default_after:`; undefined falls back to the run's `spikeDefaultAfterHours`. */
  afterMs: number | undefined;
}

/** A spike states the decision to take if no human answers: `## Default if unanswered`, optionally `default_after: 24h`. */
export function spikeDefaultOf(body: string): SpikeDefault | undefined {
  const heading = new RegExp(`^##\\s+${SPIKE_DEFAULT_HEADING}\\s*$`, "im").exec(body);
  if (!heading) return undefined;
  const rest = body.slice(heading.index + heading[0].length);
  const nextHeading = /^#{1,2}\s/m.exec(rest);
  const decision = (nextHeading ? rest.slice(0, nextHeading.index) : rest).trim();
  if (decision === "") return undefined;
  return { decision, afterMs: defaultAfterMs(body) };
}

function defaultAfterMs(body: string): number | undefined {
  const match = /^\s*default_after:\s*["']?(\d+(?:\.\d+)?)\s*([mhd])["']?\s*$/im.exec(body);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase() as keyof typeof UNIT_MS;
  if (amount <= 0) return undefined;
  return amount * UNIT_MS[unit];
}

export function defaultAppliedComment(decision: string, afterMs: number): string {
  const hours = Math.round((afterMs / HOUR_MS) * 10) / 10;
  return [
    `sandcastle applied the spike's default — nobody answered within ${hours}h:`,
    "",
    decision,
    "",
    DEFAULT_APPLIED_SENTINEL,
  ].join("\n");
}
