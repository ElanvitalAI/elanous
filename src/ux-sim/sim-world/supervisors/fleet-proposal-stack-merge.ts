import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endedParents, type ProposalPr } from '../../../kit/fleet-conductor/proposal-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PROPOSAL-STACK-MERGE-ORGAN-PROOF',
  title: 'TC harvest folds green repairs, releases landed stacks to PR Steward and closes abandoned drafts',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet');
    const policy = loadFleetConductorPolicy();
    const base = 'a'.repeat(40), head = 'b'.repeat(40);
    const drafts = [1, 2, 3].map(n => ({
      number: n + 10, state: 'OPEN', isDraft: true, isCrossRepository: false, baseRefName: 'work/' + n,
      headRefName: 'fleet/proposal-' + n + '-aaaaaaaaaaaa', headRefOid: head, createdAt: '2026-12-15T00:00:00Z',
    }));
    const parent = { number: 1, state: 'OPEN', headRefName: 'work/1', headRefOid: base,
      isCrossRepository: false, updatedAt: '2026-12-15T00:00:00Z' };
    let snapshot: ProposalPr[] = [parent, ...drafts];
    const writes: unknown[] = [];
    let reads = 0, batches = 0, reviews = 0;
    const ports: Partial<ConductorPorts> = {
      proposalSnapshot: () => { reads++; return snapshot; },
      endedParents: ids => endedParents(ids, ids.length, args => {
        batches++;
        if (batches === 1) return null; // missing parent data never authorizes a write
        const query = args.at(-1)!;
        if (!query.includes('p2:pullRequest(number:2)') || !query.includes('p3:pullRequest(number:3)')) return null;
        return JSON.stringify({ data: { repository: {
          p2: { number: 2, state: 'MERGED', headRefName: 'work/2', isCrossRepository: false },
          p3: { number: 3, state: 'CLOSED', headRefName: 'work/3', isCrossRepository: false },
        } } });
      }),
      prView: n => { writes.push(['unexpected read', n]); return null; },
      ownerBusy: () => false, hqLaneText: () => '',
      sealedGreen: (pr, oid) => pr === 11 && oid === head,
      proposalGit: args => {
        if (args[0] === 'push') writes.push(args);
        return { status: 0, stdout: args[0] === 'ls-remote'
          ? base + '\trefs/heads/work/1\n' + head + '\trefs/heads/' + drafts[0]!.headRefName : '',
          stderr: args[0] === 'push' ? '   aaaaaaa..bbbbbbb  HEAD -> work/1' : '' };
      },
      deltaReview: (pr, oid, since) => pr === 1 && oid === head && since === base && ++reviews > 2,
      closeProposal: pr => { writes.push(['close', pr]); return true; },
      retargetProposal: (pr, target) => { writes.push(['base', pr, target]); return true; },
    };
    const tick = (runId: string) => nodeHarvest({ dir, policy, ports: { ...ports } as ConductorPorts,
      now: new Date('2026-12-16T00:00:00Z'), runId });
    tick('parents-unread');
    const held = writes.length === 2 && readLedger({ dir }).proposalSweep?.rows[13]?.why === 'owner-unread';
    snapshot = [{ ...parent, headRefOid: head }, ...drafts.slice(1)];
    tick('initial');
    const first = readLedger({ dir }).proposalSweep?.rows;
    // New process, new snapshot. The adopted draft is gone and its review write needs retry.
    snapshot = [{ ...parent, headRefOid: head }, { ...drafts[1]!, baseRefName: 'main' }];
    tick('restart');
    const ledger = readLedger({ dir });
    const checks = {
      actions: JSON.stringify(writes) === JSON.stringify([
        ['push', policy.ship.remote, head + ':refs/heads/work/1'], ['close', 11], ['base', 12, 'main'], ['close', 13],
      ]),
      snapshot: held && reads === 3 && batches === 2,
      reasons: first?.[12]?.why === 'retargeted-to-pr-steward' && first[13]?.why === 'owner-closed' && first[13].closed,
      restart: first?.[11]?.reviewRequested === false && reviews === 3 && ledger.proposalSweep?.rows[11]?.reviewRequested &&
        ledger.pregates[1]?.verifyOnly && ledger.pregates[1].state === 'queued',
    };
    ctx.recorder.event('proposal-stack', { checks, writes });
    return Object.values(checks).every(Boolean) ? { ok: true } :
      { ok: false, reason: 'Stack lifecycle failed', diff: JSON.stringify({ checks, writes }) };
  },
}];
