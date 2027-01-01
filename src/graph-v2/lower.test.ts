import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GraphVocabRegistry,
  lowerGraphV2,
  lookupPinnedVocab,
  verifyPinnedVocabSnapshot,
  type GraphVocabProposal,
  type PinnedGraphVocabSnapshot,
} from './lower.js';

test('unknown node word is refused with its path and nearest known word', () => {
  const result = lowerGraphV2(`apiVersion: elanous.dev/graph/v2
graph: { id: unknown-word, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes:
  - id: start
    type: gate
    recip: handler:test
edges:
  - { from: start, on: outcome, map: { done: done } }
terminal: [done]
`);
  expect(result.errors.some(issue => issue.path.includes('recip') && issue.message.includes('recipe'))).toBe(true);
});

test('unknown words are refused in compatibility mode while execute fields still lower', () => {
  const source = `apiVersion: elanous.dev/graph/v2
graph: { id: repair-proof, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: execute, action: land, auto: true }]
edges: [{ from: start, on: outcome, map: { done: done, rework: done, needs-human: done, failed: done } }]
terminal: [done]
`;
  const options = { warnUnknownWords: true, trustedRecipes: true };
  const valid = lowerGraphV2(source, options);
  expect(valid.errors).toEqual([]);
  expect(valid.template?.nodes[0]?.input).toMatchObject({ action: 'land', auto: true });
  const invalid = lowerGraphV2(source.replace('auto: true', 'auto: true, mystery: preserved'), options);
  expect(invalid.errors.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('unknown word'))).toBe(true);
  expect(invalid.warnings.some(issue => issue.path.endsWith('/mystery'))).toBe(false);
});

test('unsupported executable node words are not silently stored as notes', () => {
  for (const word of ['action', 'auto']) {
    const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: lost-word, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: gate, ${word}: execute }]\nedges: [{ from: start, to: done }]\nterminal: [done]\n`;
    expect(lowerGraphV2(source).errors.some(issue => issue.path.endsWith(`/${word}`) && issue.message.includes('not carried yet'))).toBe(true);
  }
});

test('execute action and auto reach the lowered input without overriding with', () => {
  const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: execute-action, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: execute, action: land, auto: true }]\nedges: [{ from: start, on: outcome, map: { done: done, rework: done, needs-human: done, failed: done } }]\nterminal: [done]\n`;
  const result = lowerGraphV2(source, { trustedRecipes: true });
  expect(result.errors).toEqual([]);
  expect(result.template?.nodes[0]?.input).toMatchObject({ action: 'land', auto: true });
  expect(lowerGraphV2(source.replace('auto: true', 'auto: true, with: { action: order }'), { trustedRecipes: true }).errors.some(issue => issue.path.endsWith('/action'))).toBe(true);
  for (const options of [{}, { warnUnknownWords: true }]) {
    const saved = lowerGraphV2(source, options);
    expect(saved.errors).toEqual([]);
    expect(saved.warnings.filter(issue => /\/(action|auto)$/.test(issue.path) && issue.message.includes('word ignored')).map(issue => issue.path.split('/').pop())).toEqual(['action', 'auto']);
    expect(saved.template?.nodes[0]?.input).not.toHaveProperty('action');
    expect(saved.template?.nodes[0]?.input).not.toHaveProperty('auto');
  }
});

test('unsupported input is not silently accepted as a working node input', () => {
  const source = `apiVersion: elanous.dev/graph/v2
 graph: { id: input-word, version: 1.0.0, layer: flow, purpose: test }
 entry: start
 nodes:
   - { id: start, type: gate, input: { secret: lost } }
 edges:
   - { from: start, to: done }
 terminal: [done]
`.replace(/^ /gm, '');
  expect(lowerGraphV2(source).errors.some(issue => issue.path.endsWith('/input') && issue.message.includes('not carried yet'))).toBe(true);
  expect(lowerGraphV2(source, { warnUnknownWords: true }).warnings.some(issue => issue.path.endsWith('/input') && issue.message.includes('not carried yet'))).toBe(true);
  expect(lowerGraphV2(source, { sourceNamespace: 'foreign' }).errors).toEqual([]);
});

