// LOOP-AGENT-V3-YAML — agent.yaml lint: the repo's land body card (train-manager/land-graph · absorbed land-steward) passes · each refusal names its cause (literals).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { supervisorTick } from './supervisor.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lintAgentDir, lintAgentYaml, refusalReport, supervisorSeat, standingThroughputDropTarget } from './agent-yaml.js';
import { graphOf } from './supervisor.js';

const REPO = resolve(import.meta.dir, '../../..');
const PKG = join(REPO, 'graphs', 'loop-agents', 'train-manager', 'land-graph'); // TRAIN-MANAGER-ABSORBS-LAND-STEWARD
const TRIGGERS = join(REPO, 'graphs', 'triggers');

test('land body card (absorbed land-steward) lints clean against this install and the registered land-graph trigger', () => {
  const r = lintAgentDir(PKG, { triggersDir: TRIGGERS });
  expect([r.present, r.ok, r.errors, r.warnings]).toEqual([true, true, [], []]);
  const c = r.compiled!;
  expect(c.kpis.map(k => [k.name, k.dir, k.target])).toEqual([['lands_per_hour', 'at_least', 10], ['landable_ratio', 'at_least', 0.5], ['needs_finisher_wait_p50', 'at_most', 30], ['refusals_without_next', 'at_most', 0]]);
  expect([c.supervisor, c.voice.breachLineEveryMin, c.wake.cooldownMin, c.wake.maxWaitMin, c.subs.map(s => s.id)]).toEqual([{ duty: 'landing' }, 30, 2, 10, ['lane-order', 'finisher', 'cell-link', 'pr-aging']]);
  expect([c.id, c.address, c.voice.channel]).toEqual(['land-steward', 'TRAIN-MANAGER', 'loop:train-manager']);
});

/** A temp agent dir with its soul card (identity.soul is required — LOOP-AGENT-V3-SMART-2). */
const soulDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'la3-')); writeFileSync(join(d, 'soul.md'), '# a1 soul\n'); return d; };
const minimal = (over = ''): string => `apiVersion: elanous/loop-agent@3
manifest: { name: a1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [res.slots] }, provides: { agent: a1, kpis: [k1] } }
identity: { id: a1, soul: soul.md }
soul: { purpose: keep k1 up, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }
supervisor: { duty: landing }
policies: { k1_min: 3, slots: { fact: res.slots, default: 2 } }
kpis: [{ name: k1, at_least: $policies.k1_min }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] } } } }
body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }
${over}`;

test('YAML canary nodes preserve metadata and declared ladder order without a TS order', () => {
  const dir = soulDir();
  const yaml = minimal().replace(
    'nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }]',
    'nodes: [{ node_id: s, kind: gate }, { node_id: canary_1, kind: gate, canary_kind: smoke, attribution: first-cohort, target_selection: { cohort: stable, percent: 5 } }, { node_id: canary_2, kind: gate, canary_kind: broad, attribution: second-cohort, target_selection: { cohort: beta, percent: 25 } }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: canary_1 } }, { from: canary_1, map: { ok: canary_2 } }, { from: canary_2, map: { ok: done } }]'
  );
  const result = lintAgentYaml(yaml, dir);
  expect(result.errors).toEqual([]);
  expect(result.compiled?.body.nodes).toEqual([
    { node_id: 's', kind: 'gate', optional: false },
    { node_id: 'canary_1', kind: 'gate', optional: false, canaryKind: 'smoke', attribution: 'first-cohort', targetSelection: { cohort: 'stable', percent: 5 } },
    { node_id: 'canary_2', kind: 'gate', optional: false, canaryKind: 'broad', attribution: 'second-cohort', targetSelection: { cohort: 'beta', percent: 25 } },
    { node_id: 'done', kind: 'gate', optional: false },
  ]);
});

test('policy values: literal · fact (read now) · fact default when absent (warned)', () => {
  const dir = soulDir();
  const a = lintAgentYaml(minimal(), dir, { facts: n => (n === 'res.slots' ? 5 : undefined) });
  expect([a.ok, a.compiled?.policies]).toEqual([true, { k1_min: 3, slots: 5 }]);
  const b = lintAgentYaml(minimal(), dir);
  expect([b.ok, b.compiled?.policies.slots, b.warnings.some(w => w.includes('fact res.slots not available here — default 2'))]).toEqual([true, 2, true]);
});

