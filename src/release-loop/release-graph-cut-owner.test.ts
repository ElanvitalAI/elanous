// RELEASE-CUT-TRIGGER-OWNER — the cut-time owner's doors: the version knob (forward only · one ledger row), the run it opens
// (createdBy release-rocket · quick-surgery), and the graph's cut adopting a hand cut instead of a second worktree add (the
// 11-30 0.3.40 exit 128). Fake commands (rc files) · literal expectations (rule 11) · no network · no real git.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConditionProbes } from '../loops/trigger-conditions.js';
import { createRun, defaultHandCut, loadRun, readLedger, releaseCutVersionBumpCommand, tickRelease, type ExecDeps } from './release-graph-exec.js';
import { knobLedgerPath, readGraphKnob, setGraphVersion, startCutRun } from './release-graph-knob.js';
import { nextScheduledVersion } from './working-version.js';

const CLOCK = { rehearsalAt: '2026-11-30T13:00:00.000Z', cutAt: '2026-11-30T19:00:00.000Z', publishAt: '2026-11-30T21:00:00.000Z' };
const V = '0.4.1';
const SHA = 'abcdef0123456789abcdef0123456789abcdef01';

let root: string; let cfg: string; let home: string; let wt: string;
let mail: string[]; let started: string[]; let now: Date;

