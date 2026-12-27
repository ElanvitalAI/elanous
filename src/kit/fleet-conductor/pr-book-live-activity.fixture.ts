import { mock } from 'bun:test';
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// The federation is the external server boundary; the activity interpretation stays live.
mock.module('../../els/federation-client.js', () => ({ federationPanesForPool: async () => [] }));

async function main(): Promise<void> {
  const { liveDeps, runConductorNode, readLedger } = await import('./graph-nodes.js');
  const { pregateLaneDir, writePregateReceipt } = await import('../receipt/index.js');
  const root = process.env.ELANOUS_STATE_DIR!;
  const source = process.env.ELANOUS_STATE_DIR_SOURCE;
  if (!source) throw new Error('ELANOUS_STATE_DIR_SOURCE is required with ELANOUS_STATE_DIR');
  mkdirSync(join(root, 'agent-missions'), { recursive: true });
  const d = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const receipt = { pr: 302, head, host: 'host-a', status: d.policy.pregate.passStatus };
  writePregateReceipt(join(pregateLaneDir('PREGATE-GREEN', root), `302-${head.slice(0, 12)}-host-a`), receipt, receipt);
  const old = new Date(Date.now() - (d.policy.foreignPr.idleMin + 10) * 60_000).toISOString();
  let pushes = 0;
  const ports = {
    ...d.ports,
    proposalSnapshot: () => [
      { number: 300, state: 'OPEN', headRefName: 'UX/work-300', title: '[UX] owner', headRefOid: base, baseRefName: d.policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: old, updatedAt: old },
      { number: 302, state: 'OPEN', headRefName: `fleet/proposal-300-${base.slice(0, 12)}`, headRefOid: head, baseRefName: 'UX/work-300', isDraft: true, isCrossRepository: false, createdAt: old },
    ],
    hqLaneText: () => '',
    proposalGit: (args: string[]) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${base}\t${args[3]}\n${head}\t${args[4]}\n` };
      if (args[0] === 'push') pushes++;
      return { status: 0, stdout: '', stderr: args[0] === 'push' ? `   aaaaaaa..bbbbbbb  ${head} -> UX/work-300\n` : '' };
    },
    deltaReview: () => true,
  };
  const deps = { ...d, ports };
  await runConductorNode('pr-book', deps);
  const ledger = readLedger(deps);
  assert.equal(ledger.proposalSweep?.rows[302]?.adopted, true);
  assert.equal(ledger.pregates[300]?.verifyOnly, true);
  assert.equal(pushes, 1);
  await runConductorNode('pr-book', deps);
  assert.equal(pushes, 1);
  const repeated = readLedger(deps);
  assert.equal(repeated.proposalSweep?.rows[302]?.adopted, true);
  assert.equal(repeated.pregates[300]?.verifyOnly, true);
}
await main();
