// SIM-WORLD supervisors · SUP-GRAPH-VOCAB-DYNAMIC-REGISTER (0.4.2 P1):
// Exercises dynamic vocabulary registration (capability · verb · outcome) proposed by supervisor/user,
// contract + test verification, version-pinned SHA-256 snapshot lowering in lowerGraphV2,
// honest failure on test-fail and unregistered reads, write-failure rollback, and empty/oversized edge cases
// across seeds 1..5 and both engines (legacy + graph).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  GraphVocabRegistry,
  lowerGraphV2,
  lookupPinnedVocab,
  verifyPinnedVocabSnapshot,
  type PinnedGraphVocabSnapshot,
} from '../../../graph-v2/lower.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runGraphVocabDynamicRegister(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `graph-vocab-${ctx.engine}-s${ctx.seed}`);
  const t0 = Date.parse('2026-12-01T01:00:00.000Z') + ctx.seed * 60_000;
  const ver = `0.4.2-s${ctx.seed}`;

  // 1. Supervisor & user propose passing capability, verb, and outcome with input + postcondition contracts.
  const passRegistry = new GraphVocabRegistry(join(root, 'pass'), { now: () => new Date(t0) });
  const rCap = passRegistry.proposeAndRegister({
    kind: 'capability',
    name: `invoice-audit-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'supervisor', id: `supervisor-fin-${ctx.seed}` },
    contract: {
      inputs: ['invoiceId', 'amount'],
      postconditions: ['result.verified == true'],
      contractId: `finance.invoice-audit-s${ctx.seed}@1`,
      tools: 'read-only',
      outputs: ['result', 'evidence'],
    },
    tests: [
      { name: 'valid-invoice', input: { invoiceId: `INV-${ctx.seed}`, amount: 100 + ctx.seed }, output: { result: { verified: true } } },
    ],
  });
  const rVerb = passRegistry.proposeAndRegister({
    kind: 'verb',
    name: `triage-claim-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'user', id: `member-${ctx.seed}` },
    contract: {
      inputs: ['claimId'],
      postconditions: ['result.route'],
      outputs: ['result', 'evidence'],
    },
    tests: [
      { name: 'routes-claim', input: { claimId: `CLM-${ctx.seed}` }, output: { result: { route: `desk-${ctx.seed}` } } },
    ],
  });
  const rOut = passRegistry.proposeAndRegister({
    kind: 'outcome',
    name: `needs-escalation-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'supervisor', id: `supervisor-fin-${ctx.seed}` },
    contract: {
      inputs: ['reason'],
      postconditions: ['result.escalated == true'],
    },
    tests: [
      { name: 'escalated', input: { reason: 'threshold' }, output: { result: { escalated: true } } },
    ],
  });
  if (!rCap.ok || !rVerb.ok || !rOut.ok) {
    return fail('passing-vocab-registration-failed', { rCap, rVerb, rOut });
  }

  const pinned = passRegistry.readPinnedSnapshot(ver);
  if (!verifyPinnedVocabSnapshot(pinned)) {
    return fail('pinned-snapshot-digest-invalid', pinned);
  }
  const lowered = lowerGraphV2(
    `apiVersion: elanous.dev/graph/v2
graph: { id: vocab-sim-s${ctx.seed}, version: 1.0.0, layer: flow, purpose: dynamic-vocab-sim }
entry: audit
nodes:
  - id: audit
    type: invoice-audit-s${ctx.seed}
    with: { invoiceId: '$input.invoiceId', amount: '$input.amount' }
  - id: claim
    type: triage-claim-s${ctx.seed}
    budget: { inner_steps: 4 }
edges:
  - { from: audit, on: outcome, map: { done: claim, needs-escalation-s${ctx.seed}: failed, failed: failed } }
  - { from: claim, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`,
    { label: `vocab-sim-s${ctx.seed}.yaml`, vocabSnapshot: pinned, vocabRegistry: passRegistry },
  );
  if (lowered.errors.length !== 0 || !lowered.template) {
    return fail('registered-vocab-lower-failed', lowered.errors);
  }

  // 2. Test-failing proposals are rejected, never pinned, and unregistered reads fail honestly in ledger.
  const badPost = passRegistry.proposeAndRegister({
    kind: 'capability',
    name: `risky-deploy-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'user', id: `member-${ctx.seed}` },
    contract: { inputs: ['artifact'], postconditions: ['result.safe == true'] },
    tests: [{ name: 'unsafe', input: { artifact: 'pkg' }, output: { result: { safe: false } } }],
  });
  if (badPost.ok || badPost.status !== 'rejected') {
    return fail('failed-test-not-rejected', badPost);
  }
  const latestPinned = passRegistry.readPinnedSnapshot(ver);
  const badLower = lowerGraphV2(
    `apiVersion: elanous.dev/graph/v2
graph: { id: vocab-unreg-s${ctx.seed}, version: 1.0.0, layer: flow, purpose: reject-unregistered }
entry: s1
nodes:
  - { id: s1, type: risky-deploy-s${ctx.seed} }
edges:
  - { from: s1, on: outcome, map: { unregistered-outcome: done, failed: failed } }
terminal: [done, failed]
`,
    { vocabSnapshot: latestPinned, vocabRegistry: passRegistry },
  );
  const directUnreg = lookupPinnedVocab(latestPinned, 'verb', `missing-verb-s${ctx.seed}`, passRegistry, 'sim-read');
  if (badLower.template || badLower.errors.length === 0 || directUnreg.found) {
    return fail('unregistered-vocab-not-rejected', { errors: badLower.errors, directUnreg });
  }

  // 3. Write-failure rollback: never records registered row or leaves partial pin file.
  const failWriteRegistry = new GraphVocabRegistry(join(root, 'write-fail'), {
    appendFile: () => {
      throw new Error('injected ledger append failure');
    },
  });
  const writeFailRes = failWriteRegistry.proposeAndRegister({
    kind: 'capability',
    name: `write-fail-cap-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'supervisor', id: 'supervisor-guard' },
    contract: { inputs: ['target'], postconditions: ['result.ok == true'] },
    tests: [{ name: 'ok', input: { target: 'x' }, output: { result: { ok: true } } }],
  });
  if (
    writeFailRes.ok
    || writeFailRes.status !== 'write-failed'
    || existsSync(failWriteRegistry.pinPath(ver))
    || failWriteRegistry.readLedger().length !== 0
  ) {
    return fail('write-failure-not-rolled-back', writeFailRes);
  }

  // 4. Edge cases: empty name, oversized contract, and tampered snapshot digest all fail closed with ledger record.
  const emptyName = passRegistry.proposeAndRegister({
    kind: 'capability',
    name: '   ',
    version: ver,
    proposedBy: { role: 'user', id: 'edge-user' },
    contract: { inputs: ['x'], postconditions: ['result.ok == true'] },
    tests: [{ name: 'ok', input: { x: 1 }, output: { result: { ok: true } } }],
  });
  const hugeContract = passRegistry.proposeAndRegister({
    kind: 'capability',
    name: `huge-contract-s${ctx.seed}`,
    version: ver,
    proposedBy: { role: 'user', id: 'edge-user' },
    contract: { inputs: ['x'], postconditions: ['result.ok == true'], description: 'X'.repeat(70_000) },
    tests: [{ name: 'ok', input: { x: 1 }, output: { result: { ok: true } } }],
  });
  const tampered: PinnedGraphVocabSnapshot = { ...latestPinned, digest: '0'.repeat(64) };
  const tamperLower = lowerGraphV2(
    `apiVersion: elanous.dev/graph/v2
graph: { id: tamper-s${ctx.seed}, version: 1.0.0, layer: flow, purpose: tamper-check }
entry: a
nodes:
  - { id: a, type: invoice-audit-s${ctx.seed} }
edges:
  - { from: a, to: done }
terminal: [done, failed]
`,
    { vocabSnapshot: tampered },
  );
  const ledger = passRegistry.readLedger();
  const registeredCount = ledger.filter(r => r.event === 'registered').length;
  const rejectedCount = ledger.filter(r => r.event === 'rejected').length;
  const unregReadCount = ledger.filter(r => r.event === 'unregistered-read').length;
  if (
    emptyName.ok
    || hugeContract.ok
    || tamperLower.template
    || registeredCount !== 3
    || rejectedCount !== 3
    || unregReadCount !== 3
  ) {
    return fail('edge-or-ledger-count-mismatch', {
      emptyName,
      hugeContract,
      tamperErrors: tamperLower.errors,
      registeredCount,
      rejectedCount,
      unregReadCount,
    });
  }

  ctx.recorder.event('graph-vocab-dynamic-register', {
    seed: ctx.seed,
    engine: ctx.engine,
    registeredCount,
    rejectedCount,
    unregReadCount,
    writeFailRolledBack: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-VOCAB-DYNAMIC-REGISTER',
    title: 'GRAPH-VOCAB-DYNAMIC-REGISTER: dynamic capability/verb/outcome registration, contract/test verification, version pin, write-fail rollback, honest failure & edges',
    run: runGraphVocabDynamicRegister,
  },
];
