import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { combineOpsRegistry, readOpsRegistry } from '../../src/kit/ops-values/registry.js';
import { parseOpsRegistry, requireLaunchReach, requireOpsReach } from '../../src/kit/ops-values/index.js';
import { LAUNCH_VALUE_KEYS } from '../../src/agent-mission/launch-env.js';

const registry = () => readOpsRegistry('graphs/policies/ops-values.yaml');

test('newly registered values must declare reach', () => {
  // Legacy rows await audit; new rows cannot increase that debt. Read the merge base's
  // registry pieces as well as its monolithic file, not the current checkout's pieces.
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  const base = process.env.ELANOUS_GATE_BASE_SHA || git('merge-base', 'origin/main', 'HEAD').trim();
  const prefix = 'graphs/policies/ops-values/';
  const paths = git('ls-tree', '-r', '--name-only', base, '--', prefix).trim().split('\n').filter(path => path.endsWith('.yaml'));
  const old = combineOpsRegistry(git('show', `${base}:graphs/policies/ops-values.yaml`), 'ops-values.yaml', paths.map(path => ({ name: path.slice(prefix.length), text: git('show', `${base}:${path}`) })));
  const names = new Set(old.keys.map(row => row.pattern));
  const current = registry();
  requireOpsReach({ ...current, keys: current.keys.filter(row => !names.has(row.pattern)) });
});
test('headquarters green command values declare their reach', () => {
  const rows = registry().keys.filter(row => row.file === 'green-command.yaml');
  expect(rows.length).toBe(48); // not-policy: every key of green-command.yaml declares its reach
  for (const row of rows) expect(row.reach, row.pattern).toBe('headquarters');
});

test('headquarters land train values declare their reach in both registry pieces', () => {
  const rows = registry().keys.filter(row => row.file === 'land-train.yaml');
  expect(rows.length).toBe(40);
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
