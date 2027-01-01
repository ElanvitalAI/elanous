import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { combineOpsRegistry, readOpsRegistry } from '../../src/kit/ops-values/registry.js';
import { parseOpsRegistry, requireBodyReach, requireLaunchReach, requireOpsReach, requireReachCheck } from '../../src/kit/ops-values/index.js';
import { resetOpsValuesMemo, withOpsValues } from '../../src/kit/ops-values/live.js';
import { LAUNCH_VALUE_KEYS } from '../../src/agent-mission/launch-env.js';
import { runSimWorlds } from '../../src/ux-sim/sim-world/kernel.js';
import { WORK_LIMIT_KEYS } from '../../src/worker/work-limits.js';
import { checkOpsValueReach } from '../../src/kit/ops-values/reach-check.js';
import { assertLaunchPropagation } from './ops-value-reach-fixture.js';
import { resolveAlwaysRatchetTests } from './always-ratchets.js';
import { runSimWorldPackInProcess } from '../../src/ux-sim/sim-world/kernel.js';

test('each changed launch value reaches a host without a ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-reach-'));
  try { assertLaunchPropagation(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('U1 synthetic reach contract through the rule and empty-host launch', () => {
  const make = (keys: Record<string, unknown>) => parseOpsRegistry({ version: 1, writers: ['OP'], keys });
  const fixture = make({ 'u1.yaml#sent': { type: 'int', reach: 'launch' }, 'u1.yaml#local': { type: 'bool', reach: 'headquarters' } });
  const failsByName = (key: string, row: Record<string, unknown>, runtime: string[] = []) => {
    try { checkOpsValueReach(make({ [key]: row }), [], [], runtime); return false; } catch (e) { return String(e).includes(key); }
  };
  let complete = true;
  try { checkOpsValueReach(fixture, [], ['u1.yaml#sent'], ['u1.yaml#sent']); } catch { complete = false; }
  const root = mkdtempSync(join(tmpdir(), 'ops-reach-u1-'));
  try {
    const received = assertLaunchPropagation(root);
    const result = {
      complete: complete && fixture.keys.length === 2 && fixture.keys.every(row => row.reach !== undefined),
      missing: failsByName('u1.yaml#missing', { type: 'int' }),
      unlisted: failsByName('u1.yaml#unlisted', { type: 'int', reach: 'launch' }),
      runtime: failsByName('u1.yaml#runtime', { type: 'int', reach: 'headquarters' }, ['u1.yaml#runtime']),
      regular: resolveAlwaysRatchetTests(process.cwd()).includes('scripts/ratchets/ops-value-reach.test.ts'),
      propagated: received,
    };
    expect(result).toEqual({ complete: true, missing: true, unlisted: true, runtime: true, regular: true, propagated: { limits: { body_wall_min: 91, command_default_sec: 121, command_max_sec: 1201, command_silent_sec: 181, batch_long_percent: 31, batch_memory_floor_mb: 1024 }, scope: { repo: 'joosung80/elanous-agent', branch: 'OP/reach-proof', base: 'main' } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('synthetic reach checks name each refused value at the real rule entry', () => {
  const make = (keys: Record<string, unknown>) => parseOpsRegistry({ version: 1, writers: ['OP'], keys });
  const good = make({ 'a.yaml#sent': { type: 'int', reach: 'launch' }, 'b.yaml#local': { type: 'bool', reach: 'headquarters' } });
  expect(() => checkOpsValueReach(good, [], ['a.yaml#sent'], ['a.yaml#sent'])).not.toThrow();
  expect(() => checkOpsValueReach(make({ 'new.yaml#missing': { type: 'int' } }), [], [], [])).toThrow('new.yaml#missing');
  expect(() => checkOpsValueReach(make({ 'new.yaml#unsent': { type: 'int', reach: 'launch' } }), [], [], [])).toThrow('new.yaml#unsent');
  expect(() => checkOpsValueReach(make({ 'new.yaml#runtime': { type: 'int', reach: 'headquarters' } }), [], [], ['new.yaml#runtime'])).toThrow('new.yaml#runtime');
});

test('PR reach entry retains main rejection of unregistered remote reads', () => {
  const empty = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {} });
  expect(() => checkOpsValueReach(empty, [], [], ['unknown.yaml#limit'])).toThrow('unknown.yaml#limit');
});

test('repair proof runs the shared rule and real launch on both sim engines', async () => {
  const root = join(process.cwd(), 'src/ux-sim/worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'reach-repair-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-62266-PROOF', seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/goal-land-repair-62266-proof.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120000);

const registry = () => readOpsRegistry('graphs/policies/ops-values.yaml');

test('repair proof checks child state provenance through the real reach scenario', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-reach-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'ops-reach-proof', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62173-PROOF', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.ok, result.scenarios[0]?.diffFirstLine ?? 'repair proof failed').toBe(true);
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('newly registered values must declare reach', () => {
  // Legacy rows await audit; new rows cannot increase that debt. Read the merge base's
  // registry pieces as well as its monolithic file, not the current checkout's pieces.
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  const base = process.env.ELANOUS_GATE_BASE_SHA || git('merge-base', 'origin/main', 'HEAD').trim();
  const prefix = 'graphs/policies/ops-values/';
  const paths = git('ls-tree', '-r', '--name-only', base, '--', prefix).trim().split('\n').filter(path => path.endsWith('.yaml'));
  const old = combineOpsRegistry(git('show', `${base}:graphs/policies/ops-values.yaml`), 'ops-values.yaml', paths.map(path => ({ name: path.slice(prefix.length), text: git('show', `${base}:${path}`) })));
  const current = registry();
  const bodyReads = [...WORK_LIMIT_KEYS.map(key => `work-limits.yaml#${key}`), 'mission-push-scope.yaml#enabled'];
  requireOpsReach(current);
  requireReachCheck(current, old, LAUNCH_VALUE_KEYS, bodyReads);
  checkOpsValueReach(current, old.keys.map(row => row.pattern), LAUNCH_VALUE_KEYS, bodyReads);
});
test('actual remote reads are audited separately from the launch manifest', () => {
  const current = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
    'legacy.yaml#value': { type: 'int', reach: 'headquarters' },
    'sent.yaml#value': { type: 'int', reach: 'launch' },
  } });
  const baseline = ['legacy.yaml#value'];
  const sent = ['sent.yaml#value'];
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(() => checkOpsValueReach(current, baseline, sent, ['sent.yaml#value'])).not.toThrow();
    expect(() => checkOpsValueReach(current, baseline, sent, ['legacy.yaml#value'])).toThrow('legacy.yaml#value');
    expect(() => checkOpsValueReach(current, baseline, sent, ['sent.yaml#value', 'unsent.yaml#value'])).toThrow('unsent.yaml#value');
  }
});

test('reach check rejects undocumented, uncarried, and headquarters-only body values by name', () => {
  const old = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {} });
  const make = (key: string, reach?: string) => parseOpsRegistry({ version: 1, writers: ['OP'], keys: { [key]: { type: 'int', ...(reach ? { reach } : {}) } } });
  expect(() => requireReachCheck(make('new.yaml#value'), old, [], [])).toThrow('new.yaml#value');
  expect(() => requireReachCheck(make('unsent.yaml#value', 'launch'), old, [], [])).toThrow('unsent.yaml#value');
  expect(() => requireReachCheck(make('hq.yaml#value', 'headquarters'), old, [], ['hq.yaml#value'])).toThrow('hq.yaml#value');
  expect(() => requireReachCheck(make('body.yaml#value', 'launch'), old, ['body.yaml#value'], ['body.yaml#value'])).not.toThrow();
});

test('remote body reads of unregistered values are refused by name', () => {
  const empty = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {} });
  expect(() => requireReachCheck(empty, empty, [], ['unknown.yaml#limit'])).toThrow('unknown.yaml#limit');
});

test('headquarters green command values declare their reach', () => {
  const rows = registry().keys.filter(row => row.file === 'green-command.yaml');
  expect(rows.length).toBe(49); // not-policy: every key of green-command.yaml declares its reach
  for (const row of rows) expect(row.reach, row.pattern).toBe('headquarters');
});

test('headquarters land train values declare their reach in both registry pieces', () => {
  const rows = registry().keys.filter(row => row.file === 'land-train.yaml');
  expect(rows.length).toBeGreaterThanOrEqual(40); // not-policy: baseline 40 across both pieces; new registered land-train values are allowed
  for (const row of rows) expect(row.reach, row.pattern).toBe('headquarters');
});

test('headquarters director watch values declare their reach', () => {
  const rows = registry().keys.filter(row => row.file === 'director-catch.yaml');
  expect(rows.length).toBe(29);
  for (const row of rows) expect(row.reach, row.pattern).toBe('headquarters');
});

test('release cadence and PR triage values declare headquarters reach', () => {
  const reg = registry();
  const expected = [
    'release-cadence.yaml#primary.land_by_before_cut_minutes',
    'release-cadence.yaml#primary.cut_commit_max_age_minutes',
    'release-cadence.yaml#primary.cut_look_ahead_minutes',
    'release-cadence.yaml#primary.missing_schedule_p0_before_cut_minutes',
    'release-cadence.yaml#primary.no_run_grace_minutes',
    'pr-aging.yaml#triage.check_ceiling',
    'pr-aging.yaml#triage.repair_per_run',
    'pr-aging.yaml#triage.same_failure_max',
    'pr-aging.yaml#triage.same_failure_again_hours',
    'pr-aging.yaml#triage.lead_batch_size',
    'pr-aging.yaml#triage.on_main_closes_max',
    'pr-aging.yaml#triage.cleanup_stale_hours',
    'pr-aging.yaml#triage.room_max_age_min',
  ];
  for (const key of expected) expect(reg.keys.find(row => row.pattern === key)?.reach, key).toBe('headquarters');
});

test('grid part-list size declares headquarters reach', () => {
  expect(registry().keys.find(row => row.pattern === 'grid-green-measure.yaml#list_cells')?.reach).toBe('headquarters');
});

test('the headquarters doctor spot policy declares its reach', () => {
  expect(registry().keys.find(row => row.pattern === 'ask-doctor.yaml#spot')?.reach).toBe('headquarters');
});

test('launch-carried operating values declare their reach', () => {
  const reg = registry();
  for (const key of ['work-limits.yaml#body_wall_min', 'work-limits.yaml#command_default_sec', 'work-limits.yaml#command_max_sec', 'work-limits.yaml#command_silent_sec', 'work-limits.yaml#batch_long_percent', 'work-limits.yaml#batch_memory_floor_mb', 'mission-push-scope.yaml#enabled']) {
    expect(reg.keys.find(row => row.pattern === key)?.reach, key).toBe('launch');
  }
});

test('launch values must be in the launch environment list', () => {
  expect(() => requireLaunchReach(registry(), LAUNCH_VALUE_KEYS)).not.toThrow();
  const reg = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
    'fiction.yaml#limit': { type: 'int', reach: 'launch' },
  } });
  expect(() => requireLaunchReach(reg, LAUNCH_VALUE_KEYS)).toThrow('fiction.yaml#limit');
});

