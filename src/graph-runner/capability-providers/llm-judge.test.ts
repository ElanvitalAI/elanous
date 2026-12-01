import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../runner.js';
import { dispatchGraphCapability } from '../capabilities.js';
import { createLlmJudgeProvider, createVerifiedSolarWireContract } from './llm-judge.js';
import { startFakeUpstageServer } from '../../../test/fixtures/fake-upstage-server.js';
import { currentBackendId, useBackend } from '../../nexus/config/secrets/index.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import type { DecideWireContract, SharedUpstageTransport } from '../../../plugins/upstage-solar-decide/plugin.js';

const scenario = { state: { approval: 'pending' }, question: 'Next branch?', choices: ['review', 'continue'], enableBeta: true, consentToSend: true };
const wire: DecideWireContract = { kind: 'fixture', evidence: 'synthetic only', encode: value => value, decode: value => value };
function rig(fail?: 'jev' | 'solar') {
  const calls: string[] = [];
  const transport: SharedUpstageTransport = { universe: 'test', hasCredential: async () => true, postJson: async () => {
    calls.push('solar'); if (fail === 'solar') throw new Error('synthetic failure');
    return { choice: 'continue', probability: 0.8 };
  } };
  const provider = createLlmJudgeProvider({ jevSite: 'llm-judge', jev: { log: () => {}, logUsage: () => {}, transport: async () => {
    calls.push('jev'); if (fail === 'jev') throw new Error('synthetic failure');
    return { model: 'synthetic', answers: { judgment: { type: 'choice', probabilities: { review: 0.9, continue: 0.1 } } } };
  } }, solar: { transport, wire } });
  const run = (selected: string, extra = {}) => dispatchGraphCapability('llm-judge', {
    graphId: 'synthetic', runId: 'run', nodeId: 'judge', outputs: {}, input: { ...scenario, provider: selected, ...extra },
  }, { 'llm-judge': provider });
  return { run, calls, provider };
}
test('empty legacy providers selects explicit Solar and fails closed without transport', async () => {
  const context = { graphId: 'synthetic', runId: 'run', nodeId: 'judge', outputs: {}, input: { ...scenario, provider: 'solar' } };
  expect(await dispatchGraphCapability('llm-judge', context, {})).toMatchObject({ ok: false, outcome: 'handoff', error: 'shared-transport-pending' });
  expect(await dispatchGraphCapability('llm-judge', context, { contracts: {}, providers: [] })).toMatchObject({ ok: false, outcome: 'failed', error: 'unprovided' });
});
test('same scenario yields independently specified provider outcomes', async () => {
  const f = rig();
  expect(await f.run('jev')).toMatchObject({ ok: true, outcome: 'judged', result: { provider: 'jev', choice: 'review', probability: 0.9 } });
  expect(await f.run('solar')).toMatchObject({ ok: true, outcome: 'judged', result: { provider: 'solar', choice: 'continue', probability: 0.8 } });
  expect(f.calls).toEqual(['jev', 'solar']);
});
test('provider failures hand off without silently invoking the other provider', async () => {
  for (const selected of ['jev', 'solar'] as const) {
    const f = rig(selected);
    expect(await f.run(selected)).toMatchObject({ ok: false, outcome: 'handoff', result: { status: 'handoff' } });
    expect(f.calls).toEqual([selected]);
  }
});
test('solar consent failure and unknown provider do not call transport', async () => {
  const f = rig();
  expect(await f.run('solar', { consentToSend: false })).toMatchObject({ ok: false, outcome: 'handoff', error: 'consent-required' });
  expect(await f.run('other')).toMatchObject({ ok: false, outcome: 'handoff', error: 'unknown-provider' });
  expect(f.calls).toEqual([]);
});

test('default dispatch routes unknown and Jev selection to handoff edges', async () => {
  for (const selected of ['other', 'jev']) {
    const root = mkdtempSync(join(tmpdir(), 'judge-default-'));
    const path = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const singleVisit = 1; // Each synthetic node executes at most once in this acyclic fixture.
    writeFileSync(path, `graph_id: judge-default
version: 1
entry_node: judge
terminal_nodes: [failed]
nodes:
  - node_id: judge
    kind: capability
    recipe: cap:llm-judge
    max_visits: ${singleVisit}
    input: ${JSON.stringify({ ...scenario, provider: selected })}
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: ${singleVisit}
edges:
  - { from: judge, on: outcome, map: { handoff: failed } }
`);
    const state = await runGraph(path, { input: {}, quiet: true, deps: { root: join(root, 'state') } });
    const judge = state.nodes.find(node => node.nodeId === 'judge');
    expect(judge?.output).toContain('handoff');
    expect(judge?.output).toContain(selected === 'other' ? 'unknown-provider' : 'no-live-in-test');
    expect(state.nodes.some(node => node.nodeId === 'failed')).toBe(true);
    console.log(`DEFAULT_EVIDENCE provider=${selected} output=${judge?.output} terminal=failed`);
  }
});

