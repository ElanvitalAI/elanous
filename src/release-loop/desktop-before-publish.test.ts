// DESKTOP-SIGNED-BEFORE-PUBLISH — the real release tick on a temporary state: when each app is built, signed and made public.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRun, loadRun, markDone, readLedger, resumeFrom, runDir, saveRun, skipStep, stepsFor, tickRelease, type ExecDeps } from './release-graph-exec.js';

const V = '0.4.27', SHA = 'a'.repeat(40), EXE = 'signed installer';
const CLOCK = { rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z' };
const OPTS = { railHqHost: null, seatState: '/hq/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['fixture'] };
const DESKTOP = ['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'desktop-mac-feed'];
const PUBLIC = ['desktop-feed-publish', 'desktop-mac-feed'];
let causes: Record<string, { causeKind: string; cause: string }> = {};
let root: string, now: Date, minutes: Record<string, number>, exits: Record<string, number>, pid: number, version: string;
let jobs: Map<number, { step: string; end: number; dir: string }>, began: Record<string, string>, runs: string[];

const clock = () => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(11, 16);
/** What the real step leaves behind: the receipt of a build, a signature or a feed. */
function receipt(step: string, dir: string) {
  const base = { version, commit: SHA, outcome: 'ok' };
  const hash = createHash('sha256').update(EXE).digest('hex');
  if (step === 'desktop-win-sign') writeFileSync(join(dir, 'app.exe'), EXE);
  const own = step === 'desktop-win-sign' ? { windowsSigned: 'signed', signed: true, signature: 'valid', timestamped: true, assetsDir: dir, installer: 'app.exe', sha256: hash }
    : step === 'desktop-feed-publish' ? { feedStatus: 'done', feedRunId: '123e4567-e89b-42d3-a456-426614174000' }
    : step === 'desktop-mac-feed' ? { macFeedVerified: true } : {};
  writeFileSync(join(dir, `${step}.receipt.json`), JSON.stringify(exits[step] ? { ...base, outcome: 'fail', ...(causes[step] ?? { causeKind: 'mac-signing', cause: 'no key' }) } : { ...base, ...own }));
}
function deps(): ExecDeps {
  return {
    now: () => now, stateRoot: root, mode: () => 'live', planOptions: OPTS,
    probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ sha: SHA, ok: true }), readLines: () => [],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
    detect: async () => null,
    start: (step, _cmd, logPath, rcPath) => {
      began[step.id] ??= clock(); runs.push(step.id);
      writeFileSync(logPath, 'start\n');
      jobs.set(++pid, { step: step.id, end: now.getTime() + (minutes[step.id] ?? 0) * 60_000, dir: dirname(rcPath) });
      return pid;
    },
    alive: id => (jobs.get(id)?.end ?? 0) > now.getTime(),
    post: () => 'msg#1',
  };
}
/** Minutes of the real release go by; a job that is over leaves its receipt and its exit code, like the shell around it. */
async function until(end: string) {
  for (let i = 0; i < 400 && clock() !== end; i++) {
    for (const [id, job] of jobs) if (job.end <= now.getTime()) {
      if (DESKTOP.includes(job.step)) receipt(job.step, job.dir);
      writeFileSync(join(job.dir, `${job.step}.rc`), `${exits[job.step] ?? 0}\n`); jobs.delete(id);
    }
    await tickRelease(version, deps());
    now = new Date(now.getTime() + 60_000);
  }
}
const state = () => loadRun(root, version)!;
/** The state at 04:12 KST: cut, push and the prepared package are done, everything else waits. */
function preparedAt0412(v = V) {
  version = v;
  const prepDir = join(root, 'home', 'prepared');
  const run = createRun(root, { version, quick: true, clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir }, now, OPTS);
  const before = new Set(['prepare']);
  const byId = new Map(stepsFor(run, OPTS).map(step => [step.id, step]));
  for (const id of before) for (const need of byId.get(id)?.needs ?? []) before.add(need);
  for (const id of [...before, 'roster', 'go', 'notes-public', 'pregate']) if (run.steps[id]) run.steps[id] = { status: 'done', exit: 0 };
  saveRun(root, run);
  mkdirSync(join(root, 'home'), { recursive: true }); writeFileSync(join(root, 'home', 'cut.sha'), SHA);
}
const logs = () => join(runDir(root, version), 'logs');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'desktop-before-publish-'));
  now = new Date('2026-12-24T19:12:00.000Z'); jobs = new Map(); began = {}; runs = []; exits = {}; causes = {}; pid = 1000;
  // Measured on 0.4.24 and 0.4.25: build 20 min, Windows signing 34 min, publish 20 min, then notes and docs of the CLI release.
  minutes = { 'desktop-build': 20, 'desktop-win-sign': 34, 'desktop-win-feed-stage': 1, 'desktop-feed-publish': 2, 'desktop-mac-feed': 3, publish: 20, 'notes-land': 20, docs: 15, verify: 5 };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('the apps are signed before publish and public within minutes of its end, before 06:30, without docs, notes or verify', async () => {
  preparedAt0412();
  await until('06:29');
  expect([began['desktop-build'], began['desktop-win-sign']]).toEqual(['04:12', '04:12']);
  expect(began.publish).toBe('06:00');
  // Windows first (its file was ready), then Mac: both write one pointer file.
  expect(DESKTOP.map(id => state().steps[id]!.status)).toEqual(['done', 'done', 'done', 'done', 'done']);
  expect(began['desktop-win-feed-stage']).toBe('04:46');
  expect(PUBLIC.map(id => began[id])).toEqual(['06:21', '06:23']);
  expect(state().steps.docs!.status).not.toBe('done');
  expect(state().steps['verify-notes']!.status).not.toBe('done');
});

