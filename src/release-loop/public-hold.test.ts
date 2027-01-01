import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerReleaseGraphCommands } from '../cli/release-graph-cli.js';
import { DESKTOP_GATE_FILE, desktopVerdictRecorded } from '../kit/release-desktop-gate/index.js';
import { PUBLIC_COPY_STEPS, publicHold } from './public-hold.js';
import { createRun, loadRun, readLedger, runDir, saveRun, stepsFor, tickRelease, type ExecDeps } from './release-graph-exec.js';

const V = '9.9.9'; // a version nobody ships
const CLOCK = { rehearsalAt: '2026-12-25T13:00:00.000Z', cutAt: '2026-12-25T19:00:00.000Z', publishAt: '2026-12-25T21:00:00.000Z' };
const OPTS = { railHqHost: null, seatState: '/hq/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['a'] };
const FEEDS = ['desktop-feed-publish', 'desktop-mac-feed'];
const BEFORE_PUBLISH = ['cut', 'cut-push', 'cli-fresh', 'notes', 'roster', 'schedule', 'pregate', 'prebuild', 'prepare', 'rehearsal', 'go', 'notes-public',
  'dev-bump', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage'];

let root: string, ran: Map<string, string>, lines: string[], now: Date, published = false, wrongCli = false;
const write = process.stdout.write.bind(process.stdout);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'public-hold-')); ran = new Map(); lines = []; published = wrongCli = false; now = new Date('2026-12-25T20:30:00.000Z');
  const run = createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir: join(root, 'home', 'prep') }, now, OPTS);
  for (const id of BEFORE_PUBLISH) if (run.steps[id]) run.steps[id] = { status: 'done', by: 'graph', exit: 0, endedAt: now.toISOString() };
  saveRun(root, run);
});
afterEach(() => { process.stdout.write = write; rmSync(root, { recursive: true, force: true }); });

const deps = (): ExecDeps => ({
  now: () => now, stateRoot: root, mode: () => 'live', detect: async () => null, planOptions: OPTS, alive: () => false, post: () => 'msg#1',
  probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [], cells: async () => [], idleSeats: async () => [],
    landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [V], installedVersion: async () => null },
  start: (step, cmd, log, rc) => {
    ran.set(step.id, cmd); writeFileSync(log, 'ok\n');
    // The version check installs from the public release: with nothing published there it ends with 1, as it really does.
    writeFileSync(rc, cmd.includes('desktop-cli-version.ts') && (!published || wrongCli) ? '1\n' : '0\n');
    if (step.id === 'publish' && sends('publish')) published = true;
    return 1;
  },
});
async function publishHour(ticks = 20) {
  now = new Date(Math.max(+now, Date.parse(CLOCK.publishAt)));
  for (let i = 0; i < ticks; i++) { await tickRelease(V, deps()); now = new Date(+now + 60_000); }
}
async function cli(...args: string[]) {
  const program = new Command().exitOverride();
  registerReleaseGraphCommands(program.command('release'), { stateRoot: root, exec: () => ({ planOptions: OPTS }) });
  process.stdout.write = ((s: string) => { lines.push(String(s)); return true; }) as typeof process.stdout.write;
  try { await program.parseAsync(['release', 'graph', ...args, '--json'], { from: 'user' }); } finally { process.stdout.write = write; }
  return JSON.parse(lines.at(-1)!) as { held: unknown; again?: string[] };
}
const sends = (id: string) => /release publish|npm publish|deploy-pages|release verify|desktop-cli-version/.test(ran.get(id) ?? '');