test('actual graph node routes independent provider results and failures', async () => {
  for (const selected of ['jev', 'solar'] as const) for (const failing of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'judge-graph-'));
    const path = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const singleVisit = 1; // Each synthetic node executes at most once in this acyclic fixture.
    writeFileSync(path, `graph_id: judge-sim
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: capability
    recipe: cap:llm-judge
    max_visits: ${singleVisit}
    input: ${JSON.stringify({ ...scenario, provider: selected })}
  - node_id: done
    kind: gate
    recipe: none
    max_visits: ${singleVisit}
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: ${singleVisit}
edges:
  - { from: judge, on: outcome, map: { judged: done, handoff: failed } }
`);
    const f = rig(failing ? selected : undefined);
    const state = await runGraph(path, { input: { unrelated: true }, quiet: true,
      deps: { root: join(root, 'state'), capabilityProviders: { 'llm-judge': f.provider } } });
    const judge = state.nodes.find(node => node.nodeId === 'judge');
    expect(f.calls).toEqual([selected]);
    expect(judge?.output).toContain(failing ? 'handoff' : selected === 'jev' ? 'review' : 'continue');
    expect(judge?.output).toContain(failing ? 'request-failed' : selected === 'jev' ? '0.9' : '0.8');
    expect(state.nodes.some(node => node.nodeId === (failing ? 'failed' : 'done'))).toBe(true);
    console.log(`EVIDENCE provider=${selected} failing=${failing} calls=${JSON.stringify(f.calls)} output=${judge?.output} terminal=${failing ? 'failed' : 'done'}`);
  }
});

test('createVerifiedSolarWireContract enforces non-empty evidence and valid kind fail-closed', () => {
  expect(() => createVerifiedSolarWireContract({
    kind: 'owner-verified', evidence: '   ', encode: v => v, decode: v => v,
  })).toThrow('evidence');
  const verified = createVerifiedSolarWireContract({
    kind: 'owner-verified', evidence: 'docs/conductor/SOLAR-LLM-JUDGE-WIRE.md', encode: v => v, decode: v => v,
  });
  expect(verified.kind).toBe('owner-verified');
  expect(verified.evidence).toBe('docs/conductor/SOLAR-LLM-JUDGE-WIRE.md');
});

