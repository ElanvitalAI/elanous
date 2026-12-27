// FLEET-CANARY-ONE-PROBE (대표 12-21 01:1x «카나리 3회 너무 많아요 · 1번 성공이면 시작»): the implement probe alone decides
// bulk placement (ops value bulk_open · default required 1 of p1) · repair probes observe only. Scenes: 1/1 → open · 0/1 → hold ·
// ledger moves the rule · OP decision door opens · mutants RED.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { decisionRuleInput, evaluateDecisionNode, parseGraphDecisionNodeSpec } from '../../../graph-runner/decision-node.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { canaryPolicy } from '../../../kit/pr-steward/fleet-canary.js';
import { bulkHeld, canaryLedger, queueCanary } from '../../../worker/fleet-canary-ledger.js';
import { afterRail, applyCanaryFact, openCanaryByDecision, verifyCanary, type Ports } from '../../../worker/fleet-canary.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';

const policySource = readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8');
const railFile = join(import.meta.dir, '../../../../graphs/ops/rail.yaml');
const railSource = oldFormText(readFileSync(railFile, 'utf8'), railFile);
const sha = 'c'.repeat(40);

type Outcome = { implement: boolean; repairs: [boolean, boolean] };
function world(o: Outcome) {
  const root = mkdtempSync(join(tmpdir(), 'canary-one-'));
  const db = canaryLedger(root);
  try {
    db.query("INSERT INTO installs VALUES (?, ?, 'fleet-bulk-hold', 'rail-sim-1', 1)").run(sha, new Date().toISOString());
    db.query('INSERT INTO events VALUES (?, ?, ?)').run('rail-sim-1', sha, new Date().toISOString());
    [o.implement, ...o.repairs].forEach((ok, i) => {
      const goal = (i ? 'repair' : 'implement') + '-' + sha.slice(0, 12) + '-' + (i + 1);
      const row = { kind: 'fleet-canary', installSha: sha, host: 'h' + i, spot: i === 0, goal, owner: 'TC',
        stage: ok ? 'S10' : 'S9', reason: ok ? 'ok' : 'pr/head-mismatch', sha: ok ? 'd'.repeat(40) : null, pr: ok ? 100 + i : null, ms: 1, detail: '' };
      db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, goal, JSON.stringify(row));
      if (!ok) db.query('INSERT INTO pending VALUES (?, ?, ?)').run(sha, goal, JSON.stringify(row));
    });
  } finally { db.close(); }
  const cards: string[] = [];
  const ports: Ports = { incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string }) => { cards.push(e.owner); } } };
  return { root, cards, ports, done: () => rmSync(root, { recursive: true, force: true }) };
}

async function gate(root: string, ports: Ports, rail = railSource) {
  const node = railCanaryNode(root, ports);
  const outputs: Record<string, unknown> = { canary: { result: { installSha: sha } } };
  const call = (nodeInput: Record<string, unknown>) =>
    node({ nodeInput, input: {}, outputs } as unknown as Parameters<typeof node>[0]) as Promise<{ outcome: string; result: Record<string, unknown> }>;
  outputs['canary-verify'] = await call({ action: 'verify', source: 'canary' });
  const raw = parse(rail).nodes.find((n: { node_id: string }) => n.node_id === 'bulk-gate').decision;
  const errors: { path: string; message: string }[] = [];
  const spec = parseGraphDecisionNodeSpec(raw, 'bulk-gate', errors)!;
  expect(errors).toEqual([]);
  const decision = await evaluateDecisionNode({ spec, input: decisionRuleInput({}, outputs, {}, 'canary-verify') });
  const choice = (decision as { choice?: string }).choice!;
  const fact = await call({ action: choice, source: 'canary' });
  return { verify: outputs['canary-verify'] as { outcome: string; result: Record<string, unknown> }, choice, fact };
}

test('policy: bulk_open is an ops value — default 1 of implement · the ledger moves it without a PR', async () => {
  const p = canaryPolicy();
  expect([p.gates, p.required]).toEqual([[0], 1]);
  const prev = process.env.ELANOUS_STATE_DIR, state = mkdtempSync(join(tmpdir(), 'canary-ops-'));
  process.env.ELANOUS_STATE_DIR = state; resetOpsValuesMemo();
  try {
    for (const k of ['p2', 'p3']) expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.gates.' + k, value: 'true', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(true);
    expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.required', value: '3', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(true);
    expect([canaryPolicy().gates, canaryPolicy().required]).toEqual([[0, 1, 2], 3]);
    expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.required', value: '4', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(false);
    // FLEET-CANARY-OBSERVE-ONLY (12-21 incident): gates off under required ≥ 1 would make the reader throw (fleet read node dead) —
    // the door refuses it at write time · required 0 = observe only, after which every gate may be turned off.
    for (const k of ['p2', 'p3']) expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.gates.' + k, value: 'false', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(false);
    expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.required', value: '0', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(true);
    for (const k of ['p1', 'p2', 'p3']) expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.gates.' + k, value: 'false', by: 'OP', why: 'sim' }, { stateRoot: state })).ok).toBe(true);
    expect([canaryPolicy().gates, canaryPolicy().required]).toEqual([[], 0]);
    expect((await setOpsValue({ key: 'fleet-canary.yaml#bulk_open.required', value: '1', by: 'OP', why: 'sim' }, { stateRoot: state })).error).toContain('would not parse');
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    resetOpsValuesMemo(); rmSync(state, { recursive: true, force: true });
  }
  // required above the gating count is refused (never a silent open).
  const bad = parse(policySource);
  bad.bulk_open.required = 2;
  expect(() => canaryPolicy(stringify(bad))).toThrow(/Invalid fleet canary policy/);
});