for (const profile of ['quick-surgery', 'normal'] as const) test(`CLI verification failure holds both desktop feeds while the release continues (${profile})`, async () => {
  preparedAt0412();
  const run = state(); run.profile = profile; saveRun(root, run);
  exits['cli-version'] = 1;
  await until('07:00');
  expect(state().hardStop).toBeNull();
  expect(state().profile).toBe(profile);
  expect(readLedger(root, version).some(row => row.kind === 'hard-stop')).toBe(false);
  expect(state().steps['cli-version']?.exit).toBe(1);
  expect(PUBLIC.map(id => state().steps[id]?.status)).toEqual(['skipped', 'skipped']);
  expect(PUBLIC.filter(id => began[id])).toEqual([]);
  expect(['notes-land', 'docs', 'rail'].every(id => !!began[id])).toBe(true);
  const checks = runs.filter(id => id === 'cli-version').length;
  await until('07:03');
  expect(runs.filter(id => id === 'cli-version')).toHaveLength(checks);
  exits = {}; runs = [];
  resumeFrom(root, version, 'cli-version', 'REL', now, OPTS);
  await until('07:20');
  expect(PUBLIC.map(id => state().steps[id]?.status)).toEqual(['done', 'done']);
  expect(runs.filter(id => id === 'desktop-build' || id === 'desktop-win-sign')).toEqual([]);
});

test('Windows feed is staged by 05:00 without starting either public upload', async () => {
  preparedAt0412();
  await until('05:00');
  expect(state().steps['desktop-win-feed-stage']!.status).toBe('done');
  expect(began['desktop-feed-publish']).toBeUndefined();
  expect(began['desktop-mac-feed']).toBeUndefined();
});

test('Windows waits for a 20-minute install part while the Mac feed and release continue', async () => {
  preparedAt0412('0.4.33');
  minutes['install-parts'] = 20;
  await until('06:35');
  expect(state().steps['install-parts']?.status).toBe('running');
  expect(began['desktop-feed-publish']).toBeUndefined();
  expect(state().steps['desktop-mac-feed']?.status).toBe('done');
  expect(began['notes-land']).toBeTruthy();
  await until('06:50');
  expect(state().steps['install-parts']?.status).toBe('done');
  expect(state().steps['desktop-feed-publish']?.status).toBe('done');
  expect(Date.parse(state().steps['desktop-feed-publish']!.startedAt!) >= Date.parse(state().steps['install-parts']!.endedAt!)).toBe(true);
});

for (const outcome of ['skipped', 'failed', 'waived', 'resume-mark'] as const) test(`missing install part (${outcome}) holds only Windows and tells an operator`, async () => {
  preparedAt0412('0.4.33');
  minutes['install-parts'] = 20;
  await until('06:25');
  const run = state();
  run.steps['install-parts'] = outcome === 'skipped' ? { status: 'skipped', by: 'OP' }
    : outcome === 'failed' ? { status: 'failed', exit: 1 }
    : outcome === 'waived' ? { status: 'done', by: 'graph(soft-fail)', exit: 1 }
    : { status: 'done', by: 'REL(resume)', ref: 'resume', exit: 0 };
  saveRun(root, run);
  // Prevent the simulated old process from completing after the state was changed.
  for (const [id, job] of jobs) if (job.step === 'install-parts') jobs.delete(id);
  await until('06:35');
  expect(began['desktop-feed-publish']).toBeUndefined();
  expect(state().steps['desktop-feed-publish']?.status).toBe('skipped');
  expect(state().steps['desktop-mac-feed']?.status).toBe('done');
  expect(began['notes-land']).toBeTruthy();
  expect(readLedger(root, version).some(row => row.kind === 'card' && row.key === 'desktop-blocked' && String(row.body).includes('previous download address'))).toBe(true);
  markDone(root, version, 'install-parts', 'OP', 'published-by-hand', now, OPTS);
  resumeFrom(root, version, 'desktop-feed-publish', 'REL', now, OPTS);
  await until('06:45');
  expect(state().steps['desktop-feed-publish']?.status).toBe('done');
});

