import { sceneRef } from '../kit/goal-contract/settled.js';
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRows, rowContinuation, rowsProgress } from './open-rows.js';
import { contractFromGoal } from '../kit/goal-contract/index.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const goal = '## CONTRACT\n```yaml\n' + JSON.stringify({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'First', security4: 'none', proof: { kind: 'sim', ref: 'fleet/SCENE', status: 'new' } }], edges: [{ id: 'E1', case: 'Second', expect: 'pinned', proof: { kind: 'sim', ref: 'fleet/SCENE', status: 'new' } }] }) + '\n```';
function folder() { const dir = mkdtempSync(join(tmpdir(), 'open-rows-')); dirs.push(dir); return dir; }
test('a sim proof containing the requested command resolves the scene, not the command', async () => {
  const dir = folder(), pack = join(dir, 'src/ux-sim/worlds/packs/fleet');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  const commandGoal = goal.replaceAll('fleet/SCENE', 'eln sim run fleet/SCENE --cell SCENE');
  const calls: string[][] = [];
  const rows = await openRows({ goal: commandGoal, checkout: dir, reply: '', signal: new AbortController().signal,
    run: async (_cwd, argv) => { calls.push([...argv]); return { code: 0, out: 'PASS' }; } });
  expect(rows).toEqual([]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('fleet/SCENE');
  expect(calls[0]).not.toContain('eln sim run fleet/SCENE --cell SCENE');
});

test('a sim proof that asks for more than one plain scene run is not read as its first scene', () => {
  for (const more of [' && eln sim run fleet/OTHER', ',fleet/OTHER', ' --seeds 1', ' || true']) {
    const ref = `eln sim run fleet/SCENE${more}`;
    expect(sceneRef({ kind: 'sim', ref, status: 'new' })).toBe(ref);
  }
  expect(sceneRef({ kind: 'sim', ref: 'fleet/SCENE', status: 'new' })).toBe('fleet/SCENE');
});
test('missing scene names all affected rows', async () => {
  const dir = folder(); mkdirSync(join(dir, 'src/ux-sim/worlds/packs'), { recursive: true });
  const result = await openRows({ goal, checkout: dir, reply: '', signal: new AbortController().signal });
  expect(result.map(r => r.id)).toEqual(['C1', 'E1']);
  expect(result[0]!.reason).toContain('missing');
});
test('a checkout without the scene registry is unmeasured, not a missing scene', async () => {
  const rows = await openRows({ goal, checkout: folder(), reply: '', signal: new AbortController().signal });
  expect(rows).toHaveLength(2); expect(rows.every(row => row.unmeasured && row.reason.includes('registry unavailable'))).toBe(true);
});
test('one scene run serves multiple rows and a timeout is retried and not green', async () => {
  const dir = folder(); mkdirSync(join(dir, 'src/ux-sim/worlds/packs/fleet'), { recursive: true }); writeFileSync(join(dir, 'src/ux-sim/worlds/packs/fleet/SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  let calls = 0;
  const result = await openRows({ goal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => { calls++; return { code: null, out: 'timeout' }; } });
  expect(calls).toBe(2); expect(result).toHaveLength(2); expect(result.every(r => r.unmeasured)).toBe(true);
});
test('a scene setup failure is retried before it is reported unmeasured', async () => {
  const dir = folder(); mkdirSync(join(dir, 'src/ux-sim/worlds/packs/fleet'), { recursive: true });
  writeFileSync(join(dir, 'src/ux-sim/worlds/packs/fleet/SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  let calls = 0;
  const result = await openRows({ goal, checkout: dir, reply: '', signal: new AbortController().signal,
    run: async () => { calls++; return { code: 1, out: 'setup: simkit: unavailable' }; } });
  expect(calls).toBe(2); expect(result.every(r => r.unmeasured)).toBe(true);
});
test('one result per actual tree and scene, without changing the real index', async () => {
  const dir = folder(), pack = join(dir, 'src/ux-sim/worlds/packs/fleet');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  const git = (...args: string[]) => { const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); if (result.status !== 0) throw new Error(result.stderr); return result.stdout; };
  git('init', '-q'); git('add', '-A'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  let calls = 0;
  const input = { goal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => { calls++; return { code: 1, out: 'error: red' }; } };
  await openRows(input); await openRows(input); expect(calls).toBe(1);
  writeFileSync(join(dir, 'change'), 'x'); await openRows(input); expect(calls).toBe(2);
  expect(git('diff', '--cached', '--name-only')).toBe('');
});
test('device proof is not run or reopened by an admission naming it', async () => {
  const deviceGoal = '## CONTRACT\n```yaml\n' + JSON.stringify({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Real outcome', security4: 'none', proof: { kind: 'device', ref: 'device/manual', status: 'new' } }], edges: [] }) + '\n```';
  expect(contractFromGoal({ goal: deviceGoal })).toHaveProperty('value');
  let calls = 0;
  const result = await openRows({ goal: deviceGoal, checkout: folder(), reply: 'REST: C1', signal: new AbortController().signal, run: async () => { calls++; return { code: 1, out: 'red' }; } });
  expect(calls).toBe(0); expect(result).toEqual([]);
});
test('movement resets consecutive unchanged asks', () => {
  const progress = rowsProgress(), row = (reason: string) => [{ id: 'C1', words: 'First', reason }];
  expect(progress(row('error: a'))).toBe(0); expect(progress(row('error: a'))).toBe(1);
  expect(progress(row('error: b'))).toBe(0); expect(progress([])).toBe(0);
});
test('two unchanged asks consult the doctor once, then an unchanged row stops', async () => {
  let calls = 0;
  const decide = rowContinuation('goal', async () => { calls++; return 'try this'; }, 2);
  const rows = [{ id: 'E1', words: 'Second', reason: 'error: red' }];
  expect((await decide(rows)).kind).toBe('continue');
  expect((await decide(rows)).kind).toBe('continue');
  expect(await decide(rows)).toMatchObject({ kind: 'continue', next: expect.stringContaining('try this') });
  expect(await decide(rows)).toMatchObject({ kind: 'stop', reason: expect.stringContaining('E1') });
  expect(calls).toBe(1);
});
test('fifteen moving errors do not exhaust asks and unmeasured is not assigned to the body', async () => {
  const decide = rowContinuation('goal', async () => { throw new Error('must not ask'); }, 2);
  for (let i = 0; i < 15; i++) expect((await decide([{ id: 'C1', words: 'First', reason: `error: ${i}` }])).kind).toBe('continue');
  expect(await decide([{ id: 'C1', words: 'First', reason: 'timeout', unmeasured: true }])).toMatchObject({ kind: 'done', unmeasured: expect.stringContaining('C1') });
});

const synthetic = (ref: string) => '## CONTRACT\n```yaml\n' + JSON.stringify({ ...contract(), universe: [{ id: 'U1', universe: 'test', event: 'Third', proof: { kind: 'synthetic', ref, status: 'new' } }] }) + '\n```';
function contract() { const c = contractFromGoal({ goal }); if (!('value' in c)) throw new Error('no contract'); return c.value; }
test('a row that names the command of its scene is that scene, and is measured once with the others', async () => {
  const dir = folder(), pack = join(dir, 'src/ux-sim/worlds/packs/fleet'), asked: string[] = [];
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  const rows = (ref: string) => openRows({ goal: synthetic(ref), checkout: dir, reply: '', signal: new AbortController().signal, run: async (_cwd, argv) => { asked.push(argv.join(' ')); return { code: 0, out: '' }; } });
  expect(await rows('eln sim run fleet/SCENE --cell SCENE')).toEqual([]);
  expect(asked).toHaveLength(1); expect(asked[0]).toContain('sim run fleet/SCENE --seeds 1');
  expect(await rows('eln sim run fleet/NOT-THERE --cell X')).toEqual([{ id: 'U1', words: 'Third', reason: 'scene fleet/NOT-THERE is missing' }]);
});
test('a red synthetic bun proof keeps the failing assertion beyond the tail', async () => {
  const dir = folder();
  mkdirSync(join(dir, 'src/a'), { recursive: true });
  writeFileSync(join(dir, 'src/a/b.test.ts'), '');
  const out = ['error: expect(received).toBe(expected)', 'Expected: 42', 'Received: 17', '(fail) F9 export preflight', ...Array(12).fill('other output'), ' 40 pass', ' 1 fail', ' 198 expect() calls', 'Ran 41 tests', 'done'].join('\n');
  const rows = await openRows({ goal: synthetic('bun test src/a/b.test.ts'), checkout: dir, reply: '', signal: new AbortController().signal,
    run: async (_cwd, argv) => argv[1] === 'test' ? { code: 1, out } : { code: 0, out: '' } });
  const row = rows.find(r => r.id === 'U1');
  expect(row?.reason).toContain('red bun test src/a/b.test.ts');
  expect(row?.reason).toContain('F9 export preflight');
  expect(row?.reason).toContain('error: expect(received).toBe(expected)');
  expect(row?.reason).toContain('Expected: 42');
  expect(row?.reason).toContain('1 fail');
});

test('a red synthetic bun proof has a bounded fallback without a recognizable assertion', async () => {
  const dir = folder();
  mkdirSync(join(dir, 'src/a'), { recursive: true }); writeFileSync(join(dir, 'src/a/b.test.ts'), '');
  for (const output of ['', 'unknown', 'x'.repeat(5000)]) {
    const rows = await openRows({ goal: synthetic('bun test src/a/b.test.ts'), checkout: dir, reply: '', signal: new AbortController().signal,
      run: async (_cwd, argv) => argv[1] === 'test' ? { code: 1, out: output } : { code: 0, out: '' } });
    const row = rows.find(r => r.id === 'U1');
    expect(row?.reason.startsWith('red bun test src/a/b.test.ts:')).toBe(true);
    expect(row!.reason.length).toBeLessThan(1100);
    if (output === 'unknown') expect(row?.reason).toContain('unknown');
  }
});

test('a row that names a test runs that test, and any other command is never run here', async () => {
  const dir = folder(), pack = join(dir, 'src/ux-sim/worlds/packs/fleet'), asked: string[] = [];
  mkdirSync(pack, { recursive: true }); mkdirSync(join(dir, 'src/a')); writeFileSync(join(dir, 'src/a/b.test.ts'), '');
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/fleet/scene.ts\n');
  const rows = (ref: string, code = 0) => { asked.length = 0; return openRows({ goal: synthetic(ref), checkout: dir, reply: '', signal: new AbortController().signal, run: async (_cwd, argv) => { asked.push(argv.join(' ')); return { code: argv[1] === 'test' ? code : 0, out: 'said' }; } }); };
  expect(await rows('bun test src/a/b.test.ts')).toEqual([]);
  expect(asked).toContain('bun test src/a/b.test.ts');
  expect(await rows('bun test src/a/b.test.ts', 1)).toEqual([{ id: 'U1', words: 'Third', reason: 'red bun test src/a/b.test.ts: said' }]);
  expect(await rows('bun test src/a/gone.test.ts')).toEqual([{ id: 'U1', words: 'Third', reason: 'test src/a/gone.test.ts is missing' }]);
  for (const ref of ['eln probe inject x', 'bun test', 'bun test src/a/b.test.ts; rm x']) {
    const [row] = await rows(ref);
    expect(row).toMatchObject({ id: 'U1', unmeasured: true }); expect(asked.some(a => !a.includes('sim run'))).toBe(false);
  }
});

test('all-skipped repaired test stays open as unmeasured with early PostgreSQL skip reason while preserving pass and fail', async () => {
  const dir = folder();
  mkdirSync(join(dir, 'proprietary/members/pg'), { recursive: true });
  writeFileSync(join(dir, 'proprietary/members/pg/keys-devices.test.ts'), '');
  const pgGoal = '\nThe worker runs this test on main before you start: proprietary/members/pg/keys-devices.test.ts · CASE-REPAIR-BA96E70A-20104-1\n';
  const skippedOut = [
    'proprietary/members/pg/keys-devices.test.ts:',
    'not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)',
    '(skip) not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL) — registers a key',
    '(skip) lists keys',
    '(skip) revokes a key',
    '(skip) binds a device',
    '(skip) lists devices',
    '(skip) removes a device',
    '(skip) rejects expired key',
    '',
    ' 0 pass',
    ' 7 skip',
    ' 0 fail',
    'Ran 7 tests across 1 file. [529.00ms]',
  ].join('\n');
  const skippedRows = await openRows({ goal: pgGoal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => ({ code: 0, out: skippedOut }) });
  expect(skippedRows).toHaveLength(1);
  expect(skippedRows[0]).toMatchObject({ id: 'TEST', words: 'proprietary/members/pg/keys-devices.test.ts passes', unmeasured: true });
  expect(skippedRows[0]!.reason.startsWith('unmeasured proprietary/members/pg/keys-devices.test.ts:')).toBe(true);
  expect(skippedRows[0]!.reason).toContain('not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)');
  expect(skippedRows[0]!.reason.startsWith('red ')).toBe(false);
  expect(skippedRows[0]!.reason).not.toContain('(fail)');

  const passOut = [' 7 pass', ' 0 fail', 'Ran 7 tests across 1 file. [120.00ms]'].join('\n');
  expect(await openRows({ goal: pgGoal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => ({ code: 0, out: passOut }) })).toEqual([]);

  const failOut = ['(fail) registers a key [12.00ms]', ' 6 pass', ' 1 fail', 'Ran 7 tests across 1 file. [150.00ms]'].join('\n');
  const failedRows = await openRows({ goal: pgGoal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => ({ code: 1, out: failOut }) });
  expect(failedRows).toHaveLength(1);
  expect(failedRows[0]!.unmeasured).toBeUndefined();
  expect(failedRows[0]!.reason.startsWith('red proprietary/members/pg/keys-devices.test.ts:')).toBe(true);
});

test('reserved C0 settles when its device world shard exists in checkout, without reopening on admission', async () => {
  const dir = folder(), nexusPack = join(dir, 'src/ux-sim/worlds/packs/nexus');
  mkdirSync(nexusPack, { recursive: true });
  writeFileSync(join(nexusPack, 'OTHER.yaml'), 'schema: 1\nworld: nexus\nscenarios:\n  - id: OTHER\n    module: src/ux-sim/sim-world/nexus/other.ts\n');
  const c0Goal = '## CONTRACT\n```yaml\n' + JSON.stringify({
    contract: 'goal-contract@1',
    sim: { device: 'nexus', status: 'new' },
    core: [{ id: 'C1', claim: 'Feature proof', security4: 'none', proof: { kind: 'sim', ref: 'nexus/OTHER', status: 'new' } }],
    edges: [{ id: 'E1', case: 'Ordinary BUILD-SIM-DEVICE ref', expect: 'pinned', proof: { kind: 'sim', ref: 'nexus/BUILD-SIM-DEVICE', status: 'new' } }],
  }) + '\n```';
  const calls: string[][] = [];
  const rows = await openRows({
    goal: c0Goal, checkout: dir, reply: 'REST: C0', signal: new AbortController().signal,
    run: async (_cwd, argv) => { calls.push([...argv]); return { code: 0, out: 'PASS' }; },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('nexus/OTHER');
  expect(calls[0]).not.toContain('nexus/BUILD-SIM-DEVICE');
  expect(rows).toEqual([{ id: 'E1', words: 'Ordinary BUILD-SIM-DEVICE ref', reason: 'scene nexus/BUILD-SIM-DEVICE is missing' }]);

  const reopened = await openRows({
    goal: c0Goal, checkout: dir, reply: 'incomplete', signal: new AbortController().signal,
    run: async () => ({ code: 0, out: 'PASS' }),
  });
  expect(reopened.map(r => r.id)).toEqual(['E1', 'C1']);
});

test('reserved C0 stays open for an absent world and unmeasured when registry is unavailable or unreadable', async () => {
  const withOtherWorld = folder(), nexusPack = join(withOtherWorld, 'src/ux-sim/worlds/packs/nexus');
  mkdirSync(nexusPack, { recursive: true });
  writeFileSync(join(nexusPack, 'OTHER.yaml'), 'schema: 1\nworld: nexus\nscenarios:\n  - id: OTHER\n    module: src/ux-sim/sim-world/nexus/other.ts\n');
  const absentGoal = '## CONTRACT\n```yaml\n' + JSON.stringify({
    contract: 'goal-contract@1',
    sim: { device: 'fleet', status: 'new' },
    core: [{ id: 'C1', claim: 'Feature proof', security4: 'none', proof: { kind: 'sim', ref: 'nexus/OTHER', status: 'new' } }],
    edges: [],
  }) + '\n```';
  const absentRows = await openRows({
    goal: absentGoal, checkout: withOtherWorld, reply: '', signal: new AbortController().signal,
    run: async () => ({ code: 0, out: 'PASS' }),
  });
  expect(absentRows).toEqual([{ id: 'C0', words: 'build sim device fleet', reason: 'scene fleet/BUILD-SIM-DEVICE is missing' }]);

  const nexusGoal = absentGoal.replaceAll('fleet', 'nexus');
  const unavailableRows = await openRows({ goal: nexusGoal, checkout: folder(), reply: '', signal: new AbortController().signal });
  expect(unavailableRows).toHaveLength(2);
  expect(unavailableRows.every(r => r.unmeasured && r.reason.includes('registry unavailable'))).toBe(true);

  const unreadableCheckout = folder();
  mkdirSync(join(unreadableCheckout, 'src/ux-sim/worlds'), { recursive: true });
  writeFileSync(join(unreadableCheckout, 'src/ux-sim/worlds/packs'), 'not-a-directory');
  const unreadableRows = await openRows({ goal: nexusGoal, checkout: unreadableCheckout, reply: '', signal: new AbortController().signal });
  expect(unreadableRows).toHaveLength(2);
  expect(unreadableRows[0]).toMatchObject({ id: 'C0', unmeasured: true });
  expect(unreadableRows[1]).toMatchObject({ id: 'C1', unmeasured: true });
});