test('throughput drop policy resolves one snapshot and refuses missing or malformed values', () => {
  const dir = soulDir();
  const path = join(dir, 'targets.yaml');
  writeFileSync(path, 'targets: { lands_per_hour: 50 }\ndrop: { below_ratio: 0.5 }\n');
  expect(standingThroughputDropTarget('lands_per_hour', path)).toBe(25);
  expect(standingThroughputDropTarget('missing', path)).toBeNull();
  writeFileSync(path, 'targets: { lands_per_hour: 50 }\ndrop: { below_ratio: 0 }\n');
  expect(standingThroughputDropTarget('lands_per_hour', path)).toBeNull();
  expect(standingThroughputDropTarget('lands_per_hour', join(dir, 'absent'))).toBeNull();
  const yaml = minimal().replace('k1_min: 3', 'k1_min: "$targets.lands_per_hour * $targets.drop.below_ratio"');
  expect(lintAgentYaml(yaml, dir).compiled?.policies.k1_min).toBe(25);
});

test('an agent authority profile is compiled independently of its execution safeguards', () => {
  const dir = soulDir();
  expect(lintAgentYaml(minimal('authority: coordinator'), dir)).toMatchObject({
    ok: true, compiled: { authorityProfile: 'coordinator', authority: null },
  });
  // SUPER-ELAN-GRADE-GATE (B1 · OP 12-17): the super label needs the declared and passed grade — a bare `authority: super` is refused
  expect(lintAgentYaml(minimal('authority: super'), dir).errors.some(e => e.startsWith('authority super needs grade: super'))).toBe(true);
  expect(lintAgentYaml(minimal('authority: owner'), dir).errors).toContain('authority must be coordinator, super, supervisor or hand');
});

test('scale resolves policy references and reports missing policies through the YAML entry point', () => {
  const dir = soulDir();
  const yaml = minimal(`scale:
  queue_age_target_min: $policies.slots
  max_parallel: $policies.k1_min
  per_host: 2
  shard_by: cell+head
  retry_max: 3
  elan: { template: review-capsule, kinds: [security-review] }`);
  const env = { facts: (name: string) => name === 'res.slots' ? 6 : undefined };
  const valid = lintAgentYaml(yaml, dir, env);
  expect(valid.errors).toEqual([]);
  expect(valid.compiled?.scale).toMatchObject({
    queueAgeTargetMin: 6, maxParallel: 3, perHost: 2, shardBy: 'cell+head',
    leaseTtlMin: 6, retryMax: 3, elan: { template: 'review-capsule', kinds: ['security-review'] },
  });

  const invalid = lintAgentYaml(yaml.replace('$policies.slots', '$policies.missing'), dir, env);
  expect(invalid.compiled).toBeNull();
  expect(invalid.errors).toContain('scale.queue_age_target_min: missing policy ref $policies.missing');
});

test('brain is an optional grade or route id, not an ignored key', () => {
  const dir = soulDir();
  expect(lintAgentYaml(minimal(), dir).compiled?.brain).toBeNull();
  const valid = lintAgentYaml(minimal('brain: claude-acp'), dir);
  expect([valid.ok, valid.compiled?.brain, valid.warnings.some(w => w.includes('brain'))]).toEqual([true, 'claude-acp', false]);
  for (const value of ['"Brain-high"', '"a_b"', '42', '""', '" a"']) {
    expect(lintAgentYaml(minimal(`brain: ${value}`), dir).errors.join(' ')).toContain('brain must be a grade or route id');
  }
});

test('refusals name their cause', () => {
  const dir = soulDir();
  const errs = (y: string) => lintAgentYaml(y, dir).errors.join(' | ');
  expect(errs(minimal().replace('executor: loop-agent@3', 'executor: loop-agent@4'))).toContain('this install runs loop-agent@3.2');
  expect(errs(minimal().replace('$policies.k1_min', '$policies.nope'))).toContain('missing policy ref $policies.nope');
  expect(errs(minimal().replace('{ node_id: s, kind: gate }', '{ node_id: s, kind: warp }'))).toContain('unknown node kind warp');
  expect(errs(minimal().replace('supervisor: { duty: landing }', 'supervisor: { duty: lunch }'))).toContain('supervisor.duty lunch is not an org duty');
  expect(errs(minimal('memory: { knowhow: ../../etc/k.md }'))).toContain('must stay inside the agent dir');
  expect(errs(minimal('goal: ping ops@example.com'))).toContain('not portable (email / account)');
  // LOOP-AGENT-V3-SMART-2: the soul is required (block ⊕ soul card) — a missing or half block is refused by name
  expect(errs(minimal().replace(/^soul: .*\n/mu, ''))).toContain('soul: block is required');
  expect(errs(minimal().replace('voice: short, ', ''))).toContain('soul.voice is required');
  expect(errs(minimal().replace('identity: { id: a1, soul: soul.md }', 'identity: { id: a1 }'))).toContain('identity.soul (soul.md in the agent dir) is required');
  writeFileSync(join(dir, 'agent.yaml'), 'apiVersion: [');
  expect(lintAgentDir(dir).errors[0]).toStartWith('bad yaml');
});

