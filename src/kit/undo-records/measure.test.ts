import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureOnHost, measureProposals, measuringCheckout, sceneRunner, type Proposal } from './measure.js';
import type { execOnHost } from '../host-exec/index.js';
import { readUndoStore } from './store.js';
import { runTestCli } from '../../../test/helpers/cli.js';
import type { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { recheckPiece } from '../grid/green-measure.js';

/** The child that starts a scene, answered here; what the real command prints is read in the test with runTestCli. */
const answers = (stdout: string) => (() => ({ stdout, stderr: '', status: 0, signal: null })) as unknown as typeof spawnElanousSync;
const receipt = (verdict: string, summaryPath: string, firstDiff: string | null = null) => JSON.stringify({ schema: 'simkit-receipt@1', verdict, runs: [{ seed: 1, runId: 'r1', status: verdict === 'green' ? 'pass' : 'fail', firstDiff, summaryPath }] });

test('non-storing measurements distinguish failed runs and red baselines from green trials', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-status-'));
  const repo = join(root, 'repo'); mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); writeFileSync(join(repo, 'src/a.ts'), 'export const n = 1;\n'); git('add', '.'); git('commit', '-qm', 'base');
    const patch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
    const rows: Proposal[] = [{ cell: 'A', row: 'C1', text: 'row', scene: 'demo/a', parts: [{ text: 'part', patch }] }];
    const measure = (baseline: 'green' | 'red', trial: 'green' | 'red' | 'error') => measureProposals({ repo, stateRoot: join(root, 'state'), rows, commit: git('rev-parse', 'HEAD'), noStore: true }, {
      hashes: () => ({ sceneFiles: { scene: 's' }, productFiles: { 'src/a.ts': 'p' } }),
      run: (_checkout, _scene, seeds) => ({ status: seeds.length === 5 ? baseline : trial, firstRedLine: 'killed or red', runId: 'run', numbers: {} }),
    })[0]!;
    expect(measure('green', 'error').record.without).toBe('not measured');
    expect(measure('red', 'red').record.without).toBe('not measured');
    expect(measure('green', 'green').record.without).toBe('green');
    expect(measure('green', 'red').record.without).toBe('red');
    const badHash = measureProposals({ repo, stateRoot: join(root, 'state'), rows, commit: git('rev-parse', 'HEAD'), noStore: true }, {
      hashes: () => { throw new Error('hash unavailable'); },
      run: () => ({ status: 'green', firstRedLine: '', runId: 'run', numbers: {} }),
    })[0]!;
    expect(badHash.record.without).toBe('not measured');
    expect(badHash.reason).toContain('hash unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shares baseline and identical undo runs, refuses bad patches and restores worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-measure-test-'));
  const repo = join(root, 'repo'), stateRoot = join(root, 'state'); mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    writeFileSync(join(repo, 'src/a.ts'), 'export const n = 1;\n');
    writeFileSync(join(repo, 'src/a.test.ts'), 'test\n');
    git('add', '.'); git('commit', '-qm', 'fixture (#101)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const commit = git('rev-parse', 'HEAD');
    const patch = (path: string, from: string, to: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
    const undo = patch('src/a.ts', 'export const n = 1;', 'export const n = 2;');
    const parts = [{ text: 'count', patch: undo }, { text: 'test', patch: patch('src/a.test.ts', 'test', 'bad') }, { text: 'throw', patch: patch('src/a.ts', 'export const n = 1;', 'throw Error();') }, { text: 'noapply', patch: patch('src/a.ts', 'absent', 'changed') }];
    const rows: Proposal[] = [{ cell: 'A', row: 'C1', text: 'row', scene: 'demo/example', parts }, { cell: 'A', row: 'C2', text: 'row 2', scene: 'demo/example', parts: [{ text: 'count', patch: undo }] }];
    const calls: string[] = [];
    const result = measureProposals({ repo, stateRoot, rows, commit, evidenceOf: () => '#101 landed' }, {
      hashes: () => ({ sceneFiles: { 'scene': 's' }, productFiles: { 'src/a.ts': 'p' } }),
      run: (checkout, _scene, seeds) => { const product = readFileSync(join(checkout, 'src/a.ts'), 'utf8'); calls.push(`${seeds.join(',')}:${product.trim()}`); return { status: product.includes('= 1') ? 'green' : 'red', firstRedLine: `expected one\n\n+ value: 2\n- value: 1\n${'x'.repeat(700)}`, runId: `run-${calls.length}`, numbers: { count: product.includes('= 1') ? 1 : 2 } }; },
    });
    expect(calls).toEqual(['1,2,3,4,5:export const n = 1;', '1:export const n = 2;']);
    expect(result.map(r => r.record.without)).toEqual(['red', 'green', 'green', 'green', 'red']);
    expect(result[0]!.record.number).toEqual({ withFix: 1, withoutFix: 2 });
    expect(result[0]!.record.firstRedLine).toStartWith('expected one ⏎ + value: 2 ⏎ - value: 1 ⏎ ');
    expect(result[0]!.record.firstRedLine).toHaveLength(600);
    expect(result[0]!.record.firstRedLine).toEndWith('…');
    expect(result[1]!.reason).toContain('test'); expect(result[2]!.reason).toContain('throw'); expect(result[3]!.reason).toBeTruthy();
    expect(readUndoStore(stateRoot).records).toHaveLength(5);
    expect(git('status', '--porcelain')).toBe('');
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene runner reads undo.number events from the actual receipt artifacts', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-receipt-test-'));
  try {
    mkdirSync(join(root, 'events'));
    writeFileSync(join(root, 'events', 'events.jsonl'), JSON.stringify({ kind: 'undo.number', data: { part: 'count', value: 7 } }) + '\n');
    writeFileSync(join(root, 'summary.json'), JSON.stringify({ scenarios: [{ dir: join(root, 'events') }] }));
    const result = sceneRunner(join(root, 'missing-dependencies'), 1000, answers(receipt('green', join(root, 'summary.json'))))(root, 'demo/a', [1]);
    expect(result.status).toBe('green'); expect(result.runId).toBe('r1'); expect(result.numbers).toEqual({ count: 7 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a scene file with several scenes is judged by every scene of every seed', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-pack-test-'));
  try {
    for (const scene of ['A', 'B']) {
      mkdirSync(join(root, scene));
      writeFileSync(join(root, scene, 'events.jsonl'), JSON.stringify({ kind: `seen.${scene}` }) + '\n');
      writeFileSync(join(root, `${scene}.json`), JSON.stringify({ scenarios: [{ dir: join(root, scene) }] }));
    }
    const run = (seed: number, scene: string, status = 'pass') => ({ seed, scene, runId: `${scene}${seed}`, status, firstDiff: status === 'fail' ? `${scene} went red` : null, summaryPath: join(root, `${scene}.json`) });
    const pack = (runs: unknown[], verdict = 'green') => JSON.stringify({ schema: 'simkit-receipt@1', verdict, scenes: ['A', 'B'], runs });
    const measure = (stdout: string) => sceneRunner(join(root, 'missing-dependencies'), 1000, answers(stdout))(root, 'demo/pack', [1, 2]);
    const all = [run(1, 'A'), run(1, 'B'), run(2, 'A'), run(2, 'B')];
    const green = measure(pack(all));
    expect(green.status).toBe('green');
    expect(green.events).toEqual(expect.arrayContaining(['seen.A', 'seen.B']));
    expect(measure(pack(all.slice(0, 3)))).toMatchObject({ status: 'error', firstRedLine: expect.stringContaining('incomplete scene runs') });
    expect(measure(pack([run(1, 'A'), run(1, 'B'), run(2, 'A'), run(2, 'A')]))).toMatchObject({ status: 'error', firstRedLine: expect.stringContaining('incomplete scene runs') });
    expect(measure(pack([run(1, 'A'), run(1, 'B', 'fail'), run(2, 'A'), run(2, 'B')], 'red'))).toMatchObject({ status: 'red', firstRedLine: 'B went red' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const SHIPPED_SCENE = 'supervisors/JUDGE-NO-ROWS-NO-SIGN';
test('the runner reads what the shipped sim run command prints', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-real-test-'));
  try {
    const shipped = await runTestCli(['sim', 'run', SHIPPED_SCENE, '--seeds', '1', '--json'], { mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: join(root, 'state'), timeoutMs: 100_000 });
    expect(shipped.exitCode).toBe(0);
    expect(sceneRunner(join(root, 'missing-dependencies'), 1000, answers(shipped.stdout))(root, SHIPPED_SCENE, [1])).toMatchObject({ status: 'green', runId: expect.stringMatching(/./u) });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('a patch that does not load is no red', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-load-test-'));
  try {
    writeFileSync(join(root, 'summary.json'), JSON.stringify({ scenarios: [] }));
    const run = (firstDiff: string) => sceneRunner(join(root, 'missing-dependencies'), 1000, answers(receipt('red', join(root, 'summary.json'), firstDiff)))(root, 'demo/a', [1]);
    expect(run('module load failed: Unexpected }')).toMatchObject({ status: 'error', firstRedLine: expect.stringContaining('does not load') });
    expect(run('expected 1, saw 2')).toMatchObject({ status: 'red', firstRedLine: 'expected 1, saw 2' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('product lines of desktop and graph files can be taken out, scene worlds cannot', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-paths-test-'));
  const repo = join(root, 'repo');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  try {
    const files = ['apps/desktop/src/a.ts', 'graphs/policies/a.yaml', 'src/ux-sim/worlds/packs/demo/a.yaml'];
    for (const f of files) { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), 'a: 1\n'); }
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid'); git('add', '.'); git('commit', '-qm', 'fixture');
    const parts = files.map(f => ({ text: f, patch: `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-a: 1\n+a: 2\n` }));
    const out = measureProposals({ repo, stateRoot: join(root, 'state'), rows: [{ cell: 'A', row: 'C1', text: 'row', scene: 'demo/a', parts }], commit: git('rev-parse', 'HEAD'), noStore: true },
      { hashes: () => ({ sceneFiles: {}, productFiles: {} }), run: (_c, _s, seeds) => ({ status: seeds.length === 5 ? 'green' : 'red', firstRedLine: 'broken', runId: 'r', numbers: {} }) });
    expect(out.map(r => r.record.without)).toEqual(['red', 'red', 'not measured']);
    expect(out[2]!.reason).toContain('patch touches scene');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('remote records are checked against local main and git hashes before writing', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-remote-test-'));
  const repo = join(root, 'repo'), stateRoot = join(root, 'state');
  const put = (path: string, content: string) => { const p = join(repo, path); mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); writeFileSync(p, content); };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  try {
    mkdirSync(repo); git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    put('src/a.ts', 'export const n = 1;\n'); put('src/ux-sim/scenes/a.ts', 'export const scene = 1;\n');
    put('src/ux-sim/worlds/packs/demo/a.yaml', 'scenarios:\n  - id: a\n    module: src/ux-sim/scenes/a.ts\n');
    git('add', '.'); git('commit', '-qm', 'fixture (#101)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const patch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
    const rows: Proposal[] = [{ cell: 'C', row: 'R', text: 'row', scene: 'demo/a', parts: [{ text: 'part', patch }] }];
    const remote = measureProposals({ repo, stateRoot, rows, noStore: true }, { run: (_c, _s, seeds) => ({ status: seeds.length === 5 ? 'green' : 'red', firstRedLine: seeds.length === 5 ? '' : 'broken', runId: 'run', numbers: {} }) });
    const transport = (body: unknown) => ((request: { purpose?: string }) => { expect(request.purpose).toBe('test-run'); return { status: 'ok', stdoutTruncated: false, stdout: JSON.stringify(body), stderr: '' }; }) as unknown as typeof execOnHost;
    const bad = [{ ...remote[0]!, record: { ...remote[0]!.record, productFiles: { 'src/a.ts': 'forged' } } }];
    expect(() => measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '#101 landed' }, transport(bad))).toThrow('hash mismatch');
    expect(readUndoStore(stateRoot).records).toHaveLength(0);
    const commit = git('rev-parse', 'HEAD');
    expect(measuringCheckout(repo, root, [], commit)).toBe(repo);
    expect(() => measuringCheckout(repo, root, [], '0'.repeat(40))).toThrow();
    expect(measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '', commit, noStore: true }, transport(remote))[0]!.record.without).toBe('red');
    expect(readUndoStore(stateRoot).records).toHaveLength(0);
    const sample = { repo, stateRoot, commit, captainHost: 'captain', checkHost: 'check', proposals: rows, results: remote, whole: ['C'] };
    expect(recheckPiece(sample, transport(remote), 1).ok).toBe(true);
    expect(recheckPiece({ ...sample, results: [{ ...remote[0]!, record: { ...remote[0]!.record, commit: 'a'.repeat(40) } }] }, transport(remote), 1).ok).toBe(true); expect(recheckPiece({ ...sample, results: [{ ...remote[0]!, record: { ...remote[0]!.record, sceneFiles: { forged: 'x' } } }] }, transport(remote), 1).ok).toBe(false);
    expect(recheckPiece({ ...sample, checkHost: 'captain' }, transport(remote), 1).ok).toBe(false);
    expect(recheckPiece(sample, transport([{ ...remote[0]!, record: { ...remote[0]!.record, without: 'green' } }]), 1).ok).toBe(false);
    expect(readUndoStore(stateRoot).records).toHaveLength(0);
    expect(() => measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '', commit }, transport(remote))).toThrow('no store');
    expect(measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '#101 landed' }, transport(remote))[0]!.record.without).toBe('red');
    expect(readUndoStore(stateRoot).records).toHaveLength(1);
    const failed = [{ ...remote[0]!, reason: 'run failed: killed', record: { ...remote[0]!.record, without: 'not measured', firstRedLine: '' } }];
    expect(measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '#101 landed' }, transport(failed))[0]!.record.without).toBe('not measured');
    expect(readUndoStore(stateRoot).records).toHaveLength(1);
    const recordBytes = readFileSync(join(stateRoot, 'undo-records/records.jsonl'));
    const rowBytes = readFileSync(join(stateRoot, 'undo-records/rows.jsonl'));
    const failedRun = () => ({ status: 'error' as const, firstRedLine: "Cannot find package 'fixture-missing'", runId: '', numbers: {} });
    const missing = measureProposals({ repo, stateRoot, rows, noStore: true }, { run: failedRun });
    expect(missing[0]!.record.without).toBe('not measured');
    expect(missing[0]!.reason).toContain('fixture-missing');
    const returned = measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '#101 landed' }, transport(missing));
    expect(returned[0]!.record.without).toBe('not measured');
    expect(returned[0]!.reason).toContain('fixture-missing');
    expect(readUndoStore(stateRoot).records).toHaveLength(1);
    const local = measureProposals({ repo, stateRoot, rows, evidenceOf: () => '#101 landed' }, { run: failedRun });
    expect(local[0]!.record.without).toBe('not measured');
    expect(readUndoStore(stateRoot).records).toHaveLength(1);
    expect(readFileSync(join(stateRoot, 'undo-records/records.jsonl'))).toEqual(recordBytes);
    expect(readFileSync(join(stateRoot, 'undo-records/rows.jsonl'))).toEqual(rowBytes);
    // The same when the files could not be hashed either: the two reasons stand in one line.
    const twice = measureProposals({ repo, stateRoot, rows, evidenceOf: () => '#101 landed' }, { run: failedRun, hashes: () => { throw new Error('no object'); } });
    expect(twice[0]!.reason).toContain('hash failed'); expect(twice[0]!.record.without).toBe('not measured');
    expect(readFileSync(join(stateRoot, 'undo-records/records.jsonl'))).toEqual(recordBytes);
    put('src/a.ts', 'export const n = 9;\n'); git('add', '.'); git('commit', '-qm', 'not on main');
    const offMain = [{ ...remote[0]!, record: { ...remote[0]!.record, commit: git('rev-parse', 'HEAD') } }];
    expect(() => measureOnHost({ repo, stateRoot, rows, host: 'worker', evidenceOf: () => '#101 landed' }, transport(offMain))).toThrow();
    expect(readUndoStore(stateRoot).records).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
