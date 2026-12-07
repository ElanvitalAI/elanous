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
  const membership = /^TSC_WHY src\/loop-agent\/v3\/mail-queue-kind\.ts .*\binLargestScc=(true|false)/m.exec(body)?.[1];
  if (!size || !membership) throw new Error(`Missing graph measurement in ${section}`);
  return {
    largestScc: Number(size),
    inLargestScc: membership === 'true',
    remainingEdges: [...body.matchAll(/^TSC_WHY_EDGE src\/loop-agent\/v3\/mail-queue-kind\.ts → (\S+) .*\binLargestScc=true$/gm)]
      .map((match) => match[1]!),
  };
}

test('the mail queue packet accounts for the measured cut and its PR handoff', () => {
  const packet = readFileSync(new URL('./chain-cut-mail-queue-kind.md', import.meta.url), 'utf8');
  const baseline = snapshot(packet, 'Baseline graph');
  const candidate = snapshot(packet, 'Candidate graph');
  const fullCut = !candidate.inLargestScc || baseline.largestScc - candidate.largestScc >= 18;
  expect(packet).toContain(fullCut ? 'Outcome: full cut' : 'Outcome: bounded partial result');
  if (!fullCut) {
    expect(candidate.remainingEdges.length).toBeGreaterThan(0);
    const followups = [...packet.matchAll(/^\| `([^\x60]+)` \| (FU-CHAIN-CUT-MAIL-QUEUE-KIND-\d+) \|$/gm)]
      .map((match) => match[1]!);
    expect(followups.sort()).toEqual([...candidate.remainingEdges].sort());
  }
  expect(packet).toContain('## Focused verification');
  expect(packet).toContain('## PR handoff');
});