test('recipe trust and old saved word compatibility are independent', () => {
  const source = `apiVersion: elanous.dev/graph/v2
 graph: { id: trust, version: 1.0.0, layer: flow, purpose: test }
 entry: start
 nodes:
   - { id: start, type: gate, recipe: 'handler:test', mystery: true }
 edges:
   - { from: start, to: done }
 terminal: [done]
`.replace(/^ /gm, '');
  const untrusted = lowerGraphV2(source, { warnUnknownWords: true });
  expect(untrusted.warnings.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('word ignored'))).toBe(true);
  expect(untrusted.errors.some(issue => issue.path.endsWith('/recipe') && issue.message.includes('only allowed'))).toBe(true);
  const trusted = lowerGraphV2(source.replace(', mystery: true', ''), { trustedRecipes: true });
  expect(trusted.errors).toEqual([]);
  expect(trusted.template?.nodes.find(node => node.nodeId === 'start')?.recipe).toBe('handler:test');
  expect(lowerGraphV2(source.replace('handler:test', 'approval:test').replace(', mystery: true', ''), { trustedRecipes: true }).errors).toEqual([]);
  expect(lowerGraphV2(source.replace('handler:test', 'approval:test')).errors.some(issue => issue.message.includes('only allowed'))).toBe(true);
});

