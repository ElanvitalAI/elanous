// RELEASE-CUT-TRIGGER-OWNER — the cut-time owner's doors: the version knob (forward only · one ledger row), the run it opens
// (createdBy release-rocket · quick-surgery), and the graph's cut adopting a hand cut instead of a second worktree add (the
// 11-30 0.3.40 exit 128). Fake commands (rc files) · literal expectations (rule 11) · no network · no real git.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConditionProbes } from '../loops/trigger-conditions.js';
import { createRun, defaultHandCut, loadRun, readLedger, tickRelease, type ExecDeps } from './release-graph-exec.js';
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
    handCut: defaultHandCut({ worktree: () => wt, head: () => head }),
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
  const probe = defaultHandCut({ worktree: () => wt, head: () => '1111111111111111111111111111111111111111' });
  const state = loadRun(root, V)!;
  expect(probe(V, state)).toBe(null);
  mkdirSync(home, { recursive: true }); mkdirSync(wt, { recursive: true }); writeFileSync(join(home, 'cut.sha'), `${SHA}\n`);
  expect(probe(V, state)).toEqual({ kind: 'busy', worktree: wt, reason: 'worktree HEAD 111111111111 ≠ cut.sha abcdef012345' });
  rmSync(wt, { recursive: true }); rmSync(join(home, 'cut.sha'));
  await tickRelease(V, deps(SHA));
  expect(started.filter(s => s === 'cut')).toEqual(['cut']);
});

test('next board = the next scheduled version (0.3.40 → 0.4.1 · 0.4.9 → 0.4.10), never +1 when a later row exists · none → null', () => {
  const rows = [{ version: '0.4.10' }, { version: '0.3.40' }, { version: '0.4.1' }, { version: '0.3.9' }, { version: '0.4.9' }];
  expect(nextScheduledVersion('0.3.40', { schedules: rows })).toBe('0.4.1');
  expect(nextScheduledVersion('0.4.9', { schedules: rows })).toBe('0.4.10');
  expect(nextScheduledVersion('0.3.9', { schedules: rows })).toBe('0.3.40');
  expect(nextScheduledVersion('0.4.10', { schedules: rows })).toBe(null);
  expect(nextScheduledVersion('not-a-version', { schedules: rows })).toBe(null);
});
