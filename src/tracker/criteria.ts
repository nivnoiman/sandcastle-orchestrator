/** Drops every line that contains one of `criteria` (trimmed, non-empty); the Doctor's split strips a human step this way. */
export function stripCriterionLines(text: string, criteria: readonly string[]): { text: string; removed: number } {
  const needles = criteria.map((criterion) => criterion.trim()).filter((criterion) => criterion.length > 0);
  if (needles.length === 0) return { text, removed: 0 };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => !needles.some((needle) => line.includes(needle)));
  return { text: kept.join(eol), removed: lines.length - kept.length };
}

export function issueNumberFromUrl(url: string): number {
  const match = /\/issues\/(\d+)\s*$/.exec(url.trim());
  if (!match) throw new Error(`could not read an issue number from ${JSON.stringify(url.trim())}`);
  return Number(match[1]);
}