test('GUARDIAN-KPI-FROM: from as { file · path · where } compiles · a path string stays the tick-file form · bad file / where refused by name', () => {
  const dir = soulDir();
  const k = (from: string) => lintAgentYaml(minimal().replace('{ name: k1, at_least: $policies.k1_min }', `{ name: k1, at_least: $policies.k1_min, from: ${from} }`), dir);
  const a = k('{ file: last-pulse.json, path: kpi, where: { ok: false } }');
  expect([a.ok, a.errors, a.compiled?.kpis[0]]).toEqual([true, [], { name: 'k1', dir: 'at_least', target: 3, unit: '', ref: 'k1_min', from: 'kpi', fromFile: 'last-pulse.json', fromWhere: { ok: false } }]);
  expect(k('kpi.k1').compiled?.kpis[0]).toEqual({ name: 'k1', dir: 'at_least', target: 3, unit: '', ref: 'k1_min', from: 'kpi.k1' });
  expect(k('{ file: ../x.json, path: kpi }').errors[0]).toEqual('kpis[0].from.file must be a JSON file name in the agent home (e.g. last-pulse.json)');
  expect(k('{ file: last-pulse.json, path: kpi, where: { ok: [1] } }').errors[0]).toEqual('kpis[0].from.where must map field names to scalars (e.g. { ok: false })');
  expect(k('{ file: last-pulse.json }').errors[0]).toEqual('kpis[0].from must be a dotted field path into the tick file (e.g. kpi.landsLastHour)');
  expect(k('{ path: kpi, pick: max }').errors[0]).toEqual('kpis[0].from takes only file · path · where');
});

test('supervisor refuses subgraph calls even when an injected kind checker accepts them', () => {
  const yaml = minimal().replace('{ node_id: s, kind: gate }', '{ node_id: s, kind: subgraph, call: example@1.0.0 }');
  const result = lintAgentYaml(yaml, soulDir(), { nodeKindOk: () => true });
  expect(result.ok).toBe(false);
  expect(result.errors.join(' | ')).toContain('subgraph calls are not supported by the supervisor tick executor');
  expect(result.compiled).toBeNull();
});

test('unsupported supervisor subgraph cannot execute the v2 fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supervisor-refusal-'));
  const dir = join(root, 'a1');
  mkdirSync(dir);
  writeFileSync(join(dir, 'soul.md'), '# a1 soul\n');
  writeFileSync(join(dir, 'agent.yaml'), minimal().replace('{ node_id: s, kind: gate }', '{ node_id: s, kind: subgraph, call: example@1.0.0 }'));
  let posts = 0;
  let observed = 0;
  const card = { id: 'a1', supervisor: 'TC' } as Parameters<typeof supervisorTick>[0];
  const body = { observe: () => { observed++; return []; } } as unknown as Parameters<typeof supervisorTick>[1];
  const ports = { post: () => { posts++; } } as unknown as Parameters<typeof supervisorTick>[2];
  await expect(supervisorTick(card, body, ports, new Date(), root)).rejects.toThrow('subgraph execution is not supported');
  expect(posts).toBe(1);
  expect(observed).toBe(0);
});

test('supervisor graph conversion cannot silently turn a bypassed subgraph into a gate', () => {
  const compiled = lintAgentYaml(minimal(), soulDir()).compiled!;
  const bypassed = { ...compiled, body: { ...compiled.body, nodes: compiled.body.nodes.map(n =>
    n.node_id === 's' ? { ...n, kind: 'subgraph' } : n) } };
  expect(() => graphOf(bypassed)).toThrow('subgraph calls are not supported by the supervisor tick executor');
});

test('refusal report: L0 by duty through the org map · key stable per error set', () => {
  const org = join(mkdtempSync(join(tmpdir(), 'la3-org-')), 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  expect(supervisorSeat({ duty: 'landing' }, 'OP', { path: org })).toBe('TC');
  const a = refusalReport('a1', ['x', 'y'], 'TC'); const b = refusalReport('a1', ['x', 'y'], 'TC'); const c = refusalReport('a1', ['x'], 'TC');
  expect([a.key === b.key, a.key === c.key, a.body.startsWith('[a1 → L0 TC] agent.yaml 거부')]).toEqual([true, false, true]);
});
