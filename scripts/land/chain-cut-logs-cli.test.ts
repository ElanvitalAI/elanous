import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

interface GraphSnapshot {
  largestScc: number;
  inLargestScc: boolean;
  remainingEdges: string[];
}

function snapshot(packet: string, section: string): GraphSnapshot {
  const body = packet.split(`## ${section}\n`)[1]?.split('\n## ')[0] ?? '';
  const size = /^TSC_GRAPH .*\blargestScc=(\d+)/m.exec(body)?.[1];
  const membership = /^TSC_WHY src\/cli\/logs-cli\.ts .*\binLargestScc=(true|false)/m.exec(body)?.[1];
  if (!size || !membership) throw new Error(`Missing graph measurement in ${section}`);
  return {
    largestScc: Number(size),
    inLargestScc: membership === 'true',
    remainingEdges: [...body.matchAll(/^TSC_WHY_EDGE src\/cli\/logs-cli\.ts → (\S+) .*\binLargestScc=true$/gm)]
      .map((match) => match[1]!),
  };
}

test('the parent packet records a measured outcome and accounts for every remaining direct SCC edge', () => {
  const packet = readFileSync(new URL('./chain-cut-logs-cli.md', import.meta.url), 'utf8');
  const base = snapshot(packet, 'Baseline graph');
  const candidate = snapshot(packet, 'Candidate graph');
  const fullCut = !candidate.inLargestScc || base.largestScc - candidate.largestScc >= 17;
  expect(packet).toContain(fullCut ? 'Outcome: full cut' : 'Outcome: bounded partial result');
  if (!fullCut) {
    expect(candidate.remainingEdges.length).toBeGreaterThan(0);
    const followups = [...packet.matchAll(/^\| `(src\/[^\x60]+)` \| [^|\n]+ \|$/gm)].map((match) => match[1]!);
    expect(followups.sort()).toEqual([...candidate.remainingEdges].sort());
  }
  expect(packet).toContain('## Focused verification');
});