test('no public step starts while publish is not done', async () => {
  preparedAt0412();
  minutes.publish = 60;
  await until('06:50');
  expect(state().steps['desktop-win-sign']!.status).toBe('done');
  expect(PUBLIC.filter(id => began[id])).toEqual([]);
});

test('a failed publish leaves every public address alone', async () => {
  preparedAt0412();
  exits.publish = 1;
  await until('06:40');
  expect(state().hardStop?.step).toBe('publish');
  expect(PUBLIC.filter(id => began[id])).toEqual([]);
});

test('a release of another version seen by verify stops what is not public yet', async () => {
  preparedAt0412();
  await until('06:00');
  mkdirSync(logs(), { recursive: true });
  writeFileSync(join(logs(), 'verify.receipt.json'), JSON.stringify({ ok: false, causes: ['cli-version'] }));
  await until('06:40');
  expect(PUBLIC.filter(id => began[id])).toEqual([]);
  expect(readLedger(root, V).some(row => row.kind === 'card' && row.key === 'desktop-blocked')).toBe(true);
});

for (const [name, failed, held, other] of [
  ['Windows', 'desktop-win-sign', ['desktop-win-feed-stage', 'desktop-feed-publish'], 'desktop-mac-feed'],
  ['Mac', 'desktop-build', ['desktop-mac-feed'], 'desktop-feed-publish'],
] as const) test(`${name} signing fails at 04:20: the release goes out at 06:00 with the other app, and a card names the held one`, async () => {
  preparedAt0412();
  exits[failed] = 1;
  await until('06:29');
  expect(began.publish).toBe('06:00');
  expect(state().hardStop).toBeNull();
  expect(state().steps[other]!.status).toBe('done');
  expect(held.filter(id => began[id])).toEqual([]);
  expect(readLedger(root, V).some(row => row.kind === 'card' && row.key === `${name.toLowerCase()}-held` && String(row.body).includes(`--resume ${failed}`))).toBe(true);
  // The repaired platform goes out alone; what users already have is not built or signed again.
  exits = {}; runs = [];
  resumeFrom(root, V, failed, 'REL', now, OPTS);
  await until('07:15');
  expect(state().steps[held.at(-1)!]!.status).toBe('done');
  expect(runs.filter(id => DESKTOP.includes(id)).sort()).toEqual([failed, ...held].sort());
});

// A-WINDOWS-FAILURE-HOLDS-WINDOWS-ONLY (1 January: #66729 made a failed Windows step stop the whole release, which would have kept
// npm and the Mac app back at 06:00). One part's failure holds that part, and it is never silent.
for (const [what, cause] of [
  ['the signing fails', { causeKind: 'win-signing', cause: 'Windows signing failed: the signing service refused the request' }],
  ['the packed service does not start', { causeKind: 'win-signing', cause: 'packed service failed to start on the signing machine (exit 1): no answer on its port' }],
] as const) test(`${what} on Windows: npm and the Mac feed still go out, the Windows feed pointer is not touched, and one loud card names cause and resume`, async () => {
  preparedAt0412();
  exits['desktop-win-sign'] = 1; causes['desktop-win-sign'] = cause;
  await until('06:29');
  // npm and the Mac app go out at their hour
  expect(began.publish).toBe('06:00');
  expect(state().steps.publish!.status).toBe('done');
  expect(state().steps['desktop-mac-feed']!.status).toBe('done');
  expect(state().hardStop).toBeNull();
  // Windows: failed by name, not waived; nothing of it wrote a public address
  expect(state().steps['desktop-win-sign']!.status).toBe('failed');
  expect(state().steps['desktop-win-sign']!.by).not.toBe('graph(soft-fail)');
  expect(began['desktop-win-feed-stage']).toBeUndefined();
  expect(began['desktop-feed-publish']).toBeUndefined();
  const rows = readLedger(root, V);
  expect(rows.some(row => row.kind === 'step-failed' && row.step === 'desktop-win-sign' && row.hard === true && row.cause === cause.cause)).toBe(true);
  expect(rows.some(row => row.kind === 'hard-stop')).toBe(false);
  const cards = rows.filter(row => row.kind === 'card' && row.step === 'desktop-win-sign');
  expect(cards.map(row => row.key)).toEqual(['windows-held']);
  const body = String(cards[0]!.body);
  expect(body).toContain('Windows is NOT released by this run');
  expect(body).toContain(cause.cause);
  expect(body).toContain('the last signed Windows version stays live');
  expect(body).toContain(`Resume Windows only: eln release graph run ${V} --resume desktop-win-sign`);
  expect(rows.some(row => row.kind === 'wake' && row.to === 'REL' && row.step === 'desktop-win-sign')).toBe(true);
});

