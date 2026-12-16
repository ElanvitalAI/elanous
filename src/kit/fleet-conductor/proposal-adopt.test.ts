import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, loadFleetConductorPolicy, nodeHarvest, nodeReport, type ConductorPorts } from './graph-nodes.js';
import { sweepProposals } from './foreign-pr.js';
import { proposalProof } from '../../ux-sim/sim-world/fleet/fleet-proposal-adopt.js';

test('harvest closes a merged owner’s outstanding proposal and reports it', () => {
  const root = mkdtempSync(join(tmpdir(), 'proposal-'));
  try {
    const closed: number[] = [];
    const ports = {
      openProposals: () => [{ number: 11, headRefName: 'fleet/proposal-1-aaaaaaaaaaaa', baseRefName: 'UX/work',
        headRefOid: 'b'.repeat(40), isDraft: true, isCrossRepository: false, createdAt: '2026-12-15T00:00:00Z' }],
      prView: () => ({ state: 'MERGED', branch: 'UX/work', head: 'a'.repeat(40), isDraft: false }),
      closeProposal: (pr: number) => { closed.push(pr); return true; },
    } as unknown as ConductorPorts;
    const d = { dir: join(root, 'agents', 'fleet'), now: new Date('2026-12-16T00:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d);
    expect(closed).toEqual([11]);
    expect(nodeReport(d).proposals).toMatchObject({ 'closed-stale': 1, open: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('proposal guards, handoff, stale cleanup and landing across ticks', () => {
  const root = mkdtempSync(join(tmpdir(), 'proposal-'));
  try { expect(proposalProof(root).filter(c => !c.ok)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('refused adoption refreshes owner head on every review retry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proposal-'));
  try {
    const ledger = readLedger({ dir });
    const now = new Date('2026-12-16T00:00:00Z');
    const ref = 'refs/heads/UX/work';
    ledger.proposalSweep = { rows: { 11: { pr: 1, head: 'b'.repeat(40), checkedAt: now.toISOString(),
      why: 'moved-during-adopt', refusedRef: ref } } };
    const requests: string[] = [];
    let remote = 'c'.repeat(40);
    const ports = {
      openProposals: () => [],
      proposalGit: () => ({ status: 0, stdout: remote + '\t' + ref, stderr: '' }),
      deltaReview: (_pr: number, head: string) => { requests.push(head); return requests.length > 1; },
    } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    sweepProposals(d, ledger, () => {}, () => {});
    remote = 'd'.repeat(40);
    sweepProposals(d, ledger, () => {}, () => {});
    expect(requests).toEqual(['c'.repeat(40), 'd'.repeat(40)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('existing foreign pregate stays verify-only after adoption', () => {
  const root = mkdtempSync(join(tmpdir(), 'proposal-'));
  try {
    proposalProof(root);
    const ledger = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') });
    expect(ledger.pregates[1]).toMatchObject({ state: 'queued', verifyOnly: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