test('1/1 implement S10 opens bulk even when both repair probes fail (observe incidents still raised)', async () => {
  const w = world({ implement: true, repairs: [false, false] });
  try {
    const { verify, choice, fact } = await gate(w.root, w.ports);
    expect(verify.outcome).toBe('ok');
    expect(verify.result).toMatchObject({ passed: 1, required: 1, open: 1, observed: { passed: 0, total: 2 } });
    expect(choice).toBe('open');
    expect(fact.outcome).toBe('ok');
    expect(fact.result.fact).toBe('fleet-canary-open');
    expect(bulkHeld(w.root)).toBe(false);
    expect(w.cards).toEqual(['TC']); // one incident per cause
  } finally { w.done(); }
});

test('0/1 implement leaves the canary pending even when both repair probes pass', async () => {
  const w = world({ implement: false, repairs: [true, true] });
  try {
    const { verify, choice, fact } = await gate(w.root, w.ports);
    expect(verify.outcome).toBe('fail');
    expect(verify.result).toMatchObject({ passed: 0, required: 1, open: 0, observed: { passed: 2, total: 2 } });
    expect(choice).toBe('hold');
    expect(fact.result.fact).toBe('fleet-canary-pending');
    expect(bulkHeld(w.root)).toBe(false);
    expect(() => applyCanaryFact(w.root, sha, true, w.ports)).toThrow(/every gating probe/);
  } finally { w.done(); }
});

test('mutants are RED: the old all-three rule or the old passed == 3 rule hold a 1/1 install', async () => {
  // Mutant A: the old rule (all three probes gate · required 3) → 1/3 cannot open.
  const legacy = parse(policySource);
  legacy.bulk_open = { required: 3, gates: { p1: true, p2: true, p3: true } };
  const a = world({ implement: true, repairs: [false, false] });
  try {
    const v = verifyCanary(a.root, sha, { canaryPolicy: stringify(legacy) });
    expect([v.passed, v.required, v.open]).toEqual([1, 3, false]);
    expect(() => applyCanaryFact(a.root, sha, true, { ...a.ports, canaryPolicy: stringify(legacy) })).toThrow(/every gating probe/);
  } finally { a.done(); }
  // Mutant B: restore the old bulk-gate rule → the graph picks hold for the 1/1 install.
  const rail = parse(railSource);
  rail.nodes.find((n: { node_id: string }) => n.node_id === 'bulk-gate').decision.rules[0].when = 'passed == 3';
  const b = world({ implement: true, repairs: [false, false] });
  try {
    const { choice } = await gate(b.root, b.ports, stringify(rail));
    expect(choice).toBe('hold');
    expect(bulkHeld(b.root, true)).toBe(true);
  } finally { b.done(); }
});

test('OP decision door opens a 0/1 install as one audited row · a bypass install without a rail row too · non-writer refused', async () => {
  const w = world({ implement: false, repairs: [false, false] });
  try {
    expect((await gate(w.root, w.ports)).choice).toBe('hold');
    expect(() => openCanaryByDecision(w.root, sha, 'MK', 'sim')).toThrow(/not an ops-value writer/);
    expect(() => openCanaryByDecision(w.root, sha, 'OP', ' ')).toThrow(/--reason/);
    const r = openCanaryByDecision(w.root, sha, 'OP', 'CEO 12-21 01:1x sim');
    expect(r.held).toBe(false);
    const v = verifyCanary(w.root, sha);
    expect([v.passed, v.open, v.decided]).toEqual([0, true, true]);
    expect((await gate(w.root, w.ports)).choice).toBe('open');
    // A bypass install (no rail row, no installs row) becomes the latest event and opens.
    const bypass = 'e'.repeat(40);
    expect(openCanaryByDecision(w.root, bypass, 'OP', 'bypass install').held).toBe(false);
    const db = canaryLedger(w.root);
    try { expect(db.query('SELECT fact FROM installs WHERE installSha=?').values(bypass)).toEqual([['fleet-canary-open']]); }
    finally { db.close(); }
  } finally { w.done(); }
});

test('a refused observe incident never fails an open: fact open · row stays pending for the next delivery', async () => {
  const w = world({ implement: true, repairs: [false, true] });
  try {
    const policy = loadIncidentPolicy().policy!;
    const refusing: Ports = { incident: { stateRoot: w.root, policy: { ...policy, clockMin: {} as typeof policy.clockMin }, fanout: () => {} } };
    const { choice, fact } = await gate(w.root, refusing);
    expect(choice).toBe('open');
    expect(fact.outcome).toBe('ok');
    expect(fact.result.fact).toBe('fleet-canary-open');
    const db = canaryLedger(w.root);
    try { expect(db.query('SELECT count(*) FROM pending').values()).toEqual([[1]]); } finally { db.close(); }
    // The real retry door: a pending row makes queueCanary relaunch `eln rail canary <request>` = afterRail → delivered, still open.
    const io = { stateRoot: w.root, policy: loadRailPolicy().policy!, host: 'controller' };
    const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const row = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!row.ok) throw Error(row.reason);
    expect(closeRequest(io, { ...req, id: row.id }, { rc: 0, target: sha })).toBe(true);
    expect(queueCanary(w.root, row.id)).toBe(true);
    await afterRail(w.root, row.id, w.ports);
    expect(w.cards).toEqual(['TC']);
    expect(bulkHeld(w.root)).toBe(false);
    const after = canaryLedger(w.root);
    try { expect(after.query('SELECT count(*) FROM pending').values()).toEqual([[0]]); } finally { after.close(); }
  } finally { w.done(); }
});