test('unclassified registry rows are refused and all missing names are reported', () => {
  const reg = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
    'first.yaml#limit': { type: 'int' },
    'second.yaml#enabled': { type: 'bool' },
    'known.yaml#limit': { type: 'int', reach: 'headquarters' },
  } });
  expect(() => requireOpsReach(reg)).toThrow('first.yaml#limit, second.yaml#enabled');
  expect(() => requireOpsReach({ ...reg, keys: reg.keys.filter(row => row.reach !== undefined) })).not.toThrow();
});

test('invalid reach is refused with the offending key', () => {
  expect(() => parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'fake.yaml#limit': { type: 'int', reach: 'unknown' } } })).toThrow('fake.yaml#limit');
  const parsed = parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'fake.yaml#limit': { type: 'int', reach: 'headquarters' } } });
  expect(parsed.keys[0]?.reach).toBe('headquarters');
});

test('server body reading a headquarters-only value is refused with the offending key', () => {
  const reg = parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'fake.yaml#hq_only': { type: 'int', min: 1, max: 10, reach: 'headquarters' } } });
  expect(() => requireBodyReach(reg, 'fake.yaml#hq_only')).toThrow('fake.yaml#hq_only');
  const dir = mkdtempSync(join(tmpdir(), 'ops-reach-body-'));
  try {
    const regFile = join(dir, 'ops-values.yaml');
    writeFileSync(regFile, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#hq_only: { type: int, min: 1, max: 10, reach: headquarters }\n');
    resetOpsValuesMemo();
    expect(() => withOpsValues('fake.yaml', { hq_only: 5 }, {
      registryPath: regFile,
      stateRoot: dir,
      env: { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' }, requiredKey: 'fake.yaml#hq_only',
    })).toThrow('fake.yaml#hq_only');
  } finally {
    resetOpsValuesMemo();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OPS-VALUE-REACH-CHECK synthetic scene passes at the real entry point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-reach-sim-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'ops-reach-ratchet',
      worldId: 'supervisors',
      only: 'OPS-VALUE-REACH-CHECK',
      seed: 1,
      engine: 'legacy',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok, result.scenarios[0]?.diffFirstLine ?? 'OPS-VALUE-REACH-CHECK failed').toBe(true);
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-U1 synthetic scene passes at the real entry point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-reach-u1-sim-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'ops-reach-u1-ratchet',
      worldId: 'supervisors',
      only: 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-U1',
      seed: 1,
      engine: 'legacy',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok, result.scenarios[0]?.diffFirstLine ?? 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-U1 failed').toBe(true);
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
test('legacy baseline does not hide an unknown remote read', () => {
  const current = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
    'legacy.yaml#value': { type: 'int' },
    'new.yaml#value': { type: 'int', reach: 'launch' },
  } });
  expect(() => checkOpsValueReach(current, ['legacy.yaml#value'], ['new.yaml#value'], ['new.yaml#value'])).toThrow('legacy.yaml#value');
  expect(() => checkOpsValueReach(current, ['legacy.yaml#value'], ['new.yaml#value'], ['new.yaml#value', 'unknown.yaml#value'])).toThrow('legacy.yaml#value');
});