test('handler names lower without losing values and keep the shipped trust boundary', () => {
  const source = `apiVersion: elanous.dev/graph/v2
 graph: { id: handler-values, version: 1.0.0, layer: flow, purpose: test }
 entry: start
 nodes:
   - { id: start, type: agent, handler: kit-trigger-lock-simulation, with: { count: 0, enabled: false, nested: { key: value } } }
 edges:
   - { from: start, to: done }
 terminal: [done]
`.replace(/^ /gm, '');
  const lowered = lowerGraphV2(source, { trustedRecipes: true });
  expect(lowered.errors).toEqual([]);
  expect(lowered.template?.nodes[0]?.recipe).toBe('handler:kit-trigger-lock-simulation');
  expect(lowered.template?.nodes[0]?.input).toEqual({ count: 0, enabled: false, nested: { key: 'value' } });
  expect(lowerGraphV2(source).errors.some(issue => issue.message.includes('only allowed'))).toBe(true);
  for (const bad of [source.replace('kit-trigger-lock-simulation', '../bad'), source.replace('handler: kit-trigger-lock-simulation', 'handler: kit-trigger-lock-simulation, recipe: handler:other'), source.replace('type: agent', 'type: capability')]) {
    expect(lowerGraphV2(bad, { trustedRecipes: true }).errors.length).toBeGreaterThan(0);
  }
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(prefix = 'graph-vocab-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe('GRAPH-VOCAB-DYNAMIC-REGISTER — dynamic vocabulary registration, pinning & honest failure', () => {
  test('supervisor and user proposals pass contract + tests, pin to version, and lower cleanly in lowerGraphV2', () => {
    const root = scratchDir('graph-vocab-pass-');
    const registry = new GraphVocabRegistry(root, { now: () => new Date('2026-12-01T01:00:00.000Z') });

    const capProposal: GraphVocabProposal = {
      kind: 'capability',
      name: 'invoice-audit',
      version: '0.4.2',
      proposedBy: { role: 'supervisor', id: 'supervisor-finance' },
      contract: {
        inputs: ['invoiceId', 'amount'],
        postconditions: ['result.verified == true', 'result.riskScore <= 10'],
        contractId: 'finance.invoice-audit@1',
        tools: 'read-only',
        outputs: ['result', 'evidence'],
      },
      tests: [
        { name: 'low-risk-invoice', input: { invoiceId: 'INV-1', amount: 120 }, output: { result: { verified: true, riskScore: 2 } } },
        { name: 'boundary-risk-invoice', input: { invoiceId: 'INV-2', amount: 500 }, output: { result: { verified: true, riskScore: 10 } } },
      ],
    };

    const verbProposal: GraphVocabProposal = {
      kind: 'verb',
      name: 'triage-claim',
      version: '0.4.2',
      proposedBy: { role: 'user', id: 'member-alpha' },
      contract: {
        inputs: ['claimId'],
        postconditions: ['result.route'],
        outputs: ['result', 'evidence'],
      },
      tests: [
        { name: 'routes-valid-claim', input: { claimId: 'CLM-9' }, output: { result: { route: 'desk-1' } } },
      ],
    };

    const outcomeProposal: GraphVocabProposal = {
      kind: 'outcome',
      name: 'needs-escalation',
      version: '0.4.2',
      proposedBy: { role: 'supervisor', id: 'supervisor-finance' },
      contract: {
        inputs: ['reason'],
        postconditions: ['result.escalated == true'],
      },
      tests: [
        { name: 'escalation-flag', input: { reason: 'threshold-crossed' }, output: { result: { escalated: true } } },
      ],
    };

    const rCap = registry.proposeAndRegister(capProposal);
    const rVerb = registry.proposeAndRegister(verbProposal);
    const rOut = registry.proposeAndRegister(outcomeProposal);

    expect(rCap.ok).toBe(true);
    expect(rCap.status).toBe('registered');
    expect(rCap.entry?.proposedBy).toEqual({ role: 'supervisor', id: 'supervisor-finance' });
    expect(rVerb.ok).toBe(true);
    expect(rVerb.entry?.proposedBy).toEqual({ role: 'user', id: 'member-alpha' });
    expect(rOut.ok).toBe(true);
    expect(rOut.status).toBe('registered');

    // Persisted ledger has 3 registered rows with contracts, test summaries, and digests
    const ledger = registry.readLedger();
    expect(ledger.filter(row => row.event === 'registered')).toHaveLength(3);
    expect(ledger.map(row => [row.event, row.kind, row.name, row.proposedBy?.role])).toEqual([
      ['registered', 'capability', 'invoice-audit', 'supervisor'],
      ['registered', 'verb', 'triage-claim', 'user'],
      ['registered', 'outcome', 'needs-escalation', 'supervisor'],
    ]);

    // Pinned version snapshot round-trips from disk with matching SHA-256 digest
    const pinned = registry.readPinnedSnapshot('0.4.2');
    expect(verifyPinnedVocabSnapshot(pinned)).toBe(true);
    expect(Object.keys(pinned.capabilities)).toEqual(['invoice-audit']);
    expect(Object.keys(pinned.verbs)).toEqual(['triage-claim']);
    expect(Object.keys(pinned.outcomes)).toEqual(['needs-escalation']);

    // Lower a graph v2 document using all 3 dynamically registered vocabulary entries
    const graphSource = `apiVersion: elanous.dev/graph/v2
graph: { id: finance-triage, version: 1.0.0, layer: flow, purpose: dynamic-vocab-e2e }
entry: audit
nodes:
  - id: audit
    type: invoice-audit
    with: { invoiceId: '$input.invoiceId', amount: '$input.amount' }
  - id: claim
    type: triage-claim
    budget: { inner_steps: 4 }
edges:
  - { from: audit, on: outcome, map: { done: claim, needs-escalation: failed, failed: failed } }
  - { from: claim, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;
    const lowered = lowerGraphV2(graphSource, { label: 'finance-triage.yaml', vocabSnapshot: pinned, vocabRegistry: registry });
    expect(lowered.errors).toEqual([]);
    const auditNode = lowered.template?.nodes.find(n => n.nodeId === 'audit');
    const claimNode = lowered.template?.nodes.find(n => n.nodeId === 'claim');
    expect(auditNode?.kind).toBe('capability');
    expect(auditNode?.requires).toBe('finance.invoice-audit@1');
    expect(auditNode?.postconditions).toEqual(['result.verified == true', 'result.riskScore <= 10']);
    expect(auditNode?.contract?.inputs).toEqual(['invoiceId', 'amount']);
    expect(claimNode?.kind).toBe('subgraph');
    expect(claimNode?.call).toBe('verb-triage-claim@^1');
    expect(claimNode?.postconditions).toEqual(['result.route']);
  });

  test('failed contract or failed test cases are rejected, never pinned, and fail honestly when used', () => {
    const root = scratchDir('graph-vocab-reject-');
    const registry = new GraphVocabRegistry(root);

    // 1) Postcondition violated
    const badPost = registry.proposeAndRegister({
      kind: 'capability',
      name: 'risky-deploy',
      version: '0.4.2',
      proposedBy: { role: 'user', id: 'member-beta' },
      contract: { inputs: ['artifact'], postconditions: ['result.safe == true'] },
      tests: [{ name: 'unsafe-case', input: { artifact: 'pkg-1' }, output: { result: { safe: false } } }],
    });
    expect(badPost.ok).toBe(false);
    expect(badPost.status).toBe('rejected');
    expect(badPost.reason).toContain('postcondition failed');

    // 2) Missing required input in test case
    const badInput = registry.proposeAndRegister({
      kind: 'verb',
      name: 'ship-fast',
      version: '0.4.2',
      proposedBy: { role: 'supervisor', id: 'supervisor-rel' },
      contract: { inputs: ['releaseId', 'receiptSha'], postconditions: ['result.ok == true'] },
      tests: [{ name: 'missing-sha', input: { releaseId: '0.4.2' }, output: { result: { ok: true } } }],
    });
    expect(badInput.ok).toBe(false);
    expect(badInput.status).toBe('rejected');
    expect(badInput.reason).toContain('missing input "receiptSha"');

    // 3) Explicit test failure on outcome
    const badOutcome = registry.proposeAndRegister({
      kind: 'outcome',
      name: 'silent-skip',
      version: '0.4.2',
      proposedBy: { role: 'user', id: 'member-beta' },
      contract: { inputs: ['reason'], postconditions: ['result.recorded == true'] },
      tests: [{ name: 'explicit-fail', input: { reason: 'none' }, output: { result: { recorded: true } }, passed: false }],
    });
    expect(badOutcome.ok).toBe(false);
    expect(badOutcome.status).toBe('rejected');

    const pinned = registry.pinSnapshot('0.4.2');
    expect(pinned.capabilities).toEqual({});
    expect(pinned.verbs).toEqual({});
    expect(pinned.outcomes).toEqual({});

    // Using rejected/unregistered capability or outcome fails honestly and logs unregistered-read
    const badGraph = `apiVersion: elanous.dev/graph/v2
graph: { id: rejected-use, version: 1.0.0, layer: flow, purpose: reject-unregistered }
entry: step1
nodes:
  - { id: step1, type: risky-deploy }
edges:
  - { from: step1, on: outcome, map: { silent-skip: done, failed: failed } }
terminal: [done, failed]
`;
    const lowered = lowerGraphV2(badGraph, { vocabSnapshot: pinned, vocabRegistry: registry });
    expect(lowered.template).toBeUndefined();
    expect(lowered.errors.some(e => e.message.includes('risky-deploy'))).toBe(true);
    expect(lowered.errors.some(e => e.message.includes('미등록 결과 어휘: silent-skip'))).toBe(true);

    // Direct lookup of unregistered vocabulary also records honest failure
    const direct = lookupPinnedVocab(pinned, 'verb', 'ship-fast', registry, 'direct-read');
    expect(direct.found).toBe(false);
    expect(direct.error).toContain('미등록 verb 어휘: ship-fast');

    const ledger = registry.readLedger();
    expect(ledger.filter(r => r.event === 'registered')).toEqual([]);
    expect(ledger.filter(r => r.event === 'rejected').map(r => r.name)).toEqual(['risky-deploy', 'ship-fast', 'silent-skip']);
    expect(ledger.filter(r => r.event === 'unregistered-read').map(r => [r.kind, r.name])).toEqual([
      ['capability', 'risky-deploy'],
      ['outcome', 'silent-skip'],
      ['verb', 'ship-fast'],
    ]);
  });

  test('registration write failure never records a registered row or activates the vocabulary', () => {
    const root = scratchDir('graph-vocab-writefail-');
    const validProposal: GraphVocabProposal = {
      kind: 'capability',
      name: 'ledger-guard',
      version: '0.4.2',
      proposedBy: { role: 'supervisor', id: 'supervisor-guard' },
      contract: { inputs: ['target'], postconditions: ['result.ok == true'] },
      tests: [{ name: 'ok', input: { target: 'x' }, output: { result: { ok: true } } }],
    };

    // Case A: pin file write fails
    const failPin = new GraphVocabRegistry(join(root, 'pin-fail'), {
      writeFile: () => { throw new Error('disk full on pin write'); },
    });
    const resPin = failPin.proposeAndRegister(validProposal);
    expect(resPin.ok).toBe(false);
    expect(resPin.status).toBe('write-failed');
    expect(failPin.pinSnapshot('0.4.2').capabilities).toEqual({});
    expect(failPin.readLedger().filter(r => r.event === 'registered')).toEqual([]);
    expect(failPin.readLedger().filter(r => r.event === 'write-failed')).toHaveLength(1);

    // Case B: pin write succeeds, then ledger append fails → pin file is rolled back and memory stays clean
    const failLedgerDir = join(root, 'ledger-fail');
    const failLedger = new GraphVocabRegistry(failLedgerDir, {
      appendFile: () => { throw new Error('ledger append EACCES'); },
    });
    const resLedger = failLedger.proposeAndRegister(validProposal);
    expect(resLedger.ok).toBe(false);
    expect(resLedger.status).toBe('write-failed');
    expect(failLedger.pinSnapshot('0.4.2').capabilities).toEqual({});
    expect(existsSync(failLedger.pinPath('0.4.2'))).toBe(false);
    expect(failLedger.readLedger()).toEqual([]);
  });

  test('version pinning isolates snapshots across versions, rejects tampered digests, and handles empty/oversized edge inputs', () => {
    const root = scratchDir('graph-vocab-pin-edge-');
    const registry = new GraphVocabRegistry(root);

    // Register in 0.4.2, then register a different capability only in 0.4.3
    const reg42 = registry.proposeAndRegister({
      kind: 'capability',
      name: 'v42-cap',
      version: '0.4.2',
      proposedBy: { role: 'supervisor', id: 'sup-1' },
      contract: { inputs: ['a'], postconditions: ['result.ok == true'] },
      tests: [{ name: 'ok', input: { a: 1 }, output: { result: { ok: true } } }],
    });
    expect(reg42.ok).toBe(true);
    const snap42 = registry.pinSnapshot('0.4.2');

    const reg43 = registry.proposeAndRegister({
      kind: 'capability',
      name: 'v43-only',
      version: '0.4.3',
      proposedBy: { role: 'supervisor', id: 'sup-1' },
      contract: { inputs: ['a'], postconditions: ['result.ok == true'] },
      tests: [{ name: 'ok', input: { a: 1 }, output: { result: { ok: true } } }],
    });
    expect(reg43.ok).toBe(true);
    const snap43 = registry.pinSnapshot('0.4.3');

    // 0.4.3 vocabulary does NOT leak into pinned 0.4.2 snapshot
    expect(lookupPinnedVocab(snap42, 'capability', 'v43-only').found).toBe(false);
    expect(lookupPinnedVocab(snap43, 'capability', 'v43-only').found).toBe(true);
    expect(lookupPinnedVocab(snap42, 'capability', 'store').found).toBe(true); // builtin preserved

    // Tampered snapshot digest fails closed in lowerGraphV2
    const tampered: PinnedGraphVocabSnapshot = { ...snap42, digest: '0'.repeat(64) };
    const tamperRes = lowerGraphV2(`apiVersion: elanous.dev/graph/v2
graph: { id: tamper-check, version: 1.0.0, layer: flow, purpose: digest-check }
entry: step1
nodes:
  - { id: step1, type: v42-cap }
edges:
  - { from: step1, to: done }
terminal: [done, failed]
`, { vocabSnapshot: tampered });
    expect(tamperRes.template).toBeUndefined();
    expect(tamperRes.errors[0]?.message).toContain('digest 불일치');

    // Edge: empty name rejected cleanly
    const emptyName = registry.proposeAndRegister({
      kind: 'capability',
      name: '   ',
      version: '0.4.2',
      proposedBy: { role: 'user', id: 'member-edge' },
      contract: { inputs: ['x'], postconditions: ['result.ok == true'] },
      tests: [{ name: 'ok', input: { x: 1 }, output: { result: { ok: true } } }],
    });
    expect(emptyName.ok).toBe(false);
    expect(emptyName.status).toBe('rejected');
    expect(emptyName.reason).toContain('invalid-name');

    // Edge: oversized contract (> 65536 bytes from graphs/policies/graph-vocab-register.yaml) rejected cleanly
    const hugeContract = registry.proposeAndRegister({
      kind: 'capability',
      name: 'huge-contract-cap',
      version: '0.4.2',
      proposedBy: { role: 'user', id: 'member-edge' },
      contract: {
        inputs: ['x'],
        postconditions: ['result.ok == true'],
        description: 'A'.repeat(70_000),
      },
      tests: [{ name: 'ok', input: { x: 1 }, output: { result: { ok: true } } }],
    });
    expect(hugeContract.ok).toBe(false);
    expect(hugeContract.status).toBe('rejected');
    expect(hugeContract.reason).toContain('contract-too-large');
    expect(registry.pinSnapshot('0.4.2').capabilities['huge-contract-cap']).toBeUndefined();
  });
});

test('untrusted references in extension and input values are refused', () => {
  for (const field of [
    "ext: { plugin.note: 'handler:test' }",
    "ext: { plugin.note: 'handler: test' }",
    "ext: { plugin.note: '  HANDLER:\t shell' }",
    "with: { note: 'cmd:test' }",
    "with: { handler: shell }",
    "with: { Handler: shell }",
    "with: { cmd: shell }",
    "with: { CMD: shell }",
    "with: { cmd: [shell, argument] }",
  ]) {
    const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: hidden, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: gate, ${field} }]\nedges: [{ from: start, on: outcome, map: { done: done } }]\nterminal: [done]\n`;
    expect(lowerGraphV2(source, { warnUnknownWords: true }).errors.some(issue => issue.message.includes('only allowed'))).toBe(true);
  }
  const trusted = lowerGraphV2(`apiVersion: elanous.dev/graph/v2\ngraph: { id: trusted, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: gate, recipe: 'handler:test' }]\nedges: [{ from: start, on: outcome, map: { done: done } }]\nterminal: [done]\n`, { trustedRecipes: true });
  expect(trusted.errors).toEqual([]);
  const trustedExt = lowerGraphV2(`apiVersion: elanous.dev/graph/v2\ngraph: { id: trusted-ext, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: gate, ext: { plugin.note: '  HANDLER:\t shell' } }]\nedges: [{ from: start, on: outcome, map: { done: done } }]\nterminal: [done]\n`, { trustedRecipes: true });
  expect(trustedExt.errors.some(issue => issue.message.includes('실행 코드'))).toBe(true);
});

test('source namespaces preserve unknown fields without rejecting or dropping them', () => {
  const source = `apiVersion: elanous.dev/graph/v2
 graph: { id: namespaced-unknown, version: 1.0.0, layer: flow, purpose: test, futureGraph: { kept: true } }
 entry: start
 nodes: [{ id: start, type: gate, futureNode: [a, b] }]
 edges: [{ from: start, to: done }]
 terminal: [done]
 futureRoot: { raw: 9 }
`.replace(/^ /gm, '');
  const imported = lowerGraphV2(source, { sourceNamespace: 'n8n' });
  expect(imported.errors).toEqual([]);
  expect(imported.bundleExt?.['n8n.unmapped']).toEqual({ futureRoot: { raw: 9 } });
  expect(imported.template?.ext?.['n8n.unmapped']).toEqual({ futureGraph: { kept: true } });
  expect(imported.template?.nodes[0]?.ext?.['n8n.unmapped']).toEqual({ futureNode: ['a', 'b'] });
  expect(lowerGraphV2(source).errors.some(issue => issue.path.endsWith('/futureNode'))).toBe(true);
});

test('namespaced extensions remain preserved', () => {
  const source = `apiVersion: elanous.dev/graph/v2
graph: { id: ext-test, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: gate, ext: { owner.notes: { text: preserve-me } } }]
edges: [{ from: start, to: done }]
terminal: [done]
`;
  const result = lowerGraphV2(source);
  expect(result.errors).toEqual([]);
  expect(JSON.stringify(result)).toContain('preserve-me');
});

test('nested format words are refused with their exact location and name', () => {
  const base = `apiVersion: elanous.dev/graph/v2
graph: { id: nested, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: gate }]
edges: [{ from: start, to: done }]
terminal: [done]
`;
  for (const [addition, path] of [
    ['budget: { inner_steps: 1, mystery: true }', '/nodes/0/budget/mystery'],
    ['map: { over: "$input", as: item, mystery: true }', '/nodes/0/map/mystery'],
    ['map: { over: "$input", as: item, where: { left: "$item", op: "==", right: 1, mystery: true } }', '/nodes/0/map/where/mystery'],
    ['input: { memoryScope: instance, mystery: true }', '/nodes/0/input/mystery'],
    ['contract: { inputs: [], outputs: [], tools: none, mystery: true }', '/nodes/0/contract/mystery'],
    ['hitl: { options: [{ key: y, exit: yes, mystery: true }] }', '/nodes/0/hitl/options/0/mystery'],
  ] as const) {
    const result = lowerGraphV2(base.replace('type: gate', `type: gate, ${addition}`), { trustedRecipes: true });
    expect(result.errors.some(issue => issue.path.endsWith(path) && issue.message.includes("'mystery'")), path).toBe(true);
  }
  const budget = lowerGraphV2(base + 'loop: { budget: { wall: 1h, mystery: true } }\n');
  expect(budget.errors.some(issue => issue.path.endsWith('/loop/budget/mystery') && issue.message.includes("'mystery'"))).toBe(true);
});