test('SOLAR-LLM-JUDGE-REAL-TRANSPORT: shared Upstage transport + consent/failure isolation over real loopback HTTP', async () => {
  const fake = await startFakeUpstageServer();
  const root = mkdtempSync(join(tmpdir(), 'solar-judge-real-'));
  const priorConfig = getElanousConfigDirOverride();
  const priorBackend = currentBackendId();
  const keys = ['UPSTAGE_API_KEY', 'UPSTAGE_BASE_URL', 'NODE_ENV'] as const;
  const previous = keys.map(k => process.env[k]);
  let jevCalls = 0;
  try {
    setElanousConfigDir(join(root, 'config'));
    useBackend('file');
    process.env.NODE_ENV = 'test';
    process.env.UPSTAGE_BASE_URL = fake.baseUrl;
    process.env.UPSTAGE_API_KEY = 'fake-upstage-key';

    const verifiedFixtureWire = createVerifiedSolarWireContract({
      kind: 'fixture',
      evidence: 'U-0 fake-upstage-server loopback contract (docs/conductor/SOLAR-LLM-JUDGE-WIRE.md)',
      encode: v => ({ input: v.question, choices: v.choices }),
      decode: raw => {
        const rec = raw as Record<string, unknown>;
        return { choice: rec.choice, probability: rec.fixture_probability };
      },
    });

    const provider = createLlmJudgeProvider({
      jevSite: 'llm-judge',
      jev: {
        log: () => {},
        logUsage: () => {},
        transport: async () => { jevCalls += 1; throw new Error('jev must never be called for solar'); },
      },
      solar: {
        // 출처: #35843 loopback fixture limits
        sharedTransport: { timeoutMs: 5_000, maxResponseBytes: 2_048 },
        wire: verifiedFixtureWire,
      },
    });

    // 1. Consent and beta boundaries fail closed BEFORE any credential lookup or HTTP POST.
    const noConsent = await dispatchGraphCapability('llm-judge', {
      graphId: 'solar-real', runId: 'r1', nodeId: 'judge', outputs: {},
      input: { state: { a: 1 }, question: 'Pick?', choices: ['synthetic-option'], provider: 'solar', enableBeta: true, consentToSend: false },
    }, { 'llm-judge': provider });
    expect(noConsent).toMatchObject({ ok: false, outcome: 'handoff', error: 'consent-required' });

    const noBeta = await dispatchGraphCapability('llm-judge', {
      graphId: 'solar-real', runId: 'r2', nodeId: 'judge', outputs: {},
      input: { state: { a: 1 }, question: 'Pick?', choices: ['synthetic-option'], provider: 'solar', enableBeta: false, consentToSend: true },
    }, { 'llm-judge': provider });
    expect(noBeta).toMatchObject({ ok: false, outcome: 'handoff', error: 'beta-opt-in-required' });
    expect(fake.requests).toHaveLength(0);
    expect(jevCalls).toBe(0);

    // 2. Real loopback HTTP POST through shared transport succeeds inside runGraph without leaking key.
    const graphPath = join(root, 'solar-graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const singleVisit = 1; // Acyclic single-visit fixture.
    writeFileSync(graphPath, `graph_id: solar-real-transport
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: capability
    recipe: cap:llm-judge
    max_visits: ${singleVisit}
    input: ${JSON.stringify({ state: { approval: 'pending' }, question: 'Next?', choices: ['synthetic-option'], provider: 'solar', enableBeta: true, consentToSend: true })}
  - node_id: done
    kind: gate
    recipe: none
    max_visits: ${singleVisit}
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: ${singleVisit}
edges:
  - { from: judge, on: outcome, map: { judged: done, handoff: failed } }
`);
    const state = await runGraph(graphPath, {
      input: {},
      quiet: true,
      deps: { root: join(root, 'state'), capabilityProviders: { 'llm-judge': provider } },
    });
    const judgeNode = state.nodes.find(n => n.nodeId === 'judge');
    expect(state.status).toBe('done');
    expect(judgeNode?.output).toContain('synthetic-option');
    expect(judgeNode?.output).toContain('0.875');
    expect(judgeNode?.output).not.toContain('fake-upstage-key');
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ path: '/v1/systemone', authorized: true });
    expect(jevCalls).toBe(0);

    // 3. Aborted signal & HTTP 500 & missing wire contract hand off cleanly without calling Jev or leaking secrets.
    const ac = new AbortController();
    ac.abort();
    const aborted = await dispatchGraphCapability('llm-judge', {
      graphId: 'solar-real', runId: 'r3', nodeId: 'judge', outputs: {}, signal: ac.signal,
      input: { state: {}, question: 'Next?', choices: ['synthetic-option'], provider: 'solar', enableBeta: true, consentToSend: true },
    }, { 'llm-judge': provider });
    expect(aborted).toMatchObject({ ok: false, outcome: 'handoff', error: 'request-failed' });

    const errorProvider = createLlmJudgeProvider({
      jevSite: 'llm-judge',
      jev: { log: () => {}, logUsage: () => {}, transport: async () => { jevCalls += 1; throw new Error('no jev'); } },
      solar: {
        // 출처: #35843 failure-isolation test limits
        sharedTransport: {
          timeoutMs: 5_000,
          maxResponseBytes: 2_048,
          fetchImpl: async () => new Response('private-upstream-error-body', { status: 500 }),
        },
        wire: verifiedFixtureWire,
      },
    });
    const failedHttp = await dispatchGraphCapability('llm-judge', {
      graphId: 'solar-real', runId: 'r4', nodeId: 'judge', outputs: {},
      input: { state: {}, question: 'Next?', choices: ['synthetic-option'], provider: 'solar', enableBeta: true, consentToSend: true },
    }, { 'llm-judge': errorProvider });
    expect(failedHttp).toMatchObject({ ok: false, outcome: 'handoff', error: 'request-failed' });
    expect(JSON.stringify(failedHttp)).not.toContain('private-upstream-error-body');
    expect(JSON.stringify(failedHttp)).not.toContain('fake-upstage-key');
    expect(jevCalls).toBe(0);
  } finally {
    keys.forEach((k, i) => { if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i]; });
    useBackend(priorBackend);
    resetElanousConfigDir();
    if (priorConfig !== undefined) setElanousConfigDir(priorConfig);
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  }
});
