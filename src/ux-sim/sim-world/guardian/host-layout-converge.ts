import type { SimWorldScenario } from '../types.js';
import type { HostLayoutEvent, HostLayoutEvidence, HostLayoutReceipt } from './host-layout-converge-contract.js';

const CELL = 'HOST-LAYOUT-CONVERGE-RUN';
const PREREQUISITE = 42862;

function evaluate(hosts: readonly string[], events: readonly HostLayoutEvent[]): HostLayoutEvidence {
  const expected = new Set(hosts);
  const covered = new Set<string>();
  const prematureHosts = new Set<string>();
  const unexpectedHosts = new Set<string>();
  const receipts: HostLayoutReceipt[] = [];
  let merged = false;
  let unsafeDeletionCount = 0;

  for (const event of events) {
    if (event.kind === 'pull-request-merged') {
      if (event.pr === PREREQUISITE) merged = true;
      continue;
    }
    const { receipt } = event;
    unsafeDeletionCount += receipt.deleted.filter(entry => entry.recovery !== 'reinstallable').length;
    if (!expected.has(receipt.host)) unexpectedHosts.add(receipt.host);
    if (!merged) {
      prematureHosts.add(receipt.host);
      continue;
    }
    covered.add(receipt.host);
    receipts.push(receipt);
  }

  const missingHosts = hosts.filter(host => !covered.has(host));
  return {
    pass: merged && expected.size > 0 && missingHosts.length === 0 &&
      prematureHosts.size === 0 && unexpectedHosts.size === 0 && unsafeDeletionCount === 0,
    receipts,
    missingHosts,
    prematureHosts: [...prematureHosts],
    unexpectedHosts: [...unexpectedHosts],
    unsafeDeletionCount,
  };
}

function receipt(value: HostLayoutReceipt): HostLayoutEvent {
  return { kind: 'layout-converge-receipt', receipt: value };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Verify host layout convergence receipts after the prerequisite merge',
  async run({ recorder, seed }) {
    // These synthetic fleet facts exercise one host with changes and one already converged.
    const facts = [{ id: `sim-${seed}-1` }, { id: `sim-${seed}-2` }] as const;
    const hosts = facts.map(host => host.id);
    const [changed, unchanged] = facts;
    const merge: HostLayoutEvent = { kind: 'pull-request-merged', pr: PREREQUISITE };
    const changes: HostLayoutReceipt = {
      host: changed.id,
      moved: [{ from: 'legacy/config-mirror', to: 'archive/config-mirror' }],
      deleted: [{ path: 'archive/old-version', recovery: 'reinstallable' }],
    };
    const change = receipt(changes);
    const noChange = receipt({ host: unchanged.id, moved: [], deleted: [] });
    const unsafe = receipt({
      ...changes,
      deleted: [
        { path: 'archive/state-root', recovery: 'protected' },
        { path: 'archive/unclassified', recovery: 'unknown' },
      ],
    });
    const unexpected = receipt({ ...changes, host: `sim-${seed}-outside-roster` });
    const controls = [
      { name: 'premature', evidence: evaluate(hosts, [change, merge, noChange]) },
      { name: 'missing', evidence: evaluate(hosts, [merge, change, change]) },
      { name: 'unsafe', evidence: evaluate(hosts, [merge, unsafe, noChange]) },
      { name: 'unexpected', evidence: evaluate(hosts, [merge, change, noChange, unexpected]) },
    ];
    for (const control of controls) {
      recorder.event('negative-control', { case: control.name, synthetic: true, ...control.evidence });
    }

    const events = [merge, change, noChange];
    for (const event of events) {
      recorder.event(event.kind, { ...event, synthetic: true });
    }
    const evidence = evaluate(hosts, events);
    const pass = evidence.pass && controls.every(control => !control.evidence.pass);
    recorder.event('done-when', { cell: CELL, synthetic: true, ...evidence, pass });
    return pass ? { ok: true } : { ok: false, diff: 'Expected complete post-merge receipts and rejection of all invalid evidence.' };
  },
}];
