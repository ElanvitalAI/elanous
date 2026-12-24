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
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: scene.ts\n');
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
  const dir = folder(); mkdirSync(join(dir, 'src/ux-sim/worlds/packs/fleet'), { recursive: true }); writeFileSync(join(dir, 'src/ux-sim/worlds/packs/fleet/SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: scene.ts\n');
  let calls = 0;
  const result = await openRows({ goal, checkout: dir, reply: '', signal: new AbortController().signal, run: async () => { calls++; return { code: null, out: 'timeout' }; } });
  expect(calls).toBe(2); expect(result).toHaveLength(2); expect(result.every(r => r.unmeasured)).toBe(true);
});
test('a scene setup failure is retried before it is reported unmeasured', async () => {
  const dir = folder(); mkdirSync(join(dir, 'src/ux-sim/worlds/packs/fleet'), { recursive: true });
  writeFileSync(join(dir, 'src/ux-sim/worlds/packs/fleet/SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: scene.ts\n');
  let calls = 0;
  const result = await openRows({ goal, checkout: dir, reply: '', signal: new AbortController().signal,
    run: async () => { calls++; return { code: 1, out: 'setup: simkit: unavailable' }; } });
  expect(calls).toBe(2); expect(result.every(r => r.unmeasured)).toBe(true);
});
test('one result per actual tree and scene, without changing the real index', async () => {
  const dir = folder(), pack = join(dir, 'src/ux-sim/worlds/packs/fleet');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'SCENE.yaml'), 'schema: 1\nworld: fleet\nscenarios:\n  - id: SCENE\n    module: scene.ts\n');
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