function probes(): ConditionProbes {
  return { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [],
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null };
}
function deps(head: string | null): ExecDeps {
  let pid = 100;
  return {
    now: () => now, stateRoot: root, mode: () => 'live', probes: probes(), detect: async () => null, alive: () => false,
    start: (step, _cmd, logPath, rcPath) => { started.push(step.id); writeFileSync(logPath, 'fake\n'); writeFileSync(rcPath, '0\n'); return ++pid; },
    post: (_to, _kind, body) => { mail.push(body); return `msg#${mail.length}`; },
    planOptions: { seatState: root, repo: root, instanceRoot: root, cli: 'elanous' },
    readNextNotes: () => '## What you get\nA benefit\n',
    handCut: defaultHandCut({ worktree: () => wt, verify: () => null, head: () => head }),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cut-owner-'));
  cfg = join(root, 'config.json'); home = join(root, 'release', V); wt = join(root, 'wt', `release-${V}`);
  mail = []; started = []; now = new Date('2026-11-30T19:01:00.000Z');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('knob: forward move writes one ledger row and keeps every other key · same value = no write · backward refused', () => {
  writeFileSync(cfg, `${JSON.stringify({ llm: { provider: 'codex' }, release: { graph: { mode: 'live', version: '0.3.40', cwd: '/r' } } })}\n`);
  const r = setGraphVersion({ stateRoot: root, version: '0.4.1', by: 'release-rocket', cause: 'cut time', now, path: cfg });
  expect(r).toEqual({ from: '0.3.40', to: '0.4.1', changed: true });
  expect(JSON.parse(readFileSync(cfg, 'utf8'))).toEqual({ llm: { provider: 'codex' }, release: { graph: { mode: 'live', version: '0.4.1', cwd: '/r' } } });
  expect(readGraphKnob(cfg)).toEqual({ mode: 'live', version: '0.4.1' });
  expect(setGraphVersion({ stateRoot: root, version: '0.4.1', by: 'release-rocket', cause: 'again', now, path: cfg }).changed).toBe(false);
  expect(() => setGraphVersion({ stateRoot: root, version: '0.3.40', by: 'release-rocket', cause: 'back', now, path: cfg })).toThrow('the knob only moves forward');
  const rows = readFileSync(knobLedgerPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  expect(rows).toEqual([{ at: '2026-11-30T19:01:00.000Z', key: 'release.graph.version', from: '0.3.40', to: '0.4.1', by: 'release-rocket', cause: 'cut time' }]);
});

test('startCutRun: knob 0.3.39 → 0.4.1 and one quick-surgery run created by release-rocket · a second call keeps the run', () => {
  writeFileSync(cfg, `${JSON.stringify({ release: { graph: { mode: 'live', version: '0.3.39' } } })}\n`);
  const a = startCutRun({ stateRoot: root, version: V, clock: CLOCK, by: 'release-rocket', cause: 'cut time', now, path: cfg });
  expect(a).toEqual({ from: '0.3.39', to: '0.4.1', knobChanged: true, created: true, createdBy: 'release-rocket' });
  const run = loadRun(root, V)!;
  expect(run.profile).toBe('quick-surgery'); expect(run.quick).toBe(true); expect(run.createdBy).toBe('release-rocket');
  expect(readLedger(root, V).find(r => r.kind === 'created')?.by).toBe('release-rocket');
  const b = startCutRun({ stateRoot: root, version: V, clock: CLOCK, by: 'release-rocket', cause: 'cut time', now, path: cfg });
  expect(b).toEqual({ from: '0.4.1', to: '0.4.1', knobChanged: false, created: false, createdBy: 'release-rocket' });
});

test('hand cut in place (cut.sha = worktree HEAD) → the graph adopts it: no cut command, cut.json written, dependents run', async () => {
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep'), by: 'release-rocket' }, now);
  mkdirSync(home, { recursive: true }); mkdirSync(wt, { recursive: true });
  writeFileSync(join(home, 'cut.sha'), `${SHA}\n`);
  await tickRelease(V, deps(SHA));
  const s = loadRun(root, V)!;
  expect(s.steps.cut!.status).toBe('done');
  expect(s.steps.cut!.by).toBe('release-graph(adopt-hand-cut)');
  expect(started.includes('cut')).toBe(false);
  expect(started.includes('cut-push')).toBe(true);
  expect(JSON.parse(readFileSync(join(home, 'cut.json'), 'utf8'))).toEqual({ sha: SHA });
  expect(s.hardStop ?? null).toBe(null);
  expect(readLedger(root, V).filter(r => r.kind === 'cut-adopted').length).toBe(1);
});

test('half a hand cut (worktree without cut.sha) → the cut waits with one card, never a second worktree add; finished → adopted', async () => {
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep') }, now);
  mkdirSync(wt, { recursive: true });
  for (let i = 0; i < 3; i++) { await tickRelease(V, deps(SHA)); now = new Date(now.getTime() + 2 * 60_000); }
  expect(loadRun(root, V)!.steps.cut!.status).toBe('pending');
  expect(started.includes('cut')).toBe(false);
  expect(mail.filter(m => m.includes('cut waits: the cut worktree exists without cut.sha')).length).toBe(1);
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'cut.sha'), `${SHA}\n`);
  await tickRelease(V, deps(SHA));
  expect(loadRun(root, V)!.steps.cut!.by).toBe('release-graph(adopt-hand-cut)');
  expect(started.includes('cut')).toBe(false);
});

test('worktree HEAD ≠ cut.sha → busy (no adopt, no cut) · nothing in place → the graph runs the cut once', async () => {
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep') }, now);
  const probe = defaultHandCut({ worktree: () => wt, verify: () => null, head: () => '1111111111111111111111111111111111111111' });
  const state = loadRun(root, V)!;
  expect(probe(V, state)).toBe(null);
  mkdirSync(home, { recursive: true }); mkdirSync(wt, { recursive: true }); writeFileSync(join(home, 'cut.sha'), `${SHA}\n`);
  expect(probe(V, state)).toEqual({ kind: 'busy', worktree: wt, reason: 'worktree HEAD 111111111111 ≠ cut.sha abcdef012345' });
  rmSync(wt, { recursive: true }); rmSync(join(home, 'cut.sha'));
  await tickRelease(V, deps(SHA));
  expect(started.filter(s => s === 'cut')).toEqual(['cut']);
});

test('cut bumps stale main dev versions to the target and commits; zero matches reports a named reason', () => {
  const repo = join(root, 'stale-main'); mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.invalid']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Release test']);
  const manifests = ['package.json', 'server.json', 'agent.json'].map(name => join(repo, name));
  writeFileSync(manifests[0]!, '{"version":"0.3.17-dev.8"}\n');
  writeFileSync(manifests[1]!, '{"version":"0.4.1-dev.2"}\n');
  writeFileSync(manifests[2]!, '{"version":"0.4.4-dev.9"}\n');
  execFileSync('git', ['-C', repo, 'add', '.']); execFileSync('git', ['-C', repo, 'commit', '-qm', 'main']);
  const command = releaseCutVersionBumpCommand('0.4.5', manifests);
  execFileSync('sh', ['-c', `${command} && git -C ${repo} add . && git -C ${repo} commit -qm 'release: 0.4.5'`]);
  expect(manifests.map(file => JSON.parse(readFileSync(file, 'utf8')).version)).toEqual(['0.4.5', '0.4.5', '0.4.5']);
  expect(execFileSync('git', ['-C', repo, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim()).toBe('release: 0.4.5');

  writeFileSync(manifests[0]!, '{"version":"0.4.5"}\n');
  const failure = execFileSync('sh', ['-c', `${releaseCutVersionBumpCommand('0.4.5', [manifests[0]!])} 2>&1 || true`], { encoding: 'utf8' });
  expect(failure).toContain('RELEASE_CUT_ZERO_MATCH: no X.Y.Z-dev.N version found in cut manifests');
});

test('next board = the next scheduled version (0.3.40 → 0.4.1 · 0.4.9 → 0.4.10), never +1 when a later row exists · none → null', () => {
  const rows = [{ version: '0.4.10' }, { version: '0.3.40' }, { version: '0.4.1' }, { version: '0.3.9' }, { version: '0.4.9' }];
  expect(nextScheduledVersion('0.3.40', { schedules: rows })).toBe('0.4.1');
  expect(nextScheduledVersion('0.4.9', { schedules: rows })).toBe('0.4.10');
  expect(nextScheduledVersion('0.3.9', { schedules: rows })).toBe('0.3.40');
  expect(nextScheduledVersion('0.4.10', { schedules: rows })).toBe(null);
  expect(nextScheduledVersion('not-a-version', { schedules: rows })).toBe(null);
});

async function verifyRealHandCut(before: object, after: object, removeParentPackage = false) {
  mkdirSync(wt, { recursive: true }); mkdirSync(home, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', wt, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
  writeFileSync(join(wt, removeParentPackage ? 'other.txt' : 'package.json'), `${JSON.stringify(before, null, 2)}\n`);
  git('add', '.'); git('commit', '-qm', 'base');
  writeFileSync(join(wt, 'package.json'), `${JSON.stringify(after, null, 2)}\n`);
  git('add', '.'); git('commit', '-qm', 'release');
  const sha = git('rev-parse', 'HEAD'); writeFileSync(join(home, 'cut.sha'), `${sha}\n`);
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep') }, now);
  const d = deps(sha); d.handCut = defaultHandCut({ worktree: () => wt });
  await tickRelease(V, d);
  return loadRun(root, V)!;
}

test('real hand cut with only name and version changes is adopted', async () => {
  const run = await verifyRealHandCut({ name: 'old', version: '1-dev.0', dependencies: { foo: '^1' } }, { name: 'new', version: '1.0.0', dependencies: { foo: '^1' } });
  expect(run.steps.cut!.by).toBe('release-graph(adopt-hand-cut)');
  expect(run.hardStop).toBeFalsy();
});

test('real hand cut dependency change hard-stops cut with changed diff lines', async () => {
  const run = await verifyRealHandCut({ version: '1-dev.0', dependencies: { foo: '^1' } }, { version: '1.0.0', dependencies: { foo: '^2' } });
  expect(run.hardStop?.step).toBe('cut');
  expect(JSON.stringify(run.hardStop)).toContain('foo');
  expect(JSON.stringify(run.hardStop)).toContain('^1');
  expect(JSON.stringify(run.hardStop)).toContain('^2');
  expect(started).not.toContain('cut');
  expect(mail.some(m => m.includes('NO-GO') && m.includes('^1') && m.includes('^2'))).toBe(true);
});

test('missing parent package.json fails closed at cut', async () => {
  const run = await verifyRealHandCut({}, { version: '1.0.0' }, true);
  expect(run.hardStop?.step).toBe('cut');
  expect(JSON.stringify(run.hardStop)).toContain('cannot verify release commit package.json diff');
  expect(started).not.toContain('cut');
});