test('a held public copy sends nothing to the public repository or npm; both desktop feeds and the servers still get the release', async () => {
  await cli('hold-public', V, '--by', 'OP', '--reason', "the member server's code");
  await publishHour();
  expect([...ran.keys()].filter(sends)).toEqual([]);
  for (const id of PUBLIC_COPY_STEPS) {
    const run = Bun.spawnSync(['sh', '-c', ran.get(id)!]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain("held by OP: the member server's code");
  }
  // The feed programs refuse to send without this verdict of the graph (scripts/release-loop/desktop-daily.ts).
  const logs = join(runDir(root, V), 'logs');
  expect(desktopVerdictRecorded(logs, V)).toBe(true);
  expect(JSON.parse(readFileSync(join(logs, DESKTOP_GATE_FILE), 'utf8'))).toMatchObject({ basis: 'held', reason: expect.stringContaining('nothing went to the public repository or npm') });
  for (const id of FEEDS) expect(ran.get(id)).toContain('desktop-build-node.ts');
  expect(loadRun(root, V)!.steps['cli-version']).toMatchObject({ status: 'done', by: 'graph', exit: 0 });
  // desktop-daily.ts reads this file before it writes a public address.
  expect(readFileSync(join(logs, 'cli-version.rc'), 'utf8').trim()).toBe('0');
  expect(loadRun(root, V)!.steps.rail!.status).toBe('done');
  // Nothing says that it was published.
  const rows = readLedger(root, V).filter(row => PUBLIC_COPY_STEPS.has(String(row.step)));
  expect(rows.filter(row => row.kind === 'step-done')).toEqual([]);
  expect(rows.filter(row => row.kind === 'public-held').map(row => row.step).sort()).toEqual([...PUBLIC_COPY_STEPS].sort());
  expect(loadRun(root, V)!.steps.publish!.held).toEqual({ by: 'OP', reason: "the member server's code" });
});

test('the steps of 0.4.33 stand in the same order as the ones tried here', () => {
  const ids = (v: string) => stepsFor({ version: v, quick: true, clock: CLOCK, notesFile: '/n.md', prepDir: join(root, 'home', 'prep') }, OPTS).map(s => [s.id, s.needs]);
  expect(ids('0.4.33')).toEqual(ids(V));
});

test('without a hold, a published version that installs wrongly still keeps both desktop feeds back', async () => {
  wrongCli = true;
  await publishHour();
  expect(sends('cli-version')).toBe(true);
  expect(loadRun(root, V)!.steps['cli-version']!.exit).toBe(1);
  for (const id of FEEDS) { expect(ran.has(id)).toBe(false); expect(loadRun(root, V)!.steps[id]!.status).toBe('skipped'); }
});

test('letting it out later runs only the held steps', async () => {
  await cli('hold-public', V, '--by', 'OP', '--reason', 'not yet');
  await publishHour();
  ran.clear();
  expect((await cli('hold-public', V, '--by', 'OP', '--clear')).again).toEqual([...PUBLIC_COPY_STEPS]);
  await publishHour();
  expect([...ran.keys()].sort()).toEqual([...PUBLIC_COPY_STEPS].sort());
  for (const id of PUBLIC_COPY_STEPS) expect(sends(id)).toBe(true);
  // Asked twice: what went out does not go out again.
  ran.clear();
  expect((await cli('hold-public', V, '--by', 'OP', '--clear')).again).toEqual([]);
  await publishHour(3);
  expect(ran.size).toBe(0);
});

test('nothing is held unless someone asks; what went out cannot be held; an unreadable hold still holds', async () => {
  const run = loadRun(root, V)!, before = JSON.stringify(stepsFor(run, OPTS));
  await cli('hold-public', V, '--by', 'OP', '--reason', 'x');
  const held = stepsFor(run, OPTS);
  expect(held.filter(s => s.held).map(s => s.id).sort()).toEqual([...PUBLIC_COPY_STEPS].sort());
  await cli('hold-public', V, '--by', 'OP', '--clear');
  expect(JSON.stringify(stepsFor(run, OPTS))).toBe(before);
  expect(held.filter(s => !s.held)).toEqual((JSON.parse(before) as typeof held).filter(s => !PUBLIC_COPY_STEPS.has(s.id)));
  await publishHour();
  for (const id of PUBLIC_COPY_STEPS) expect(sends(id)).toBe(true);
  const code = process.exitCode;
  await cli('hold-public', V, '--by', 'OP', '--reason', 'too late').catch(() => null);
  process.exitCode = code ?? 0;
  expect(publicHold(join(root, 'home'))).toBeNull();
  mkdirSync(join(root, 'home'), { recursive: true });
  writeFileSync(join(root, 'home', 'public-held.json'), '{');
  expect(publicHold(join(root, 'home'))).not.toBeNull();
});
