import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

interface GraphSnapshot {
  largestScc: number;
  inLargestScc: boolean;
  remainingEdges: string[];
}

interface ScopeFollowUp {
  path: string;
  owner: string;
  edit: string;
  verification: string;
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

test('the scope-blocked handoff assigns and verifies the dispatcher edit', () => {
  const packet = readFileSync(new URL('./chain-cut-logs-cli.md', import.meta.url), 'utf8');
  const review = packet.split('## PR readiness review\n')[1]?.split('\n## ')[0] ?? '';
  const followUps: ScopeFollowUp[] = [...review.matchAll(
    /^\| `(src\/[^\x60]+)` \| ([^|\n]+) \| ([^|\n]+) \| ([^|\n]+) \|$/gm,
  )].map(([, path, owner, edit, verification]) => ({
    path: path!, owner: owner!, edit: edit!, verification: verification!,
  }));
  const base = snapshot(packet, 'Baseline graph');
  const candidate = snapshot(packet, 'Candidate graph');
  expect(review).toContain(`Largest SCC: ${base.largestScc} → ${candidate.largestScc} (reduction ${base.largestScc - candidate.largestScc})`);
  expect(review).toContain('Cut status: scope-blocked');
  expect(followUps).toContainEqual({
    path: 'src/cli/logs-cli.ts',
    owner: 'OP',
    edit: expect.stringContaining('shared target resolver'),
    verification: expect.stringContaining('tsc-radius.ts graph --why src/cli/logs-cli.ts'),
  });
});