test('a healed build cannot be marked, skipped or invented by mark-rest', async () => {
  preparedAt0412();
  resumeFrom(root, version, 'prepare', 'release-supervisor', now, OPTS);
  expect(state().healedSigningGate).toBe(true);
  for (const id of ['desktop-build', 'publish']) {
    expect(() => markDone(root, version, id, 'REL', 'fixture', now, OPTS)).toThrow('must run');
    expect(() => skipStep(root, version, id, 'REL', 'fixture', now, OPTS)).toThrow('must run');
  }
  resumeFrom(root, version, 'dev-bump', 'REL', now, OPTS, { markRest: true });
  expect(state().steps['desktop-build']!.status).toBe('pending');
  expect(state().steps.publish!.status).toBe('pending');
});

test('a signing slower than the release delays its own app only', async () => {
  preparedAt0412();
  minutes['desktop-win-sign'] = 145;
  await until('06:29');
  expect(began['desktop-mac-feed']).toBe('06:21');
  expect(state().steps['desktop-win-sign']!.status).toBe('running');
  await until('06:45');
  expect(state().steps['desktop-feed-publish']!.status).toBe('done');
});

test('a cut changed while staging runs rejects the old staged receipt', async () => {
  preparedAt0412();
  minutes['desktop-win-feed-stage'] = 10;
  await until('04:50');
  expect(state().steps['desktop-win-feed-stage']!.status).toBe('running');
  writeFileSync(join(root, 'home', 'cut.sha'), 'b'.repeat(40));
  await until('05:10');
  expect(state().steps['desktop-win-feed-stage']!.status).toBe('failed');
  expect(began['desktop-feed-publish']).toBeUndefined();
  expect(readLedger(root, V).some(row => row.kind === 'card' && row.key === 'windows-held')).toBe(true);
});

test('a cut changed while builds run rejects both old-cut receipts', async () => {
  preparedAt0412();
  await until('04:20');
  writeFileSync(join(root, 'home', 'cut.sha'), 'b'.repeat(40));
  await until('05:10');
  expect(state().steps['desktop-build']!.status).toBe('failed');
  expect(state().steps['desktop-win-sign']!.status).toBe('failed');
  expect(PUBLIC.filter(id => began[id])).toEqual([]);
  expect(readLedger(root, V).some(row => row.kind === 'card' && row.key === 'mac-held')).toBe(true);
  expect(readLedger(root, V).some(row => row.kind === 'card' && row.key === 'windows-held')).toBe(true);
});

test('a new cut waits for the signing of the old one to end before it signs', async () => {
  preparedAt0412();
  await until('04:20');
  resumeFrom(root, V, 'prepare', 'REL', now, OPTS, { alive: id => jobs.has(id) });
  await until('04:40');
  expect(runs.filter(id => id === 'desktop-win-sign').length).toBe(1);
  await until('04:50');
  expect(runs.filter(id => id === 'desktop-win-sign').length).toBe(2);
});

test('0.4.24 keeps its order: nothing is built before verify, and there is no Mac feed step', async () => {
  preparedAt0412('0.4.24');
  await until('06:29');
  expect(DESKTOP.filter(id => began[id])).toEqual([]);
  expect(state().steps['desktop-mac-feed']).toBeUndefined();
  expect(existsSync(join(logs(), 'verify.desktop-gate.json'))).toBe(false);
});

test('0.4.26 starts the desktop build after the CLI check while notes are pending', async () => {
  preparedAt0412('0.4.26');
  await until('06:29');
  expect(began['cli-version']).toBe('06:20');
  expect(began['desktop-build']).toBe('06:21');
  expect(state().steps.verify!.status).not.toBe('done');
  expect(state().steps['desktop-mac-feed']).toBeUndefined();
});

test('a run that was made before the Mac feed step existed gets it', async () => {
  preparedAt0412();
  const run = state(); delete run.steps['desktop-mac-feed']; saveRun(root, run);
  await until('06:29');
  expect(state().steps['desktop-mac-feed']!.status).toBe('done');
  expect(JSON.parse(readFileSync(join(logs(), 'verify.desktop-gate.json'), 'utf8')).pass).toBe(true);
});