test('reach wrapper enforces reach on all rows including legacy baseline', () => {
  const legacy = 'legacy.yaml#value';
  const added = 'new.yaml#value';
  const current = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
    [legacy]: { type: 'int' },
    [added]: { type: 'int', reach: 'launch' },
  } });
  expect(() => checkOpsValueReach(current, [legacy], [added], [added])).toThrow(legacy);
  expect(() => checkOpsValueReach(current, [], [added], [added])).toThrow(legacy);
});

test('LAND-REPAIR-62173 proof observes child state provenance through the real scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62173-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'land-repair-62173-proof',
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-62173-PROOF',
      seed: 1,
      engine: 'legacy',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok, result.scenarios[0]?.diffFirstLine ?? 'provenance proof failed').toBe(true);
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('ops-value-reach-check stamps ELANOUS_STATE_DIR_SOURCE whenever it sets ELANOUS_STATE_DIR', () => {
  const source = readFileSync(resolve('src/ux-sim/sim-world/supervisors/ops-value-reach-check.ts'), 'utf8');
  expect(source).toMatch(/ELANOUS_STATE_DIR:\s*(?!process\.env\.)[A-Za-z_$'"`]/);
  expect(source).toContain('ELANOUS_STATE_DIR_SOURCE');
});

test('ops-value-reach-check keeps child process environments on the ProcessEnv contract', () => {
  const source = readFileSync(resolve('src/ux-sim/sim-world/supervisors/ops-value-reach-check.ts'), 'utf8');
  expect(source).toContain('const receive = (sent: NodeJS.ProcessEnv): Received =>');
});

test('PROMISE-KEPT-OPS-VALUE-REACH-CHECK passes for seeds 1..3 on the real registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-kept-reach-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        stateRoot: root,
        runId: `promise-kept-reach-${seed}`,
        worldId: 'supervisors',
        only: 'PROMISE-KEPT-OPS-VALUE-REACH-CHECK',
        seed,
        engine: 'legacy',
        isolate: 'inline',
        expectBaseFile: null,
      });
      expect(result.ok, result.scenarios[0]?.diffFirstLine ?? `PROMISE-KEPT-OPS-VALUE-REACH-CHECK failed on seed ${seed}`).toBe(true);
    }
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('no value that the code of a body asks for by name is kept for headquarters', () => {
  // 12-31: all values were marked in one go, and no body of a captain could start any more: each asked for a value that was marked for headquarters.
  const rows = registry().keys, asked = ['capsule-pre-push', 'capsule-workspace-gc', 'capsule-snapshot-pool', 'subagent-relay', 'subagent-relay-live'].flatMap(name => {
    const text = readFileSync(resolve(`src/worker/${name}.ts`), 'utf8');
    const whole = [...text.matchAll(/opsNumber\(['`]([\w.-]+\.yaml#[\w.]+)['`]/gu)].map(m => m[1]!);
    const begun = [...text.matchAll(/opsNumber\((?:'([\w.-]+\.yaml#)' \+ key|`([\w.-]+\.yaml#)\$\{key\}`)/gu)].map(m => (m[1] ?? m[2])!);
    expect([...whole, ...begun], name).not.toBeEmpty();
    return rows.filter(row => whole.includes(row.pattern) || begun.some(file => row.pattern.startsWith(file)));
  });
  // The copy time of a failed body is asked at headquarters and travels with the start.
  expect(asked.filter(row => row.reach === 'headquarters').map(row => row.pattern)).toEqual(['capsule-workspace-gc.yaml#short_disk_autopsy_ms']);
});

test('LAND-REPAIR-64866 runs the ratchet and landing proof together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64866-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-64866', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64866-PROOF', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.ok, result.scenarios[0]?.diffFirstLine ?? 'repair proof failed').toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #64866 — the proof runs the real ratchet in child processes.
}, 120_000);
