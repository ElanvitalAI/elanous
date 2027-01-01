// Sim world for the release graph executor: a virtual clock walks the 0.3.36 countdown; commands are fake (rc files,
// log lines), mail is captured, detection is injected. Expectations are independent literals (QUICKPASS-GOLDEN ids,
// commands, counts). The golden-ledger scenario suite (48 assertions) runs through seat-state/REL/evidence/quickpass-sim.
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-land-repair-66729-proof.js';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { knobLedgerPath, readGraphKnob } from './release-graph-knob.js';
import { readVerifyDocsResult } from '../cli/release-cli.js';
import { landNotes, notesCommitMessage, notesSource, writeNotesPage } from '../../scripts/release-loop/notes-land.js';
import { prepareRemote, remotePrepareScript, type Exec } from '../../scripts/release-loop/prepare-remote.js';
import { loadFeedPolicy } from '../../scripts/release-loop/desktop-feed-publish.js';
import { graphCutScene } from '../ux-sim/sim-world/supervisors/RELEASE-CUT-USE-DEVBUMP-HEALER.js';
import type { ConditionProbes } from '../loops/trigger-conditions.js';
import { FETCH_MAIN, defaultDetect, defaultStart,
  desktopReleaseWarning, firstErrorLine, compareTable, configuredMode, createRehearsal, createRun, criticalPath, cutWorktree, hasPendingRehearsalNotices, isNetworkFailure, loadRun, markDone, noGoWith, parseStepHealPolicy, readLedger, rehearsalKey, rehearsalReceiptPath, rehearsalReceiptRow, rehearsalStepErrorLine, rehearsalWaiverPath, releaseSteps, resumeFrom, runDir, saveRun, skipStep, stepHealPolicyPath, stepsFor, tickRelease,
  type Detected, type ExecDeps, type Mode, type StepDef,
} from './release-graph-exec.js';

test('failed zero exit remains a product fault even with an unmeasured refusal or network log', () => {
  const failed = { status: 'failed' as const, exit: 0, warnings: [] };
  expect(rehearsalReceiptRow('pregate', failed, '{"status":"RED","stages":[]}').fault).toBe('product');
  expect(rehearsalReceiptRow('pregate', failed, 'Could not resolve host: rehearsal runner').fault).toBe('product');
  expect(rehearsalReceiptRow('pregate', { ...failed, exit: 1 }, '{"status":"RED","stages":[]}').fault).toBe('rehearsal');
});

const CLOCK = { rehearsalAt: '2026-11-25T13:00:00.000Z', cutAt: '2026-11-25T19:00:00.000Z', publishAt: '2026-11-25T21:00:00.000Z' };
const V = '0.3.36';
const SHA = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const OPTS = { railHqHost: null, seatState: '/hq/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['minim5', 'gcp3', 'msb1'] };

let root: string;
let now: Date;
let mail: Array<{ to: string; kind: string; body: string }>;
let started: string[];
let exits: Record<string, number>;
let exitLogs: Record<string, string>;
let hang: Set<string>;
let security: Set<string>;
let detected: Record<string, Detected>;
let pollRows: string[];
const procs = new Map<number, { step: string; logPath: string }>();

function probes(): ConditionProbes {
  return {
    now: () => now, watch: async () => null, mtimeMs: () => null,
    readJson: () => ({ sha: SHA, ok: true }),
    readLines: () => pollRows,
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [V], installedVersion: async () => null,
  };
}

function deps(mode: Mode): ExecDeps {
  let pid = 1000;
  return {
    now: () => now, stateRoot: root, mode: () => mode, probes: probes(),
    detect: async (_v: string, step: StepDef) => detected[step.id] ?? null,
    start: (step, _cmd, logPath, rcPath, secPath) => {
      started.push(step.id);
      const p = ++pid;
      writeFileSync(logPath, exitLogs[step.id] ?? `start ${step.id}\n`);
      procs.set(p, { step: step.id, logPath });
      if (!hang.has(step.id)) {
        if (security.has(step.id)) writeFileSync(secPath, 'secret\n');
        writeFileSync(rcPath, `${exits[step.id] ?? 0}\n`);
      }
      return p;
    },
    alive: (p) => hang.has(procs.get(p)?.step ?? ''),
    post: (to, kind, body) => { mail.push({ to, kind, body }); return `msg#${mail.length}`; },
    planOptions: OPTS,
  };
}

const at = (iso: string) => { now = new Date(iso); };
const advance = (min: number) => { now = new Date(now.getTime() + min * 60_000); };
async function tickFor(mode: Mode, minutes: number, stepMin = 1) {
  for (let m = 0; m < minutes; m += stepMin) { await tickRelease(V, deps(mode)); advance(stepMin); }
}
const op = (answer: 'GO' | 'NO-GO') => JSON.stringify({ poll: '0.3.36:L-3', voter: 'OP', answer, sha: SHA, evidence: 'OP #1' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-graph-'));
  mail = []; started = []; exits = {}; exitLogs = {}; hang = new Set(); security = new Set(); detected = {}; pollRows = [op('GO')]; procs.clear();
  at('2026-11-25T12:00:00.000Z');
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: '/h/notes.md', prepDir: '/h/prep' }, now, OPTS);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('notes PR waiting does not block desktop, but notes verification waits for docs', async () => {
  const version = '0.4.27';
  createRun(root, { version, quick: true, clock: CLOCK, notesFile: '/h/notes.md', prepDir: join(root, 'prep') }, now, OPTS);
  const assetsDir = join(root, 'signed-assets');
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(root, 'cut.sha'), SHA);
  writeFileSync(join(assetsDir, 'installer.exe'), 'signed installer fixture');
  const logs = join(runDir(root, version), 'logs');
  mkdirSync(logs, { recursive: true });
  pollRows = [JSON.stringify({ poll: `${version}:L-3`, voter: 'OP', answer: 'GO', sha: SHA, evidence: 'OP #1' })];
  hang.add('notes-land');
  for (let m = 0; m < 9 * 60 + 30; m++) {
    await tickRelease(version, deps('live'));
    for (const id of ['desktop-build', 'desktop-win-feed-stage']) {
      if (started.includes(id)) writeFileSync(join(logs, `${id}.receipt.json`), JSON.stringify({ version, commit: SHA }));
    }
    if (started.includes('desktop-mac-feed')) writeFileSync(join(logs, 'desktop-mac-feed.receipt.json'), JSON.stringify({ version, commit: SHA, macFeedVerified: true }));
    if (started.includes('desktop-win-sign')) writeFileSync(join(logs, 'desktop-win-sign.receipt.json'), JSON.stringify({ version, commit: SHA, windowsSigned: 'signed', signed: true, signature: 'valid', timestamped: true, assetsDir, installer: 'installer.exe', sha256: createHash('sha256').update('signed installer fixture').digest('hex') }));
    if (started.includes('desktop-feed-publish')) writeFileSync(join(logs, 'desktop-feed-publish.receipt.json'), JSON.stringify({ version, commit: SHA, feedStatus: 'done', feedRunId: '12345678-1234-1234-1234-123456789abc' }));
    advance(1);
  }
  const state = loadRun(root, version)!;
  expect(state.steps['notes-land']?.status).toBe('running');
  expect(started).toContain('verify');
  expect(started).toContain('desktop-build');
  expect(started).toContain('desktop-win-sign');
  expect(started).toContain('desktop-win-feed-stage');
  expect(started).toContain('desktop-feed-publish');
  expect(started).not.toContain('docs');
  expect(started).not.toContain('verify-notes');
  hang.delete('notes-land');
  const p = [...procs.entries()].find(([, proc]) => proc.step === 'notes-land');
  expect(p).toBeDefined();
  // Complete the previously hung process using its scheduler-owned rc path.
  writeFileSync(join(runDir(root, version), 'logs', 'notes-land.rc'), '0\n');
  for (let m = 0; m < 10; m++) { await tickRelease(version, deps('live')); advance(1); }
  expect(started).toContain('docs');
  expect(started).toContain('verify-notes');
});

test('starting early verification preserves a known desktop hard failure', async () => {
  const version = '0.4.27';
  const run = createRun(root, { version, quick: true, clock: CLOCK, prepDir: join(root, 'prep') }, now, OPTS);
  for (const [id, step] of Object.entries(run.steps)) step.status = id === 'verify' ? 'pending' : 'done';
  saveRun(root, run);
  const logs = join(runDir(root, version), 'logs');
  mkdirSync(logs, { recursive: true });
  const receipt = join(logs, 'verify.receipt.json');
  writeFileSync(receipt, JSON.stringify({ ok: false, causes: ['cli-version'] }));
  await tickRelease(version, deps('live'));
  expect(started).toContain('verify');
  expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({ ok: false, causes: ['cli-version'] });
});

test('pregate retries one host accepted by the rejecting tool', async () => {
  const options = { ...OPTS, pregateHosts: ['fixture-a', 'fixture-b'] };
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, options);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, options);
  const d = deps('live'); d.planOptions = options;
  const attempts: string[] = [];
  d.start = (step, _cmd, logPath, rcPath) => {
    if (step.id === 'pregate') {
      attempts.push(step.host);
      writeFileSync(logPath, attempts.length === 1 ? "argument --host: invalid choice: 'fixture-a' (choose from 'fixture-b')\n" : 'started\n');
      writeFileSync(rcPath, attempts.length === 1 ? '2' : '0');
    } else { writeFileSync(logPath, 'ok'); writeFileSync(rcPath, '0'); }
    return 1234;
  };
  for (let i = 0; i < 5; i++) { await tickRelease(V, d); advance(1); }
  expect(attempts).toEqual(['fixture-a', 'fixture-b']);
  expect(loadRun(root, V)!.steps.pregate?.status).toBe('done');
});

test('pregate never retries a tool choice outside the admitted list', async () => {
  const options = { ...OPTS, pregateHosts: ['fixture-a'] };
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, options);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, options);
  const d = deps('live'); d.planOptions = options;
  const attempts: string[] = [];
  d.start = (step, _cmd, logPath, rcPath) => {
    if (step.id === 'pregate') {
      attempts.push(step.host);
      writeFileSync(logPath, "argument --host: invalid choice: 'fixture-a' (choose from 'fixture-b')\n");
      writeFileSync(rcPath, '2');
    } else { writeFileSync(logPath, 'ok'); writeFileSync(rcPath, '0'); }
    return 1234;
  };
  for (let i = 0; i < 5; i++) { await tickRelease(V, d); advance(1); }
  expect(attempts).toEqual(['fixture-a']);
  expect(mail.some(m => m.body.includes('Pregate not run: could not start'))).toBe(true);
});

test('normal profile reports a pregate refusal as not run', async () => {
  const state = loadRun(root, V)!; state.profile = 'normal'; saveRun(root, state);
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, OPTS);
  exits.pregate = 2; exitLogs.pregate = 'argument --host: invalid choice\n';
  await tickFor('live', 3);
  expect(loadRun(root, V)!.steps.pregate!.status).toBe('failed');
  expect(mail.some(m => m.body.includes('Pregate not run: could not start'))).toBe(true);
});

test('pregate start exception alerts immediately', async () => {
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, OPTS);
  const d = deps('live');
  const start = d.start;
  d.start = (step, ...args) => { if (step.id === 'pregate') throw new Error('fixture unavailable'); return start(step, ...args); };
  await tickRelease(V, d);
  expect(mail.some(m => m.body.includes('Pregate not run: could not start'))).toBe(true);
});

test('a rehearsal cut heals a stranded published dev bump and removes only the malformed remote ref', () => {
  expect(graphCutScene(root, '0.4.12-dev.0', true, true)).toMatchObject({
    mainVersion: '0.4.13-dev.0', mainUnchanged: false, cutVersion: '0.4.13', cutFromMain: true,
    legacyPresent: false, otherPreserved: true, rehearsalPublished: true, releasePublished: false,
  });
});

test('the 0.4.13 release cut descends from the healed main and retries failed preparation', () => {
  expect(graphCutScene(root, '0.4.12-dev.0', true, false)).toMatchObject({
    mainVersion: '0.4.13-dev.0', mainUnchanged: false, cutVersion: '0.4.13', cutFromMain: true,
    dependency: '7.0.0-dev.20260707.2', prepFailureRetryable: true, releasePublished: false,
  });
});

test('dev-bump: pr land --hold exit 1 hard-stops without finishing and wakes REL and OP', async () => {
  exits['dev-bump'] = 1;
  exitLogs['dev-bump'] = 'pr land --hold: write failed (exit 1)\n';
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, OPTS);
  await tickFor('live', 5);
  const state = loadRun(root, V)!;
  expect(state.steps['dev-bump']!.status).toBe('failed');
  expect(state.hardStop?.step).toBe('dev-bump');
  expect(state.hardStop?.reason).toBe('dev-bump exited 1');
  expect(state.steps['traffic-restore']?.status).toBe('done');
  expect((await tickRelease(V, deps('live'))).done).toBe(false);
  expect(state.done).toBeFalsy();
  expect(readLedger(root, V).some(r => r.kind === 'finished')).toBe(false);
  expect(readLedger(root, V).filter(r => r.kind === 'hard-stop')).toMatchObject([
    { step: 'dev-bump', reason: 'dev-bump exited 1' },
  ]);
  expect(mail.filter(m => m.to === 'REL' && m.kind === 'request' && m.body.includes('dev-bump exited 1'))).toHaveLength(1);
  expect(mail.some(m => m.to === 'OP' && m.body.includes('dev-bump'))).toBe(true);
  expect(started).not.toContain('publish');
});

test('the live graph refuses a cut with an invalid public PWA import', async () => {
  const candidate = join(root, 'candidate');
  mkdirSync(candidate);
  const put = (path: string, text: string) => {
    const file = join(candidate, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: candidate, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  put('package.json', '{"name":"cut-fixture","version":"0.4.7-dev.0"}\n');
  put('server.json', '{"version":"0.4.7-dev.0"}\n');
  put('integrations/acp-registry/elanous/agent.json', '{"version":"0.4.7-dev.0"}\n');
  put('release/public-export.yaml', 'include: [apps/pwa/**, src/**]\nexclude: [src/hidden.ts]\n');
  put('src/hidden.ts', 'export const hidden = 1;\n');
  put('src/visible.ts', 'export const visible = 1;\n');
  const importLine = "import { hidden } from '../../../src/hidden';";
  const laterImports = "import '../../../src/visible.js';\n".repeat(256);
  put('apps/pwa/src/page.ts', `${importLine}\n${laterImports}`);
  mkdirSync(join(candidate, 'scripts'));
  symlinkSync(join(import.meta.dir, '../../scripts/ci-public-export-import-gate.ts'), join(candidate, 'scripts/ci-public-export-import-gate.ts'));
  put('scripts/release-loop/version-node.ts', 'console.log(JSON.stringify({ outcome: "ok" }));\n');
  execFileSync(process.execPath, ['install', '--lockfile-only'], { cwd: candidate, stdio: 'pipe' });
  git('add', '-A');
  git('commit', '-qm', 'candidate');
  git('remote', 'add', 'origin', candidate);

  const worktree = cutWorktree('0.4.7', { repo: candidate });
  const prepDir = join(root, 'release', 'prep');
  createRun(root, { version: '0.4.7', quick: true, clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir }, now);
  let cutOutput = '';
  const live: ExecDeps = {
    ...deps('live'),
    planOptions: { ...OPTS, repo: candidate },
    start: (step, cmd, logPath, rcPath) => {
      started.push(step.id);
      if (step.id !== 'cut') return 1;
      const result = spawnSync('sh', ['-c', cmd], { encoding: 'utf8' });
      cutOutput = result.stdout + result.stderr;
      writeFileSync(logPath, cutOutput);
      writeFileSync(rcPath, String(result.status ?? -1));
      return 1;
    },
  };
  at(CLOCK.cutAt);
  await tickRelease('0.4.7', live);
  const result = await tickRelease('0.4.7', live);
  expect(result.hardStop?.step).toBe('cut');
  const firstDiagnostic = cutOutput.indexOf(`apps/pwa/src/page.ts:1: ${importLine}`);
  expect(firstDiagnostic).toBeGreaterThanOrEqual(0);
  expect(Buffer.byteLength(cutOutput.slice(firstDiagnostic))).toBeGreaterThan(16_384);
  expect(result.hardStop?.reason).toContain(`apps/pwa/src/page.ts:1: ${importLine}`);
  expect(mail.some(message => message.body.includes('NO-GO') && message.body.includes(importLine))).toBe(true);
  expect(started).not.toContain('cut-push');
  expect(existsSync(join(root, 'release', 'cut.sha'))).toBe(false);
  expect(existsSync(worktree)).toBe(false);

  put('apps/pwa/src/page.ts', "export { visible } from '../../../src/visible';\n");
  git('commit', '-qam', 'fix imports');
  resumeFrom(root, '0.4.7', 'cut', 'REL', now);
  await tickRelease('0.4.7', live);
  await tickRelease('0.4.7', live);
  expect(loadRun(root, '0.4.7')?.steps.cut?.status).toBe('done');
  expect(existsSync(join(root, 'release', 'cut.sha'))).toBe(true);
  expect(started).toContain('cut-push');
});

test('notes waits for the recorded cut and blocks publication on failure', () => {
  const notes = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS)
    .find(step => step.id === 'notes');
  expect(notes?.needs).toEqual(['cut']);
  expect(notes?.hard).toBe(true);
});

test('a failed notes command stops publication and cards OP once', async () => {
  exits.notes = 1;
  await tickFor('live', 10 * 60);
  expect(started.filter(x => x === 'cut')).toHaveLength(1);
  expect(started).not.toContain('publish');
  expect(mail.filter(x => x.to === 'OP' && x.body.includes('notes exited 1'))).toHaveLength(1);
  expect(loadRun(root, V)!.hardStop?.step).toBe('notes');
});

test('failed active HQ rail blocks restart and update-all', async () => {
  exits.rail = 1;
  resumeFrom(root, V, 'rail', 'REL', now, OPTS, { markRest: true }); // the danger flag: jump straight to rail
  await tickFor('live', 10);
  expect(loadRun(root, V)!.hardStop?.step).toBe('rail');
  expect(started).toContain('rail');
  expect(started).not.toContain('els-restart');
  expect(started).not.toContain('update-all');
});

test('rollover follows actual cut, retries failure, and does not wait for publish', async () => {
  let calls = 0;
  const d = { ...deps('live'), rolloverAtCut: () => { calls++; if (calls === 1) throw Error('temporary'); return ['C']; } };
  await tickRelease(V, d);
  expect(calls).toBe(0);
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  await tickRelease(V, d);
  expect(calls).toBe(1);
  expect(loadRun(root, V)!.steps.publish!.status).not.toBe('done');
  await tickRelease(V, d);
  await tickRelease(V, d);
  expect(calls).toBe(2);
  expect(readLedger(root, V).filter(x => x.kind === 'cut-rollover')).toHaveLength(1);
});

test('rejects a missing required clock before creating a run', () => {
  for (const field of ['rehearsalAt', 'cutAt', 'publishAt'] as const) {
    const clock = { ...CLOCK, [field]: undefined } as unknown as typeof CLOCK;
    expect(() => createRun(root, { version: '0.3.37', quick: true, clock }, now, OPTS)).toThrow(`${field} must be an ISO time`);
    expect(loadRun(root, '0.3.37')).toBeNull();
  }
});

test('rejects unordered or equal required times without creating a run', () => {
  for (const clock of [
    { ...CLOCK, rehearsalAt: CLOCK.cutAt },
    { ...CLOCK, publishAt: CLOCK.cutAt },
    { ...CLOCK, rehearsalAt: CLOCK.publishAt },
  ]) {
    expect(() => createRun(root, { version: '0.3.37', quick: true, clock }, now, OPTS))
      .toThrow('expected rehearsalAt < cutAt < publishAt');
    expect(loadRun(root, '0.3.37')).toBeNull();
  }
});

test('creating an existing version preserves the original clock and state', () => {
  const existing = loadRun(root, V)!;
  const result = createRun(root, {
    version: V, quick: false,
    clock: { rehearsalAt: '2027-01-01T00:00:00Z', cutAt: '2027-01-01T01:00:00Z', publishAt: '2027-01-01T02:00:00Z' },
  }, new Date('2027-01-01T00:00:00Z'), OPTS);
  expect(result).toEqual(existing);
  expect(loadRun(root, V)).toEqual(existing);
  expect(readLedger(root, V).filter(event => event.kind === 'created')).toHaveLength(1);
});

test('retry recovers the creation record after interruption following state publication', () => {
  const existing = loadRun(root, V)!;
  // Model a crash after state.json was published but before the creation ledger append.
  const ledgerPath = join(root, 'release-graph', V, 'ledger.jsonl');
  rmSync(ledgerPath);
  // Another operation may have appended after the interrupted creator; recovery must preserve it.
  const later = { at: '2026-11-25T12:01:00.000Z', kind: 'recovery-test-marker' };
  appendFileSync(ledgerPath, `${JSON.stringify(later)}\n`);
  const result = createRun(root, { version: V, quick: true, clock: CLOCK }, now, OPTS);
  expect(result).toEqual(existing);
  const rows = readLedger(root, V);
  expect(rows.filter(event => event.kind === 'created')).toHaveLength(1);
  expect(rows).toContainEqual(later);
});

describe('plan', () => {
  test('parallel verification defers notes only on the early command', () => {
    const files = { notesFile: '/h/notes.md', prepDir: '/h/prep' };
    const old = releaseSteps('0.4.26', CLOCK, files, OPTS);
    const current = releaseSteps('0.4.27', CLOCK, files, OPTS);
    expect(old.find(s => s.id === 'verify')?.cmd).toContain('--docs-result');
    expect(old.find(s => s.id === 'verify')?.cmd).not.toContain('--defer-notes-check');
    expect(current.find(s => s.id === 'verify')?.cmd).toContain('--defer-notes-check');
    expect(current.find(s => s.id === 'verify')?.cmd).not.toContain('--docs-result');
    expect(current.find(s => s.id === 'verify-notes')?.cmd).toContain('--docs-result');
    expect(current.find(s => s.id === 'verify-notes')?.cmd).not.toContain('--defer-notes-check');
  });
  test('verification retains historical layout before the parallel desktop policy', () => {
    const files = { notesFile: '/h/notes.md', prepDir: '/h/prep' };
    const old = releaseSteps('0.4.26', CLOCK, files, OPTS);
    const current = releaseSteps('0.4.27', CLOCK, files, OPTS);
    expect(old.find(s => s.id === 'verify')?.needs).toEqual(['publish', 'docs']);
    expect(old.some(s => s.id === 'verify-notes')).toBe(false);
    expect(current.find(s => s.id === 'verify')?.needs).toEqual(['publish']);
    expect(current.find(s => s.id === 'verify-notes')?.needs).toEqual(['verify', 'docs']);
  });
  test('release pregate waits for the pushed cut and runs a focused light gate with --release-ref', () => {
    const gate = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS).find(s => s.id === 'pregate')!;
    expect(gate.needs).toEqual(['cut-push']);
    expect(gate.cmd).toStartWith('cd /r/.claude/wt/release-0.3.36 && python3 ');
    expect(gate.cmd).toContain('--light --focused test/rules-contract.test.ts');
    expect(gate.cmd).toContain('refs/heads/release/0.3.36');
  });
  test('spot release worker sends a missing branch and rejects a different release commit', () => {
    const result = spawnSync('python3', ['-m', 'unittest', 'seat-state.RES.tools.test_pregate_send_head.SendHead.test_rehearsal_launcher_sends_cut_and_exposes_stages_and_mismatch'], { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000 });
    expect(result.status, result.stderr).toBe(0);
  }, 60_000);
  test('quick path = the 21 golden steps + the board flip + notes-land; the full path adds the hard rehearsal and telemetry', () => {
    expect(stepsFor(loadRun(root, V)!, OPTS).map(s => s.id)).toEqual(['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild',
      'prepare', 'rehearsal', 'go', 'notes-public', 'publish', 'board-flip', 'npm', 'verify', 'notes-land', 'docs', 'rail', 'els-restart', 'update-all', 'dev-bump', 'traffic-restore']);
    const full = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS);
    expect(full.filter(s => !s.quick).map(s => s.id)).toEqual(['rehearsal-hard', 'telemetry']);
  });

  test('hard-stops on build, publish, and rail failure; update-all waits for the els restart', () => {
    const steps = stepsFor(loadRun(root, V)!, OPTS);
    expect(steps.filter(s => s.hard).map(s => s.id)).toEqual(['notes', 'cut', 'prepare', 'publish', 'npm', 'rail', 'dev-bump']);
    expect(steps.find(s => s.id === 'update-all')!.needs).toEqual(['els-restart']);
    expect(steps.find(s => s.id === 'publish')!.needs).toEqual(['prepare', 'go', 'notes-public']);
    expect(steps.filter(s => s.always).map(s => s.id)).toEqual(['traffic-restore']);
  });

  test('npm step: missing or empty token file fails fast and never runs npm publish', () => {
    const dir = mkdtempSync(join(tmpdir(), 'npm-tok-'));
    try {
      const bin = join(dir, 'bin'); mkdirSync(bin);
      const calls = join(dir, 'calls.txt');
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$1" >> ${calls}\n[ "$1" = view ] && exit 1\nexit 0\n`, { mode: 0o755 });
      for (const [name, content] of [['missing', null], ['empty', '\n'], ['ok', 'tok123\n']] as const) {
        const tok = join(dir, `tok-${name}`);
        if (typeof content === 'string') writeFileSync(tok, content as string);
        writeFileSync(calls, '');
        const cmd = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, { ...OPTS, npmTokenFile: tok } as typeof OPTS).find(s => s.id === 'npm')!.cmd;
        const r = Bun.spawnSync(['sh', '-c', cmd ?? 'exit 99'], { env: { PATH: `${bin}:/usr/bin:/bin` } });
        const seen = readFileSync(calls, 'utf8');
        if (name === 'ok') { expect(r.exitCode).toBe(0); expect(seen).toBe('view\npublish\n'); continue; }
        expect(r.exitCode).toBe(1);
        expect(seen).toBe('view\n');
        expect(r.stderr.toString()).toContain('npm: token file missing or empty');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // RELEASE-GRAPH-TAIL-STEPS-FIX (대표 12-02 0.4.4 = Linux cloud HQ gcp1): hosts are config values, the OS picks the service manager.
  test('pregate plan uses an admitted preference or falls back to the first world fact host', () => {
    const files = { notesFile: '/h/notes.md', prepDir: '/h/prep' };
    const hostOptions = { ...OPTS, pregateHosts: ['msb1', 'gcp3'] };
    const gate = releaseSteps(V, CLOCK, files, hostOptions).find(s => s.id === 'pregate')!;
    expect(gate.host).toBe('msb1');
    expect(gate.cmd).toContain('pregate.py --light ');
    const explicit = releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHost: 'gcp3' }).find(s => s.id === 'pregate')!;
    expect(explicit.host).toBe('gcp3');
    expect(explicit.cmd).not.toContain('--host');
    expect(explicit.pregateFallbackFrom).toBeUndefined();
    const unavailable = 'sim-unavailable-gate';
    const fallback = releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHost: unavailable }).find(s => s.id === 'pregate')!;
    expect(fallback).toMatchObject({ host: gate.host, cmd: gate.cmd, pregateFallbackFrom: unavailable });
    // RELEASE-PLAN-NO-THROW: no pregate host = the advisory step fails loudly (soft-fail card), never a throw of the whole plan
    const none = releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHosts: [] }).find(s => s.id === 'pregate')!;
    expect(none).toMatchObject({ host: 'none', hard: false });
    expect(none.cmd).toContain('hosts.pregate has no available hosts');
    expect(none.cmd).toContain('exit 1');
  });

  test('tail hosts follow release.graph config (cloud HQ: gcp3 pregate · local docs · cloud rail)', () => {
    const railFacts = resolveFacts({ policy: null, actors: [{
      id: 'host:fixture-worker', kind: 'host', host: 'fixture-worker', declaredState: 'live', state: 'live', reason: null,
      meta: { roles: ['hand'], health: 'healthy', registryHealth: 'ready' },
    }] });
    const cloud = { ...OPTS, railFacts, pregateHost: 'gcp3', pagesHost: 'local', railHqHost: 'gcp3', railHosts: 'local fixture-worker gcp3' };
    const byId = new Map(releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, cloud).map(s => [s.id, s.cmd]));
    expect(byId.get('pregate')).toContain('pregate.py --light ');
    expect(byId.get('pregate')).not.toContain('minim5');
    expect(byId.get('rail')).toBe("elanous loop trigger emit rail.now --data actor=REL caller=release-graph-exec 'why=release-graph-exec: L-8 after publishing 0.3.36' 'hosts=gcp3 local fixture-worker' --json");
    expect(byId.get('docs')).toContain(' && bun website/scripts/deploy-pages.ts --yes; rc=$?; ');
    expect(byId.get('docs')).not.toContain('--remote');
    const remote = new Map(releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, { ...OPTS, pagesHost: 'aws2' }).map(s => [s.id, s.cmd]));
    expect(remote.get('docs')).toContain(' && bun website/scripts/deploy-pages.ts --remote aws2 --yes; rc=$?; ');
  });

  test('els-restart: Darwin → launchctl kickstart · Linux → systemctl --user · other OS fails', () => {
    const cmd = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS).find(s => s.id === 'els-restart')!.cmd!;
    const dir = mkdtempSync(join(tmpdir(), 'rg-els-restart-'));
    try {
      const bin = join(dir, 'bin'); mkdirSync(bin);
      const calls = join(dir, 'calls');
      for (const tool of ['launchctl', 'systemctl']) {
        writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> ${calls}\n`, { mode: 0o755 });
      }
      for (const [os, want, rc] of [['Darwin', 'launchctl kickstart -k gui/501/dev.elanous.els\n', 0], ['Linux', 'systemctl --user restart dev.elanous.els.service\n', 0], ['FreeBSD', '', 1]] as const) {
        writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`, { mode: 0o755 });
        writeFileSync(calls, '');
        const r = Bun.spawnSync(['sh', '-c', cmd], { env: { PATH: `${bin}:/usr/bin:/bin` } });
        expect(r.exitCode).toBe(rc);
        expect(readFileSync(calls, 'utf8')).toBe(want);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('commands are the golden ledger lines', () => {
    const byId = new Map(stepsFor(loadRun(root, V)!, OPTS).map(s => [s.id, s.cmd]));
    expect(byId.get('prepare')).toBe('cd /r/.claude/wt/release-0.3.36 && bun scripts/release-loop/prepare-remote.ts --version 0.3.36 --cut $(cat /h/cut.sha) --out /h/prep && cd /r/.claude/wt/release-0.3.36 && env ELANOUS_RELEASE_PREPARED_DIR=/h/prep bun bin/elanous.mjs --config-dir /i release critpath --version 0.3.36 --cut-commit $(cat /h/cut.sha) --notes-file /h/notes.md --dry-run');
    expect(byId.get('publish')).toBe('cd /r/.claude/wt/release-0.3.36 && bun bin/elanous.mjs --config-dir /i release publish --dir /h/prep --notes-file /h/notes.public.md --yes');
    const npmCmd = byId.get('npm') ?? '';
    expect(npmCmd.startsWith('npm view elanous@0.3.36 version | grep -qx 0.3.36 || ')).toBe(true);
    expect(npmCmd).toContain('NPM_CONFIG_USERCONFIG=$T/npmrc npm publish /h/prep/dist/elanous.tgz --ignore-scripts --access public --loglevel warn');
    expect(npmCmd).toContain("/secrets/npm-token");
    expect(npmCmd).toContain('rm -rf "$T"');
    expect(byId.get('cut-push')).toBe('cd /r/.claude/wt/release-0.3.36 && git push -q origin HEAD:refs/heads/release/0.3.36');
    expect(byId.get('els-restart')).toBe('case "$(uname -s)" in Darwin) launchctl kickstart -k gui/501/dev.elanous.els ;; Linux) systemctl --user restart dev.elanous.els.service ;; *) echo "els-restart: unsupported OS $(uname -s)" >&2; exit 1 ;; esac');
    expect(byId.get('rail')).toBe("elanous loop trigger emit rail.now --data actor=REL caller=release-graph-exec 'why=release-graph-exec: L-8 after publishing 0.3.36' hosts=local --json");
    expect(byId.get('traffic-restore')).toBe('if [ -d /r/.claude/wt/release-0.3.36 ]; then cd /r/.claude/wt/release-0.3.36 && bun scripts/release-loop/traffic-node.ts traffic-prep --version 0.3.36 --restore; else elanous release traffic-prep --version 0.3.36 --restore; fi');
    expect(byId.get('update-all')).toBe('(cd /hq/seats/OP 2>/dev/null || cd "$HOME") && ELANOUS_TRACK=OP els update-all');
    expect(byId.get('docs')).toBe(`cd /r && ${FETCH_MAIN}` + ' && rm -rf /h/docs-main && git worktree prune && git worktree add -f --detach /h/docs-main origin/main && cd /h/docs-main && bun install --frozen-lockfile >/dev/null && bun website/scripts/deploy-pages.ts --remote minim5 --yes; rc=$?; has_src=false; [ -f /h/docs-main/release/public/docs/releases/0.3.36.md ] && has_src=true; has_page=false; grep -Fq \'"releases/0.3.36"\' /h/docs-main/website/pages.json 2>/dev/null && has_page=true; mkdir -p /h && printf \'{"version":%s,"pagesHost":%s,"rc":%d,"notesSourcePresent":%s,"pagesRegistered":%s}\\n\' \'"0.3.36"\' \'"minim5"\' "$rc" "$has_src" "$has_page" > /h/docs-result.json; cd /r && git worktree remove --force /h/docs-main; if [ "$rc" = 0 ] && { [ "$has_src" != true ] || [ "$has_page" != true ]; }; then echo \'docs: release/public/docs/releases/0.3.36.md or its website/pages.json entry is not on origin/main — the deploy published no 0.3.36 notes page (RELEASE-DOCS-ZERO-CHANGE)\' >&2; rc=3; fi; exit $rc');
    // RELEASE-DOCS-ZERO-CHANGE: the shipped public notes go to main through one release-docs/<v> PR before the deploy
    expect(byId.get('notes-land')).toBe("cd /r && bun /r/.claude/wt/release-0.3.36/scripts/release-loop/notes-land.ts --version 0.3.36 --notes /h/notes.public.md --repo /r --wait-min 60");
    expect(byId.get('verify')).toBe('cd /r/.claude/wt/release-0.3.36 && bun bin/elanous.mjs --config-dir /i release verify --version 0.3.36 --public-repo ElanvitalAI/elanous --docs-result /h/docs-result.json');
    expect(stepsFor(loadRun(root, V)!, OPTS).find(s => s.id === 'verify')!.needs).toEqual(['publish', 'docs']);
    expect(byId.get('pregate')).toContain('pregate.py --light ');
    expect(byId.get('go')).toBe(null);
    expect(byId.get('board-flip')).toBe(null); // in-process (CURRENT-RELEASE-ONE-SOURCE), needs only publish
    expect(stepsFor(loadRun(root, V)!, OPTS).find(s => s.id === 'board-flip')!.needs).toEqual(['publish']);
  });

  test('RELEASE-TAIL-VERIFY-NOTES: docs step receipt writer emits parseable docs-result.json for local and remote pagesHost', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rg-docs-receipt-'));
    try {
      const dw = join(tmp, 'docs-main');
      mkdirSync(join(dw, 'website'), { recursive: true });
      writeFileSync(join(dw, 'website', 'pages.json'), JSON.stringify({ pages: [{ id: 'releases/0.4.3' }] }));
      const outPath = join(tmp, 'docs-result.json');
      const snippet = `rc=0; has_src=false; [ -f ${dw}/release/public/docs/releases/0.4.4.md ] && has_src=true; has_page=false; grep -Fq '"releases/0.4.4"' ${dw}/website/pages.json 2>/dev/null && has_page=true; printf '{"version":%s,"pagesHost":%s,"rc":%d,"notesSourcePresent":%s,"pagesRegistered":%s}\\n' '"0.4.4"' '"local"' "$rc" "$has_src" "$has_page" > ${outPath}`;
      expect(Bun.spawnSync(['sh', '-c', snippet]).exitCode).toBe(0);
      expect(readVerifyDocsResult(outPath)).toEqual({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      });

      mkdirSync(join(dw, 'release', 'public', 'docs', 'releases'), { recursive: true });
      writeFileSync(join(dw, 'release', 'public', 'docs', 'releases', '0.4.4.md'), '# 0.4.4\n');
      writeFileSync(join(dw, 'website', 'pages.json'), JSON.stringify({ pages: [{ id: 'releases/0.4.4' }] }));
      expect(Bun.spawnSync(['sh', '-c', snippet]).exitCode).toBe(0);
      expect(readVerifyDocsResult(outPath)).toEqual({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: true, pagesRegistered: true,
      });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  test('the public note begins with its version, whatever the note began with (0.4.27: «# Next»)', () => {
    const notesFile = join(root, 'final.md');
    const run = (text: string) => {
      writeFileSync(notesFile, text);
      const { clock, prepDir } = loadRun(root, V)!;
      const step = releaseSteps(V, clock, { notesFile, prepDir }, OPTS).find(s => s.id === 'notes-public')!;
      return { ...spawnSync('sh', ['-c', step.cmd!], { encoding: 'utf8' }), note: readFileSync(join(root, 'final.public.md'), 'utf8') };
    };
    const next = run('# Next\n\n## Fix\n\n- Chat keeps its place. (#12345)\n');
    expect([next.status, next.note]).toEqual([0, `# Elanous ${V}\n\n## Fix\n\n- Chat keeps its place.\n`]);
    expect(run('## Fix\n\n- One thing.\n').note).toBe(`# Elanous ${V}\n\n## Fix\n\n- One thing.\n`);
  });

  test('critical path with the measured warm durations', () => {
    const cp = criticalPath(stepsFor(loadRun(root, V)!, OPTS));
    // RELEASE-DOCS-ZERO-CHANGE: the notes PR's wait for main (20 min expected) is now the long pole after publish
    expect(cp.path).toEqual(['cut', 'notes', 'prepare', 'publish', 'notes-land', 'docs', 'verify']); // notes and cut-push tie
    expect(cp.minutes).toBe(42);
    expect(cp.serialMinutes).toBe(110);
  });

  test('mode is live only for the configured version', () => {
    expect(configuredMode('0.3.37', { release: { graph: { mode: 'live', version: '0.3.37' } } })).toBe('live');
    expect(configuredMode('0.3.36', { release: { graph: { mode: 'live', version: '0.3.37' } } })).toBe('shadow');
    expect(configuredMode('0.3.37', { release: { graph: { mode: 'live' } } })).toBe('shadow');
    expect(configuredMode('0.3.37', null)).toBe('shadow');
  });
});

describe('shadow', () => {
  test('walks every step once on clocks, executes nothing, posts nothing', async () => {
    await tickFor('shadow', 12 * 60, 2);
    const rows = readLedger(root, V);
    const would = rows.filter(r => r.kind === 'would-run').map(r => r.step);
    expect(would.length).toBe(22); // 23 − the go gate (board-flip would-runs: a shadow publish never flips)
    expect(new Set(would).size).toBe(22);
    expect(started).toEqual([]);
    expect(mail).toEqual([]);
    const wr = (id: string) => Date.parse(String(rows.find(r => r.kind === 'would-run' && r.step === id)!.at));
    expect(wr('cli-fresh')).toBe(Date.parse('2026-11-25T19:02:00.000Z')); // after cut: checked in the cut worktree (repo.git is bare)
    expect(wr('cut')).toBe(Date.parse('2026-11-25T19:00:00.000Z'));
    expect(wr('publish')).toBe(Date.parse('2026-11-25T21:00:00.000Z'));
    expect(wr('update-all')).toBeGreaterThan(wr('els-restart'));
    expect(loadRun(root, V)!.done).toBe(true);
  });

  test('REL actual is auto-detected and shown next to the graph time', async () => {
    at('2026-11-25T19:00:00.000Z');
    await tickRelease(V, deps('shadow'));
    detected.cut = { at: '2026-11-25T19:04:00.000Z', evidence: 'release/0.3.36=abc' };
    advance(4);
    await tickRelease(V, deps('shadow'));
    const row = compareTable(loadRun(root, V)!).find(r => r.step === 'cut')!;
    expect(row.relActual).toBe('2026-11-25T19:04:00.000Z');
    expect(row.graphAt).toBe('2026-11-25T19:00:00.000Z');
    expect(row.deltaMin).toBe(4);
    expect(row.by).toBe('REL(detected)');
  });
});

describe('live', () => {
  test('golden path: every step once, publish once, no cards, no wakes', async () => {
    await tickFor('live', 10 * 60);
    expect(started.length).toBe(21);
    expect(started.filter(s => s === 'publish')).toEqual(['publish']);
    const s = loadRun(root, V)!;
    expect(s.done).toBe(true);
    expect(s.hardStop).toBe(null);
    expect(mail).toEqual([]);
  });

  test('advisory: rehearsal exits 1 → warning + card, publish still runs', async () => {
    exits.rehearsal = 1;
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop).toBe(null);
    expect(s.steps.rehearsal!.by).toBe('graph(soft-fail)');
    expect(started).toContain('publish');
    expect(mail.filter(m => m.to === 'OP' && m.body.startsWith('[release graph warning · 0.3.36] rehearsal exited 1')).length).toBe(1);
  });

  test('missing OP poll row (unverified approval) → card on go, publish still runs', async () => {
    pollRows = [];
    await tickFor('live', 10 * 60);
    expect(loadRun(root, V)!.steps.go!.warnings!.length).toBe(1);
    expect(started).toContain('publish');
  });

  test('hard stop: prepare exits 1 → REL wake + OP card, publish never runs, traffic-restore still runs; resume continues', async () => {
    exits.prepare = 1;
    // Advance the same virtual window in larger increments; every tick still exercises the real executor.
    await tickFor('live', 10 * 60, 5);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('prepare');
    expect(s.hardStop!.reason).toBe('prepare exited 1');
    expect(started).not.toContain('publish');
    expect(started).toContain('traffic-restore');
    expect(mail.filter(m => m.to === 'REL').length).toBe(1);
    expect(mail.filter(m => m.to === 'OP' && m.body.startsWith('[release graph NO-GO')).length).toBe(1);
    delete exits.prepare;
    resumeFrom(root, V, 'prepare', 'REL', now, OPTS);
    await tickFor('live', 4 * 60, 5);
    expect(loadRun(root, V)!.done).toBe(true);
    expect(started.filter(x => x === 'prepare').length).toBe(2);
    expect(started.filter(x => x === 'cut').length).toBe(1);
    expect(started.filter(x => x === 'publish').length).toBe(1);
  });

  test('RELEASE-DEV-BUMP-AFTER-TAG: a resume re-runs a not-done dev-bump (never marks it done) · a dev-bump skip needs its PR', async () => {
    exits['dev-bump'] = 1;
    await tickFor('live', 10 * 60);
    expect(loadRun(root, V)!.hardStop?.step).toBe('dev-bump');
    expect(() => skipStep(root, V, 'dev-bump', 'OP', 'main precondition false; post-cut bump', now, OPTS)).toThrow(/needs the PR/);
    delete exits['dev-bump'];
    // 0.4.5: a resume from an unrelated step used to mark the failed dev-bump done (markedDone) — the bump never landed.
    const resumed = resumeFrom(root, V, 'traffic-restore', 'OP', now, OPTS);
    expect(resumed.steps['dev-bump']!.status).toBe('pending');
    await tickFor('live', 4 * 60);
    expect(loadRun(root, V)!.steps['dev-bump']!.status).toBe('done');
    expect(started.filter(x => x === 'dev-bump').length).toBe(2);
    // with the carrying PR named, a skip is still surgery-allowed
    expect(() => skipStep(root, V, 'dev-bump', 'OP', 'carried by #43600', now, OPTS)).not.toThrow();
  }, 30_000);

  test('security-4 marker written by a step stops the run at that step', async () => {
    security.add('roster');
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('roster');
    expect(s.hardStop!.reason).toBe('security-4 finding surfaced by roster');
    expect(started).not.toContain('publish');
  });

  test('nogo --security stops; resume clears it', async () => {
    noGoWith(root, V, 'JUD', 'token in bundle', now, 'secret');
    await tickFor('live', 10 * 60);
    expect(started).toEqual(['traffic-restore']);
    expect(loadRun(root, V)!.hardStop!.reason).toBe('security-4 secret: token in bundle');
    resumeFrom(root, V, 'cli-fresh', 'OP', now, OPTS);
    expect(loadRun(root, V)!.hardStop).toBe(null);
  });

  test('explicit NO-GO in the poll ledger stops at go', async () => {
    pollRows = [op('NO-GO')];
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('go');
    expect(started).not.toContain('publish');
  });

  test('stall: an active step with no output for 15 min wakes REL once, stamped start + 15', async () => {
    hang.add('update-all');
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    const stall = readLedger(root, V).filter(r => r.kind === 'wake');
    expect(stall.length).toBe(1);
    expect(stall[0]!.step).toBe('update-all');
    expect(Date.parse(String(stall[0]!.stallAt)) - Date.parse(s.steps['update-all']!.startedAt!)).toBe(15 * 60_000);
    expect(mail.filter(m => m.to === 'REL' && m.body.startsWith('[release graph STALL · 0.3.36] update-all:running')).length).toBe(1);
  });

  test('a long step that keeps printing output is not a stall', async () => {
    hang.add('docs');
    for (let m = 0; m < 10 * 60; m += 1) {
      for (const p of procs.values()) if (p.step === 'docs') appendFileSync(p.logPath, `${m}\n`);
      await tickRelease(V, deps('live')); advance(1);
    }
    expect(readLedger(root, V).filter(r => r.kind === 'wake')).toEqual([]);
  });

  test('manual parity: a publish REL already did is detected and never re-run', async () => {
    detected.publish = { at: '2026-11-25T21:01:00.000Z', evidence: 'GH v0.3.36 published' };
    await tickFor('live', 10 * 60);
    expect(started).not.toContain('publish');
    expect(started).toContain('npm');
    expect(loadRun(root, V)!.steps.publish!.by).toBe('REL(detected)');
  });

  test('mark by phase: REL marks L-4 by hand, the graph continues downstream', async () => {
    at('2026-11-25T19:00:00.000Z');
    markDone(root, V, 'L-4', 'REL', 'receipt QP-01', now, OPTS);
    await tickFor('live', 3 * 60);
    expect(started).not.toContain('prepare');
    expect(started).not.toContain('rehearsal');
    expect(started).toContain('publish');
    expect(readLedger(root, V).filter(r => r.kind === 'marked').map(r => r.step)).toEqual(['prepare', 'rehearsal', 'notes-public']);
  });

  test('resume --resume-mark-rest from rail: only rail and its descendants run (⊕ the never-run dev-bump · RELEASE-DEV-BUMP-AFTER-TAG)', async () => {
    resumeFrom(root, V, 'rail', 'REL', now, OPTS, { markRest: true });
    await tickFor('live', 10 * 60);
    expect([...started].sort()).toEqual(['dev-bump', 'els-restart', 'rail', 'update-all']);
  });

  test('mark refuses without --ref', () => {
    expect(() => markDone(root, V, 'cut', 'REL', '', now, OPTS)).toThrow('--by and --ref are required');
  });

  test('a finished shadow run still records REL actual on later ticks', async () => {
    await tickFor('shadow', 12 * 60, 2);
    expect(loadRun(root, V)!.done).toBe(true);
    detected.rail = { at: '2026-11-26T00:30:00.000Z', evidence: 'REL mail #9: rail done' };
    await tickRelease(V, deps('shadow'));
    const row = compareTable(loadRun(root, V)!).find(r => r.step === 'rail')!;
    expect(row.relActual).toBe('2026-11-26T00:30:00.000Z');
  });

  test('a concurrent tick (lock held) does nothing', async () => {
    at('2026-11-25T19:00:00.000Z');
    writeFileSync(join(root, 'release-graph', V, 'tick.lock'), `1 ${Date.now()}\n`);
    const r = await tickRelease(V, deps('live'));
    expect(r.events).toEqual([]);
    expect(started).toEqual([]);
  });
});

test('ledger is jsonl with one created row', () => {
  const first = readFileSync(join(root, 'release-graph', V, 'ledger.jsonl'), 'utf8').split('\n')[0]!;
  expect(JSON.parse(first).kind).toBe('created');
});

describe('rehearsal = the dry-run subset of the same DAG', () => {
  const RK = '0.3.36-rehearsal';
  const tickR = async (minutes: number) => { for (let m = 0; m < minutes; m += 1) { await tickRelease(RK, deps('live')); advance(1); } };

  test('12 steps, none hard, nothing after the dry-runs; rehearsal ref and its own instance root', () => {
    const r = createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    expect(rehearsalKey(V)).toBe(RK);
    const steps = stepsFor(r, OPTS);
    expect(steps.map(s => s.id)).toEqual(['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild', 'prepare', 'rehearsal', 'notes-public', 'mac-sign-check']);
    expect(steps.filter(s => s.hard)).toEqual([]);
    const byId = new Map(steps.map(s => [s.id, s.cmd!]));
    expect(byId.get('pregate')).toContain('refs/heads/rehearsal/0.3.36-');
    expect(byId.get('mac-sign-check')).toBe('cd /r/.claude/wt/release-0.3.36-rehearsal && bun scripts/release-loop/desktop-mac-sign-check.ts');
    expect(byId.get('pregate')).not.toContain('refs/heads/release/0.3.36');
    expect(byId.get('cut-push')).toContain('git push -q origin HEAD:refs/heads/rehearsal/0.3.36-$(cut -c1-12 ');
    expect(byId.get('cut')!.startsWith('(git -C /r worktree remove --force /r/.claude/wt/release-0.3.36-rehearsal 2>/dev/null; true) && cd /r && ' + FETCH_MAIN + ' && git worktree add --detach /r/.claude/wt/release-0.3.36-rehearsal origin/main')).toBe(true);
    expect(byId.get('prepare')).toContain('--dry-run');
    expect(byId.get('prepare')).toContain('/rehearsal/instance release critpath --version 0.3.36');
    for (const cmd of byId.values()) expect(cmd).not.toContain('release publish');
  });

  test('live: fires at rehearsalAt, runs once, writes an ok receipt', async () => {
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    await tickR(60);
    expect(started).toEqual([]); // 12:00–13:00: before rehearsalAt
    await tickR(60);
    expect(started.length).toBe(12);
    const r = loadRun(root, RK)!;
    expect(r.done).toBe(true);
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8')) as { ok: boolean; kind: string; steps: unknown[] };
    expect(receipt.kind).toBe('rehearsal');
    expect(receipt.ok).toBe(true);
    expect(receipt.steps.length).toBe(12);
  });

  test('the Mac signing check runs from the rehearsal tick; a refusal reddens the receipt and stops nothing', async () => {
    exits['mac-sign-check'] = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    const baseDeps = deps('live');
    const withReceiptDeps: ExecDeps = {
      ...baseDeps,
      start: (step, cmd, logPath, rcPath, secPath) => {
        if (step.id === 'mac-sign-check') {
          writeFileSync(join(dirname(rcPath), 'mac-sign-check.receipt.json'), JSON.stringify({
            nodeId: 'mac-sign-check',
            outcome: 'fail',
            causeKind: 'mac-signing',
            cause: 'identity present but not valid for codesigning (CSSMERR_TP_NOT_TRUSTED)',
          }));
        }
        return baseDeps.start(step, cmd, logPath, rcPath, secPath);
      },
    };
    for (let m = 0; m < 60; m += 1) { await tickRelease(RK, withReceiptDeps); advance(1); }
    const r = loadRun(root, RK)!;
    expect([r.hardStop, r.done]).toEqual([null, true]);
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8')) as {
      ok: boolean;
      steps: { step: string; exit: number | null; warnings: string[] }[];
    };
    expect(receipt.ok).toBe(false);
    const macRow = receipt.steps.find(s => s.step === 'mac-sign-check');
    expect(macRow?.exit).toBe(1);
    expect(macRow?.warnings.some(w => w.includes('CSSMERR_TP_NOT_TRUSTED'))).toBe(true);
    expect(receipt.steps.filter(s => s.exit !== 0).map(s => s.step)).toEqual(['mac-sign-check']);
    expect(stepsFor(loadRun(root, V)!, OPTS).map(s => s.id)).not.toContain('mac-sign-check');
  });

  test('a failing prepare in the rehearsal never stops it; the receipt says ok=false', async () => {
    exits.prepare = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    await tickR(60);
    const r = loadRun(root, RK)!;
    expect(r.hardStop).toBe(null);
    expect(r.done).toBe(true);
    expect(started).toContain('notes-public');
    expect((JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8')) as { ok: boolean }).ok).toBe(false);
  });

  test('a clean rehearsal does not send a blocked-cut notice', async () => {
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    await tickR(20);
    expect(mail.some(m => m.to === 'REL' && m.body.includes('real cut will be blocked'))).toBe(false);
  });

  test('REHEARSAL-CALL-IS-TOLD-AGAIN: refused owner notice retries on later tick with step log error line and never duplicates', async () => {
    exits.prepare = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    const base = deps('live');
    let postAttempts = 0;
    const d: ExecDeps = {
      ...base,
      start: (step, cmd, logPath, rcPath, secPath) => {
        const pid = base.start(step, cmd, logPath, rcPath, secPath);
        if (step.id === 'prepare') {
          writeFileSync(logPath, 'start prepare\nERROR: synthetic prepare failure cause\ntrailing info\n');
        }
        return pid;
      },
      post: (to, kind, body) => {
        if (to === 'REL' && body.includes('real cut will be blocked')) {
          postAttempts += 1;
          if (postAttempts === 1) throw new Error('mail store refused');
        }
        return base.post(to, kind, body);
      },
    };
    at('2026-11-25T13:00:00.000Z');
    for (let m = 0; m < 20 && !loadRun(root, RK)?.done; m += 1) {
      await tickRelease(RK, d);
      advance(1);
    }
    expect(loadRun(root, RK)?.done).toBe(true);
    expect(mail.filter(m => m.to === 'REL' && m.body.includes('real cut will be blocked')).length).toBe(0);
    expect(readLedger(root, RK).some(e => e.kind === 'wake-failed' && e.step === 'prepare')).toBe(true);

    // Next tick delivers the pending notice with the step log error line.
    await tickRelease(RK, d);
    const relNotices = mail.filter(m => m.to === 'REL' && m.body.includes('real cut will be blocked'));
    expect(relNotices.length).toBe(1);
    expect(relNotices[0]!.body).toContain('ERROR: synthetic prepare failure cause');

    // Subsequent tick must not duplicate.
    advance(1);
    await tickRelease(RK, d);
    expect(mail.filter(m => m.to === 'REL' && m.body.includes('real cut will be blocked')).length).toBe(1);
    expect(hasPendingRehearsalNotices(root, RK)).toBe(false);
  });

  test('crash after wake before clearing pending rehearsal notice file recovers without duplicate notice', async () => {
    exits.prepare = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    const base = deps('live');
    let postAttempts = 0;
    const d: ExecDeps = {
      ...base,
      post: (to, kind, body) => {
        if (to === 'REL' && body.includes('real cut will be blocked')) {
          postAttempts += 1;
          if (postAttempts === 1) throw new Error('mail store refused');
        }
        return base.post(to, kind, body);
      },
    };
    at('2026-11-25T13:00:00.000Z');
    for (let m = 0; m < 20 && !loadRun(root, RK)?.done; m += 1) {
      await tickRelease(RK, d);
      advance(1);
    }
    expect(hasPendingRehearsalNotices(root, RK)).toBe(true);
    const noticePath = join(runDir(root, RK), 'pending-rehearsal-notices.json');
    const savedNotices = readFileSync(noticePath, 'utf8');
    // Deliver once, then restore the pending file to simulate a crash between wake() and cleanup.
    await tickRelease(RK, d);
    expect(mail.filter(m => m.to === 'REL' && m.body.includes('real cut will be blocked')).length).toBe(1);
    expect(hasPendingRehearsalNotices(root, RK)).toBe(false);
    writeFileSync(noticePath, savedNotices);
    expect(hasPendingRehearsalNotices(root, RK)).toBe(true);

    // Next tick sees the post-finished wake in ledger, sends no duplicate, and removes the stale pending file.
    await tickRelease(RK, d);
    expect(mail.filter(m => m.to === 'REL' && m.body.includes('real cut will be blocked')).length).toBe(1);
    expect(hasPendingRehearsalNotices(root, RK)).toBe(false);
  });

  test('rehearsalStepErrorLine picks error line or falls back to last non-empty line, and caps length', () => {
    expect(rehearsalStepErrorLine('')).toBeUndefined();
    expect(rehearsalStepErrorLine('\n  \n')).toBeUndefined();
    expect(rehearsalStepErrorLine('line 1\nFATAL: bad cert\ncleanup\n')).toBe('FATAL: bad cert');
    expect(rehearsalStepErrorLine('line 1\nsomething happened\n')).toBe('something happened');
    const longLine = `error: ${'x'.repeat(350)}`;
    expect(rehearsalStepErrorLine(longLine)?.length).toBe(300);
  });

  test('remeasure restarts the rehearsal from cut and prepare, survives a repeated request, and rejects a request at the cut', async () => {
    exits['mac-sign-check'] = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    await tickR(20);
    expect(mail.some(m => m.to === 'REL' && m.body.includes('mac-sign-check') && m.body.includes('real cut will be blocked'))).toBe(true);
    started = [];
    exits['mac-sign-check'] = 0;
    const d = deps('live');
    await tickRelease(RK, d, 'mac-sign-check');
    expect(JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8')).productFailures).toEqual(['mac-sign-check']);
    await tickRelease(RK, d, 'mac-sign-check');
    for (let n = 0; n < 20 && !loadRun(root, RK)?.done; n++) { advance(1); await tickRelease(RK, d); }
    expect(started).toContain('cut');
    expect(started).toContain('prepare');
    expect(started).toContain('mac-sign-check');
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8'));
    expect(receipt.productFailures).toEqual([]);
    expect(receipt.steps.find((s: { step: string }) => s.step === 'mac-sign-check').exit).toBe(0);
    await expect(tickRelease(RK, d, 'mac-sign-check')).rejects.toThrow('not a product failure');
    at(CLOCK.cutAt);
    await expect(tickRelease(RK, d, 'mac-sign-check')).rejects.toThrow('future cut');
  });

  test('REMEASURE-RUNS-PREPARE-AGAIN: official remeasure with an old release.json runs prepare on the new commit and clears old receipt results', async () => {
    const oldSha = '1111111111111111111111111111111111111111';
    const newSha = '2222222222222222222222222222222222222222';
    let currentSha = oldSha;
    exits.rehearsal = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    const runState = loadRun(root, RK)!;
    const home = dirname(runState.prepDir);
    const base = deps('live');
    const d: ExecDeps = {
      ...base,
      detect: defaultDetect({ seatState: join(root, 'seat-state'), repo: OPTS.repo }),
      start: (step, cmd, logPath, rcPath, secPath) => {
        if (step.id === 'cut') {
          mkdirSync(home, { recursive: true });
          writeFileSync(join(home, 'cut.sha'), `${currentSha}\n`);
        }
        if (step.id === 'prepare') {
          mkdirSync(runState.prepDir, { recursive: true });
          writeFileSync(join(runState.prepDir, 'release.json'), JSON.stringify({ version: V, sourceCommit: currentSha }));
        }
        const pid = base.start(step, cmd, logPath, rcPath, secPath);
        writeFileSync(logPath, `commit=${currentSha} step=${step.id}\n`);
        return pid;
      },
    };
    at('2026-11-25T13:00:00.000Z');
    for (let m = 0; m < 20; m += 1) { await tickRelease(RK, d); advance(1); }
    const before = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8'));
    expect(before.cutSha).toBe(oldSha);
    expect(before.productFailures).toEqual(['rehearsal']);

    currentSha = newSha;
    exits.rehearsal = 0;
    started = [];
    await tickRelease(RK, d, 'rehearsal');
    for (let n = 0; n < 20 && !loadRun(root, RK)?.done; n++) { advance(1); await tickRelease(RK, d); }
    expect(started).toContain('cut');
    expect(started).toContain('prepare');
    expect(started).toContain('rehearsal');
    expect(JSON.parse(readFileSync(join(runState.prepDir, 'release.json'), 'utf8')).sourceCommit).toBe(newSha);
    const after = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8'));
    expect(after.ok).toBe(true);
    expect(after.cutSha).toBe(newSha);
    expect(after.productFailures).toEqual([]);
    expect(JSON.stringify(after)).not.toContain(oldSha);
  });

  test('remeasure with an empty or broken exit receipt never releases the product hold', async () => {
    exits['mac-sign-check'] = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    await tickR(20);
    for (const rc of ['', 'unknown', 'broken']) {
      const base = deps('live');
      const d = { ...base };
      d.start = (step, cmd, logPath, rcPath, secPath) => {
        if (step.id !== 'mac-sign-check') return base.start(step, cmd, logPath, rcPath, secPath);
        writeFileSync(logPath, 'no measurement'); writeFileSync(rcPath, rc); return 123;
      };
      await tickRelease(RK, d, 'mac-sign-check');
      for (let n = 0; n < 10 && !loadRun(root, RK)?.done; n++) { advance(5); await tickRelease(RK, d); }
      const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8'));
      expect(receipt.productFailures).toEqual(['mac-sign-check']);
      expect(receipt.steps.find((s: { step: string }) => s.step === 'mac-sign-check').exit).not.toBe(0);
    }
  });

  test('a transient network failure that step-heal retries and exits 0 leaves no productFailures and does not hold cut', async () => {
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    let pregateAttempt = 0;
    const base = deps('live');
    const healDeps: ExecDeps = {
      ...base,
      start: (step, cmd, logPath, rcPath, secPath) => {
        if (step.id === 'pregate' && pregateAttempt++ === 0) {
          started.push(step.id);
          writeFileSync(logPath, 'Could not resolve host: rehearsal runner\n');
          writeFileSync(rcPath, '1\n');
          return 9001;
        }
        return base.start(step, cmd, logPath, rcPath, secPath);
      },
    };
    for (let m = 0; m < 60; m += 1) { await tickRelease(RK, healDeps); advance(1); }
    const r = loadRun(root, RK)!;
    expect(r.done).toBe(true);
    expect(r.steps.pregate!.status).toBe('done');
    expect(r.steps.pregate!.exit).toBe(0);
    expect(r.steps.pregate!.warnings?.length).toBeGreaterThan(0);
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V, root), 'utf8')) as { productFailures: string[]; rehearsalFaults: string[] };
    expect(receipt.productFailures).toEqual([]);
    expect(receipt.rehearsalFaults).toEqual([]);

    at('2026-11-25T19:00:00.000Z');
    started = [];
    const cutDeps = deps('live');
    for (let m = 0; m < 5; m += 1) { await tickRelease(V, cutDeps); advance(1); }
    const cutRun = loadRun(root, V)!;
    expect(cutRun.hardStop).toBe(null);
    expect(started).toContain('cut');
  });
});

test('release: a missing/failed rehearsal receipt is an advisory card on cut, never a stop', async () => {
  const live = deps('live');
  live.probes = { ...live.probes, readJson: () => ({ sha: SHA, ok: false }) };
  for (let m = 0; m < 10 * 60; m += 1) { await tickRelease(V, live); advance(1); }
  const s = loadRun(root, V)!;
  expect(s.hardStop).toBe(null);
  expect(s.steps.cut!.warnings!.length).toBe(1);
  expect(s.steps.cut!.warnings![0]).toContain('rehearsal-receipt');
  expect(started).toContain('publish');
});

// RELEASE-RESUME-PRESERVE ⊕ RELEASE-STEP-HEAL (0.4.10 · 12-10 · diag seat-state/OP/RELEASE-ARG-DIAG-1210.md): the run's own record
// is the resume point; dead pids and transport failures re-run that step only (graphs/release/step-heal.yaml).
describe('resume preserves the instance run · step-heal decision ladder', () => {
  const HEAL = parseStepHealPolicy(readFileSync(stepHealPolicyPath(), 'utf8'));
  let net = true;
  const dead = new Set<number>();
  // one deps object per scene: deps() restarts its pid counter, so a fresh one per tick would hand a live step's pid to the next start
  let shared: ExecDeps | null = null;
  const healDeps = (): ExecDeps => { if (shared) return shared; const d = deps('live'); return (shared = { ...d, healPolicy: HEAL, networkUp: () => net, alive: (p) => !dead.has(p) && d.alive(p) }); };
  async function tickHeal(minutes: number, stepMin = 1) { for (let m = 0; m < minutes; m += stepMin) { await tickRelease(V, healDeps()); advance(stepMin); } }
  beforeEach(() => { net = true; dead.clear(); shared = null; });

  test('a mid-run failure then --resume: earlier steps never re-run · later steps never marked done', async () => {
    exits.prepare = 1;
    await tickHeal(10 * 60, 5);
    const before = loadRun(root, V)!;
    expect(before.hardStop?.step).toBe('prepare');
    const doneBefore = Object.entries(before.steps).filter(([, x]) => x.status === 'done').map(([id, x]) => [id, x.endedAt]);
    const startedBefore = started.length;
    delete exits.prepare;
    const resumed = resumeFrom(root, V, 'prepare', 'REL', now, OPTS);
    // nothing is «done by resume»: every done step is the one recorded before, with its own end time
    expect(Object.values(resumed.steps).filter(x => x.by?.endsWith('(resume)'))).toEqual([]);
    for (const [id, endedAt] of doneBefore) if (!['traffic-restore'].includes(id as string)) expect(resumed.steps[id as string]!.endedAt).toBe(endedAt as string);
    expect(readLedger(root, V).find(r => r.kind === 'resumed')!.markedDone).toEqual([]);
    await tickHeal(4 * 60, 5);
    const after = loadRun(root, V)!;
    expect(after.done).toBe(true);
    // earlier steps: re-run 0
    for (const id of ['cut', 'notes', 'roster', 'schedule', 'cut-push', 'prebuild']) expect(started.filter(x => x === id).length).toBe(1);
    expect(started.filter(x => x === 'prepare').length).toBe(2);
    expect(started.slice(startedBefore)).toContain('publish'); // the later steps really ran (no fake completion)
    expect(started.filter(x => x === 'publish').length).toBe(1);
  });

  test('resume keeps a step still running on a live pid · re-queues a failed one · never invents a completion', async () => {
    hang.add('prebuild');
    exits.prepare = 1;
    await tickHeal(10 * 60);
    expect(loadRun(root, V)!.steps.prebuild!.status).toBe('running');
    delete exits.prepare;
    const r = resumeFrom(root, V, 'publish', 'OP', now, OPTS, { alive: () => true });
    expect(r.steps.prebuild!.status).toBe('running'); // preserved — the old resume marked it done(resume)
    expect(r.steps.prepare!.status).toBe('pending'); // failed → re-queued, not done
    expect(r.steps.go!.status).not.toBe('done');
  });

  test('dead pid without rc (0.4.10 «exited -1» hard stop) → that step alone re-runs once; the run finishes with no card', async () => {
    hang.add('prepare');
    at('2026-11-25T19:00:00.000Z');
    await tickHeal(30);
    expect(loadRun(root, V)!.steps.prepare!.status).toBe('running');
    hang.delete('prepare'); // the process dies without writing its rc
    await tickHeal(8 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop).toBe(null);
    expect(s.done).toBe(true);
    expect(started.filter(x => x === 'prepare').length).toBe(2);
    expect(started.filter(x => x === 'cut').length).toBe(1);
    const rows = readLedger(root, V).filter(r => r.kind === 'heal-retry');
    expect(rows.map(r => [r.step, r.class, r.attempt])).toEqual([['prepare', 'dead-pid', 1]]);
    expect(mail.filter(m => m.body.includes('NO-GO'))).toEqual([]);
  });

  test('dead pid twice → the ladder is spent: hard stop + OP card (the human node last) · publish is never auto-retried', async () => {
    hang.add('prepare');
    at('2026-11-25T19:00:00.000Z');
    await tickHeal(30);
    expect(loadRun(root, V)!.steps.prepare!.status).toBe('running');
    // the process dies without rc twice (host reboot · OOM): the first death re-runs it (that retry hangs too), the second is the card
    dead.add(loadRun(root, V)!.steps.prepare!.pid!);
    await tickRelease(V, healDeps()); advance(1);
    const retryPid = loadRun(root, V)!.steps.prepare!.pid!;
    expect(loadRun(root, V)!.steps.prepare!.status).toBe('running');
    dead.add(retryPid);
    await tickHeal(10);
    const s = loadRun(root, V)!;
    expect(s.hardStop?.step).toBe('prepare');
    expect(readLedger(root, V).some(r => r.kind === 'heal-exhausted' && r.step === 'prepare' && r.class === 'dead-pid')).toBe(true);
    expect(HEAL.neverRetry).toContain('publish');
  });

  test('cut-push «RPC failed; curl 28» → waits for the network probe, re-runs cut-push once, no waiver card', async () => {
    exits['cut-push'] = 1;
    exitLogs['cut-push'] = 'error: RPC failed; curl 28 Recv failure: Operation timed out\nfatal: the remote end hung up unexpectedly\n';
    at('2026-11-25T19:00:00.000Z');
    net = false;
    await tickHeal(30);
    expect(started.filter(x => x === 'cut-push').length).toBe(1);
    expect(loadRun(root, V)!.steps['cut-push']!.retryClass).toBe('network');
    delete exits['cut-push']; delete exitLogs['cut-push'];
    expect(started.filter(x => x === 'cut-push').length).toBe(1); // network still down: waits, no blind retry
    expect(readLedger(root, V).some(r => r.kind === 'heal-net-wait' && r.step === 'cut-push')).toBe(true);
    net = true;
    await tickHeal(3);
    const s = loadRun(root, V)!;
    expect(started.filter(x => x === 'cut-push').length).toBe(2);
    expect(s.steps['cut-push']!.status).toBe('done');
    expect(s.steps['cut-push']!.by).toBe('graph');
    expect(mail.filter(m => m.body.includes('cut-push exited'))).toEqual([]);
  });

  test('a non-network failure is not retried (the verdict is the step\'s own) · shipped policy reads · malformed refused', async () => {
    exits['cut-push'] = 1;
    exitLogs['cut-push'] = 'error: failed to push some refs (non-fast-forward)\n';
    at('2026-11-25T19:00:00.000Z');
    await tickHeal(30);
    expect(started.filter(x => x === 'cut-push').length).toBe(1);
    expect(loadRun(root, V)!.steps['cut-push']!.by).toBe('graph(soft-fail)');
    expect(isNetworkFailure('fatal: unable to access: Could not resolve host: github.com', HEAL)).toBe(true);
    expect(HEAL.deadPid.maxRetries).toBeGreaterThanOrEqual(1);
    expect(() => parseStepHealPolicy('version: 1\ndead_pid: { max_retries: 1 }\n')).toThrow('network missing');
    expect(() => parseStepHealPolicy('version: 2\n')).toThrow('version must be 1');
  });
});

// RELEASE-DOCS-ZERO-CHANGE (0.4.10): the notes page reaches main through one PR (scripts/release-loop/notes-land.ts); already on main = nothing to do.
describe('notes-land', () => {
  const PAGES = { sections: [], pages: [{ id: 'guide/start', slug: '/start', source: 'x.md', title: 'Start', summary: '', read_when: [], position: 1, since: '0.1.0' },
  { id: 'releases/0.4.6', slug: '/releases/0-4-6', source: 'release/public/docs/releases/0.4.6.md', title: '0.4.6', summary: 'Changes in 0.4.6.', read_when: ['You want to know what changed in 0.4.6'], position: 0, since: '0.4.6' }] };

  beforeEach(() => {
    mkdirSync(join(root, 'website'), { recursive: true });
    writeFileSync(join(root, 'website', 'pages.json'), JSON.stringify(PAGES, null, 2) + '\n');
  });

  test('writes the page and registers it newest-first above the older releases · a second write changes nothing', () => {
    const changed = writeNotesPage(root, '0.4.10', '# Elanous 0.4.10\n\n## What you get\n\nA steadier desktop.');
    expect(changed).toEqual([notesSource('0.4.10'), 'website/pages.json']);
    expect(readFileSync(join(root, notesSource('0.4.10')), 'utf8')).toBe('# Elanous 0.4.10\n\n## What you get\n\nA steadier desktop.\n');
    const pages = JSON.parse(readFileSync(join(root, 'website', 'pages.json'), 'utf8')).pages as Array<{ id: string; slug: string }>;
    expect(pages.map(p => p.id)).toEqual(['guide/start', 'releases/0.4.10', 'releases/0.4.6']);
    expect(pages[1]!.slug).toBe('/releases/0-4-10');
    expect(writeNotesPage(root, '0.4.10', '# Elanous 0.4.10\n\n## What you get\n\nA steadier desktop.\n')).toEqual([]);
    expect(() => writeNotesPage(root, '0.4.10-dev.0', 'x')).toThrow('not a release version');
    expect(() => writeNotesPage(root, '0.4.11', '  \n')).toThrow('empty');
  });

  type Call = { cmd: string; args: string[] };
  function fakeRun(state: { onMain: boolean; openPr?: string; landAfterFetches?: number }) {
    const calls: Call[] = [];
    let fetches = 0;
    const run = (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      if (cmd === 'git' && args[0] === 'fetch') { fetches++; if (state.landAfterFetches !== undefined && fetches > state.landAfterFetches) state.onMain = true; return { status: 0, stdout: '', stderr: '' }; }
      if (cmd === 'git' && args[0] === 'cat-file') return { status: state.onMain ? 0 : 1, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        const wt = args[4]!; mkdirSync(join(wt, 'website'), { recursive: true });
        writeFileSync(join(wt, 'website', 'pages.json'), JSON.stringify(PAGES, null, 2) + '\n');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'gh' && args[1] === 'list') return { status: 0, stdout: state.openPr ? `${state.openPr}\n` : '', stderr: '' };
      if (cmd === 'gh' && args[1] === 'create') return { status: 0, stdout: 'https://github.com/o/r/pull/45001\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    return { run, calls };
  }

  test('already on origin/main → on-main, no branch, no PR (idempotent re-run)', async () => {
    const f = fakeRun({ onMain: true });
    const notes = join(root, 'n.md'); writeFileSync(notes, '# n\n');
    const r = await landNotes({ repo: root, version: '0.4.10', notesFile: notes, waitMin: 5, run: f.run, sleep: async () => {} });
    expect(r.state).toBe('on-main');
    expect(f.calls.some(c => c.cmd === 'gh')).toBe(false);
    expect(f.calls.some(c => c.args[0] === 'push')).toBe(false);
  });

  test('missing on main → one PR from origin/main (plain push, never force) → waits → landed', async () => {
    const f = fakeRun({ onMain: false, landAfterFetches: 2 });
    const notes = join(root, 'n.md'); writeFileSync(notes, '# Elanous 0.4.10\n');
    const r = await landNotes({ repo: root, version: '0.4.10', notesFile: notes, waitMin: 5, run: f.run, sleep: async () => {} });
    expect(r).toMatchObject({ state: 'landed', pr: '45001' });
    const push = f.calls.find(c => c.args[0] === 'push')!;
    expect(push.args).toEqual(['push', '-q', 'origin', 'HEAD:refs/heads/release-docs/0.4.10']);
    expect(f.calls.filter(c => c.cmd === 'gh' && c.args[1] === 'create').length).toBe(1);
    expect(f.calls.find(c => c.args[0] === 'add' && c.args[1] === '--')!.args.slice(2)).toEqual([notesSource('0.4.10'), 'website/pages.json']);
    // the notes PR commit carries the seat trailers (OP 12-10)
    const msg = f.calls.find(c => c.args[0] === 'commit')!.args[3]!;
    expect(msg).toBe(notesCommitMessage('0.4.10'));
    expect(notesCommitMessage('0.4.10', { ELANOUS_TRACK: 'REL' })).toMatch(/\n\nSeat: REL\nRuntime: release-graph\(notes-land\)\nCo-Authored-By: .+ <.+>\n$/u);
  });

  test('an open release-docs PR is reused · not on main in time → pr-open (the CLI exits 4 → the executor cards it)', async () => {
    const f = fakeRun({ onMain: false, openPr: '44999' });
    const notes = join(root, 'n.md'); writeFileSync(notes, '# n\n');
    const r = await landNotes({ repo: root, version: '0.4.10', notesFile: notes, waitMin: 0, run: f.run, sleep: async () => {} });
    expect(r).toMatchObject({ state: 'pr-open', pr: '44999' });
    expect(f.calls.some(c => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false);
    expect(f.calls.some(c => c.args[0] === 'push')).toBe(false);
  });
});

test('prepare HQ alarm reaches OP once while the step runs', async () => {
  at('2026-11-25T19:00:00.000Z');
  hang.add('prepare');
  exitLogs.prepare = 'PREPARE_HQ_ALARM HQ last resort: ledger-a:push-failed\n';
  await tickFor('live', 10);
  expect(mail.filter(m => m.to === 'OP' && m.body.includes('HQ last resort: ledger-a:push-failed'))).toHaveLength(1);
});

describe('prepare-remote', () => {
  const CUT = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
  function fakeHosts(behaviour: Record<string, 'stale' | 'fail' | 'ok' | 'pull-fail'>) {
    const calls: Array<{ cmd: string; host?: string; input?: string }> = [];
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh') {
        const host = args[4]!; calls.push({ cmd, host, input });
        if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
        const b = behaviour[host];
        if (b === 'stale') return { status: 3, stdout: `PREPARE_REMOTE_MIRROR_STALE ${CUT}\n`, stderr: '' };
        if (b === 'fail') return { status: 1, stdout: `PREPARE_REMOTE_DIR=/tmp/p-${host}\n✗ prepare · fail · PWA 빌드 실패\n`, stderr: '' };
        return { status: 0, stdout: `PREPARE_REMOTE_DIR=/tmp/p-${host}\nPREPARE_REMOTE_OK=/tmp/p-${host}/prep\n`, stderr: '' };
      }
      if (cmd === 'rsync') {
        const dest = args[args.length - 1]!; const host = args[args.length - 2]!.split(':')[0]!; calls.push({ cmd, host });
        if (args.at(-2)?.endsWith('/full.log')) return { status: 23, stdout: '', stderr: 'log unavailable' };
        if (behaviour[host] === 'pull-fail') return { status: 23, stdout: '', stderr: 'rsync: connection unexpectedly closed' };
        mkdirSync(join(dest, 'dist'), { recursive: true });
        writeFileSync(join(dest, 'release.json'), JSON.stringify({ version: '0.4.11', sourceCommit: CUT, publicDir: `/home/remote/p-${host}/prep/public`, distDir: `/home/remote/p-${host}/prep/dist` }));
        return { status: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'push') { calls.push({ cmd, host: args[4]!.split(':')[0] }); return { status: 0, stdout: '', stderr: '' }; }
      calls.push({ cmd }); return { status: 99, stdout: '', stderr: 'unexpected local command' };
    };
    return { exec, calls };
  }

  test('a stale mirror and a failed pull move on to the next ledger host · the prepared dir comes back re-pointed locally', () => {
    const f = fakeHosts({ h1: 'stale', h2: 'pull-fail', h3: 'ok' });
    const out = join(root, 'rel', 'critpath-prepared');
    const r = prepareRemote({ version: '0.4.11', sha: CUT, out, hosts: ['h1', 'h2', 'h3'], mirror: '~/mirror/elanous-agent.git', repo: '/r', exec: f.exec, log: () => {} });
    expect(r.ok).toBe(true); expect(r.host).toBe('h3');
    expect(r.attempts.map(a => [a.host, a.outcome])).toEqual([['h1', 'mirror-stale'], ['h2', 'pull-failed'], ['h3', 'ok']]);
    const m = JSON.parse(readFileSync(join(out, 'release.json'), 'utf8'));
    expect(m).toMatchObject({ publicDir: join(out, 'public'), distDir: join(out, 'dist'), sourceCommit: CUT });
    expect(f.calls.every(c => c.cmd === 'ssh' || c.cmd === 'rsync' || c.cmd === 'git')).toBe(true); // nothing built on this (HQ) host
    // the HQ pushes the cut to each host mirror as a gate ref first (hosts have no forge access) · the remote half then checks it
    expect(f.calls.filter(c => c.cmd === 'git').map(c => c.host)).toEqual(['h1', 'h2', 'h3']);
    expect(f.calls.find(c => c.cmd === 'ssh')!.input).toContain('PREPARE_REMOTE_MIRROR_STALE');
    expect(f.calls.find(c => c.cmd === 'ssh')!.input).toContain('release prepare --version "$V" --source "$S"');
  });

  test('a build failure and a stale mirror → not ok with each reason · no HQ fallback · a re-run on a finished prepare is a no-op', () => {
    const f = fakeHosts({ h1: 'fail', h2: 'stale' });
    const out = join(root, 'rel2', 'critpath-prepared');
    const r = prepareRemote({ version: '0.4.11', sha: CUT, out, hosts: ['h1', 'h2'], mirror: '~/mirror/elanous-agent.git', exec: f.exec, log: () => {} });
    expect(r.ok).toBe(false);
    expect(r.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'mirror-stale']);
    expect(r.attempts[0]!.detail).toContain('full.log unavailable, transcript=');
    expect(readFileSync(r.attempts[0]!.detail.split('transcript=')[1]!, 'utf8')).toContain('PWA 빌드 실패');
    expect(existsSync(join(out, 'release.json'))).toBe(false);
    expect(f.calls.some(c => c.cmd !== 'ssh' && c.cmd !== 'rsync')).toBe(false);
    expect(f.calls.some(c => c.host === 'h1' && c.input?.includes('worktree remove'))).toBe(true); // the failed host's scratch is cleaned
    mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'release.json'), JSON.stringify({ sourceCommit: CUT }));
    expect(prepareRemote({ version: '0.4.11', sha: CUT, out, hosts: ['h1'], mirror: '~/m', exec: f.exec, log: () => {} }).skipped).toContain('already prepared');
    expect(() => remotePrepareScript({ mirror: '~/m', sha: 'HEAD', version: '0.4.11' })).toThrow('40-hex');
    // the HQ's private redaction table travels with the run (0600 · scratch-scoped) — a remote host's stale table refused 0.4.10's export
    const withTable = remotePrepareScript({ mirror: '~/m', sha: CUT, version: '0.4.11', redactionsB64: Buffer.from('a\tb\n').toString('base64') });
    expect(withTable).toContain('export ELANOUS_EXPORT_REDACTIONS="$D/export-redactions.tsv"');
    expect(withTable).toContain('umask 077');
    expect(withTable.indexOf('ELANOUS_EXPORT_REDACTIONS')).toBeLessThan(withTable.indexOf('release prepare'));
    // the leak check bites the EXPORTER's (HQ) home, never the build host's own /home/ubuntu fixtures (0.4.22: 97 false hits)
    const withUser = remotePrepareScript({ mirror: '~/m', sha: CUT, version: '0.4.11', leakHomeUser: 'joosung' });
    expect(withUser).toContain("export ELANOUS_LEAK_HOME_USER='joosung'");
    expect(withUser.indexOf('ELANOUS_LEAK_HOME_USER')).toBeLessThan(withUser.indexOf('release prepare'));
    expect(remotePrepareScript({ mirror: '~/m', sha: CUT, version: '0.4.11', leakHomeUser: 'a;rm -rf /' })).not.toContain('ELANOUS_LEAK_HOME_USER');
  });

  test('SERVER-BUN-PIN: on machines that run a newer Bun, the package is still made with the one customers get — here and on the build host', async () => {
    // 0.0.1: no real Bun of this machine can pass for the kept one
    const home = join(root, 'home'), cut = join(root, 'cut'), kept = join(home, '.bun-0.0.1');
    const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode: 0o755 }); };
    const fake = (v: string) => `#!/bin/sh\n[ "$1" = --version ] && { echo ${v}; exit 0; }\n[ "$2" = release ] && { echo "made with ${v}"; while [ $# -gt 0 ]; do [ "$1" = --out ] && { mkdir -p "$2"; echo {} > "$2/release.json"; }; shift; done; }\nexit 0\n`;
    put(join(home, '.bun/bin/bun'), fake('1.5.0')); put(join(kept, 'bun'), fake('0.0.1'));
    put(join(cut, '.bun-version'), '0.0.1\n');
    const git = (...a: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: cut, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'cut');
    const said = async () => {
      const log = join(root, 'bun.log'), rc = join(root, 'bun.rc'); rmSync(rc, { force: true });
      defaultStart(cut, '/bin/sh', home)({ id: 'prepare' } as never, 'bun --version', log, rc, join(root, 'security'));
      for (let n = 0; n < 200 && !existsSync(rc); n++) await Bun.sleep(10);
      return /^\d+\.\d+\.\d+$/mu.exec(readFileSync(log, 'utf8'))?.[0];
    };
    expect(await said()).toBe('0.0.1');
    const remote = () => spawnSync('bash', ['-s'], { input: remotePrepareScript({ mirror: cut, sha: git('rev-parse', 'HEAD'), version: '0.4.11' }), encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH, TMPDIR: root } }).stdout;
    expect(remote()).toContain('PREPARE_REMOTE_BUN=0.0.1\nmade with 0.0.1');
    rmSync(kept, { recursive: true });
    expect(remote()).toContain('PREPARE_REMOTE_BUN=1.5.0');   // it says so: the line is the evidence
  });

  test('the prepare step runs prepare-remote before the critpath dry-run and waits for the pushed cut', () => {
    const prep = stepsFor(loadRun(root, V)!, OPTS).find(s => s.id === 'prepare')!;
    expect(prep.cmd).toBe('cd /r/.claude/wt/release-0.3.36 && bun scripts/release-loop/prepare-remote.ts --version 0.3.36 --cut $(cat /h/cut.sha) --out /h/prep && cd /r/.claude/wt/release-0.3.36 && env ELANOUS_RELEASE_PREPARED_DIR=/h/prep bun bin/elanous.mjs --config-dir /i release critpath --version 0.3.36 --cut-commit $(cat /h/cut.sha) --notes-file /h/notes.md --dry-run');
    expect(prep.needs).toEqual(['cut', 'notes', 'cut-push']);
    expect(prep.hard).toBe(true);
  });
});

// RELEASE-ROSTER-NEXT-AUTO: the board-flip step activates the next board's pre-written rank right after publish; a rank id
// that moved off the next board is reported (log row ⊕ step warning) while the rest still applies; no rank = priority order.
describe('board-flip activates the next roster (RELEASE-ROSTER-NEXT-AUTO)', () => {
  async function flipWith(rows: { version: string; cells: string[] }[], board: readonly string[] | null) {
    const { readRoster, rosterRank, writeRoster } = await import('../kit/work-pull/index.js');
    const r = mkdtempSync(join(tmpdir(), 'roster-flip-'));
    const t = new Date('2026-12-10T06:00:00Z');
    const plan = { instanceRoot: r, repo: r, seatState: r };
    for (const row of rows) writeRoster(r, { ...row, by: 'OP', nowMs: t.getTime() });
    createRun(r, { version: '0.4.10', quick: true, clock: { rehearsalAt: '2026-12-09T06:00:00Z', cutAt: '2026-12-09T12:00:00Z', publishAt: t.toISOString() } }, t, plan);
    markDone(r, '0.4.10', 'publish', 'OP', 'synthetic publish', t, plan);
    await tickRelease('0.4.10', {
      stateRoot: r, planOptions: plan, now: () => t, mode: () => 'shadow', probes: {} as ExecDeps['probes'],
      detect: async () => null, start: () => 1, alive: () => false, post: () => 'fixture',
      flipBoard: () => ({ kind: 'flipped', current: '0.4.11', previous: '0.4.10' }),
      ...(board ? { boardCells: () => board } : {}),
    });
    const activation = readLedger(r, '0.4.10').find(x => x.kind === 'roster-activation');
    const flip = loadRun(r, '0.4.10')!.steps['board-flip']!;
    const out = { activation, flip, active: readRoster(r)?.version, next: rosterRank(readRoster(r), '0.4.11'), current: rosterRank(readRoster(r), '0.4.10') };
    rmSync(r, { recursive: true, force: true });
    return out;
  }

  test('E2: a rank cell that moved off the next board is reported; the rest of the rank applies', async () => {
    const o = await flipWith([{ version: '0.4.11', cells: ['NEXT-B', 'GONE', 'NEXT-A'] }, { version: '0.4.10', cells: ['CURRENT'] }], ['NEXT-A', 'NEXT-B']);
    expect(o.active).toBe('0.4.11');
    expect(o.flip.status).toBe('done');
    expect(o.activation?.outcome).toBe('active');
    expect(o.activation?.missing).toEqual(['GONE']);
    expect((o.flip.warnings ?? []).some(w => w.includes('GONE'))).toBe(true);
    expect(o.next?.get('NEXT-B')).toBe(0);
    expect(o.current?.get('CURRENT')).toBe(0); // C1: the published board's rank row stays in the ledger
  });

  test('E1: no pre-written rank for the next board — publish completes, priority order stays, nothing missing', async () => {
    const o = await flipWith([{ version: '0.4.10', cells: ['CURRENT'] }], ['NEXT-A']);
    expect(o.flip.status).toBe('done');
    expect(o.activation?.outcome).toBe('missing');
    expect(o.activation?.missing ?? []).toEqual([]);
    expect(o.next).toBeUndefined();
    expect(o.active).toBe('0.4.10');
  });
});

test('a desktop signing failure holds Windows by name; the release finishes and a resume runs the Windows steps only', async () => {
  const version = loadFeedPolicy().windows_first_stable;
  const run = createRun(root, { version, quick: true, clock: CLOCK }, now, OPTS);
  for (const [id, step] of Object.entries(run.steps)) {
    if (id !== 'desktop-win-sign' && id !== 'desktop-win-feed-stage' && id !== 'desktop-feed-publish') step.status = 'done';
  }
  saveRun(root, run);
  exits['desktop-win-sign'] = 1;
  await tickRelease(version, deps('live'));
  await tickRelease(version, deps('live'));
  const updated = loadRun(root, version)!;
  const rows = readLedger(root, version);
  expect(rows.some(row => row.step === 'desktop-win-sign' && row.kind === 'step-warn')).toBe(false);
  expect(rows.some(row => row.step === 'desktop-win-sign' && row.kind === 'step-failed' && row.hard === true)).toBe(true);
  expect(rows.some(row => row.step === 'desktop-win-sign' && row.kind === 'card' && row.key === 'windows-held' && String(row.body).includes('--resume desktop-win-sign'))).toBe(true);
  expect(updated.steps['desktop-win-sign']!.status).toBe('failed');
  expect(updated.hardStop).toBeNull();
  expect(updated.done).toBe(true);
  expect(desktopReleaseWarning(updated)).toContain('desktop-win-sign');
  expect(started).toEqual(['desktop-win-sign']);
  expect(updated.steps['desktop-feed-publish']!.status).toBe('pending');
});

// A-WINDOWS-FAILURE-HOLDS-WINDOWS-ONLY: every way a Windows step can fail holds Windows by name, loudly, and never the release.
for (const failedStep of ['desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish']) {
  test(`${failedStep} fails: Windows is held with one loud card, the release is not stopped`, async () => {
    const version = loadFeedPolicy().windows_first_stable;
    const run = createRun(root, { version, quick: true, clock: CLOCK }, now, OPTS);
    for (const [id, step] of Object.entries(run.steps)) step.status = id === failedStep ? 'running' : 'done';
    const logs = join(runDir(root, version), 'logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, `${failedStep}.rc`), '1\n');
    writeFileSync(join(logs, `${failedStep}.receipt.json`), JSON.stringify({ causeKind: 'signing', cause: 'fixture failure' }));
    saveRun(root, run);
    await tickRelease(version, deps('live'));
    const updated = loadRun(root, version)!;
    const rows = readLedger(root, version);
    expect(updated.steps[failedStep]?.status).toBe('failed');
    expect(updated.hardStop).toBeNull();
    expect(rows.some(row => row.kind === 'hard-stop')).toBe(false);
    expect(rows.some(row => row.kind === 'step-failed' && row.step === failedStep && row.hard === true)).toBe(true);
    expect(rows.some(row => row.kind === 'step-warn' && row.step === failedStep)).toBe(false);
    const cards = rows.filter(row => row.kind === 'card' && row.step === failedStep);
    expect(cards.map(row => row.key)).toEqual(['windows-held']);
    expect(String(cards[0]!.body)).toContain('Windows is NOT released by this run');
    expect(String(cards[0]!.body)).toContain('fixture failure');
    expect(String(cards[0]!.body)).toContain(`--resume ${failedStep}`);
    await tickRelease(version, deps('live'));
    expect(readLedger(root, version).filter(row => row.kind === 'card' && row.step === failedStep)).toHaveLength(1);
  });
}

test('a Windows step that cannot be started holds Windows only, with its card', async () => {
  const version = loadFeedPolicy().windows_first_stable;
  const run = createRun(root, { version, quick: true, clock: CLOCK }, now, OPTS);
  for (const [id, step] of Object.entries(run.steps)) {
    if (id !== 'desktop-win-sign' && id !== 'desktop-win-feed-stage' && id !== 'desktop-feed-publish') step.status = 'done';
  }
  saveRun(root, run);
  const live = deps('live');
  await tickRelease(version, { ...live, start: (step, ...rest) => { if (step.id === 'desktop-win-sign') throw new Error('no such program'); return live.start(step, ...rest); } });
  const updated = loadRun(root, version)!;
  const rows = readLedger(root, version);
  expect(updated.steps['desktop-win-sign']!.status).toBe('failed');
  expect(updated.hardStop).toBeNull();
  expect(rows.some(row => row.kind === 'hard-stop')).toBe(false);
  const cards = rows.filter(row => row.kind === 'card' && row.step === 'desktop-win-sign');
  expect(cards.map(row => row.key)).toEqual(['windows-held']);
  expect(String(cards[0]!.body)).toContain('desktop-win-sign could not start');
  expect(String(cards[0]!.body)).toContain('--resume desktop-win-sign');
  expect(updated.steps['desktop-feed-publish']!.status).toBe('pending');
});

test('an invalid Windows feed receipt stays failed while the Mac feed and the release tail go on (the scene of #66729)', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-66729-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'proof', recorder: { event() {}, step() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000); // source: the scene replays the whole desktop scene first (about 20 s on the check servers)

test('desktop-build failure surfaces sanitized cause from receipt into hard-stop blocker card without skipping win-sign', async () => {
  const version = loadFeedPolicy().windows_first_stable;
  const run = createRun(root, { version, quick: true, prepDir: join(root, 'prepared'), clock: CLOCK }, now, OPTS);
  for (const [id, step] of Object.entries(run.steps)) {
    if (!['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'].includes(id)) {
      step.status = 'done';
    }
  }
  saveRun(root, run);
  exits['desktop-build'] = 1;
  await tickRelease(version, deps('live'));
  const receiptFile = join(runDir(root, version), 'logs', 'desktop-build.receipt.json');
  writeFileSync(receiptFile, JSON.stringify({
    nodeId: 'desktop-build',
    outcome: 'fail',
    verdict: 'fail',
    causeKind: 'mac-signing',
    cause: 'Mac signing configuration missing: APPLE_SIGN_KEYCHAIN_PASSWORD',
  }));
  await tickRelease(version, deps('live'));
  expect(loadRun(root, version)!.steps['desktop-win-sign']!.status).toBe('running');
  const commit = 'a'.repeat(40);
  mkdirSync(dirname(run.prepDir), { recursive: true });
  writeFileSync(join(dirname(run.prepDir), 'cut.sha'), commit);
  const logs = dirname(receiptFile);
  writeFileSync(join(logs, 'installer.exe'), 'abc');
  writeFileSync(join(logs, 'desktop-win-sign.receipt.json'), JSON.stringify({
    version, commit, signed: true, windowsSigned: 'signed', signature: 'valid', timestamped: true,
    assetsDir: logs, installer: 'installer.exe', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  }));
  await tickRelease(version, deps('live'));
  await tickRelease(version, deps('live'));
  writeFileSync(join(logs, 'desktop-feed-publish.receipt.json'), JSON.stringify({
    version, commit, feedStatus: 'done', feedRunId: '123e4567-e89b-42d3-a456-426614174000',
  }));
  await tickRelease(version, deps('live'));
  const updated = loadRun(root, version)!;
  const rows = readLedger(root, version);
  const card = rows.find(row => row.step === 'desktop-build' && row.kind === 'card');
  expect(updated.hardStop?.reason).toContain('mac-signing: Mac signing configuration missing');
  expect(String(card?.body ?? '')).toContain('mac-signing');
  expect(updated.steps['desktop-feed-publish']!.exit).toBe(0);
  expect(updated.hardStop?.step).toBe('desktop-build');
  // DESKTOP-FEED-PLATFORM-SPLIT: Windows ended as a normal publish. Only the Mac side is red, by name and resume command.
  const windows = ['desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'];
  expect(windows.map(id => updated.steps[id]!.status)).toEqual(['done', 'done', 'done']);
  expect(desktopReleaseWarning(updated)).toBe(`⚠ Mac installer and feed publication unconfirmed · desktop-build · ${version}`);
  expect(String(card?.body ?? '')).toContain('--resume desktop-build');
  expect(rows.some(row => row.kind === 'windows-held')).toBe(false);
  const resumed = resumeFrom(root, version, 'desktop-build', 'REL', now, OPTS);
  expect(resumed.steps['desktop-build']!.status).toBe('pending');
  expect(windows.map(id => resumed.steps[id]!.status)).toEqual(['done', 'done', 'done']); // the published Windows build is not signed again
});

test('published advances live approval once and the original tail still runs', async () => {
  const path = join(root, 'config.json');
  const next = '0.4.17';
  writeFileSync(path, JSON.stringify({ release: { graph: { mode: 'live', version: V } } }));
  const d: ExecDeps = {
    ...deps('live'), graphConfigPath: path,
    mode: (v, state) => configuredMode(v, JSON.parse(readFileSync(path, 'utf8')), state),
    flipBoard: () => ({ kind: 'flipped', previous: V, current: next }),
    planOptions: { ...OPTS, instanceRoot: root },
  };
  at(CLOCK.publishAt);
  for (let i = 0; i < 40 && !loadRun(root, V)?.done; i++) {
    await tickRelease(V, d);
    if (loadRun(root, V)?.steps.publish?.status === 'done') expect(readGraphKnob(path).version).toBe(next);
    advance(1);
  }
  expect(started).toContain('update-all');
  expect(loadRun(root, V)?.done).toBe(true);
  expect(readFileSync(knobLedgerPath(root), 'utf8').trim().split('\n').map(row => JSON.parse(row)))
    .toEqual([expect.objectContaining({ from: V, to: next, by: `release-graph:${V}` })]);
});

test('failed publish keeps its approval and records the stop reason', async () => {
  const path = join(root, 'config.json');
  const raw = JSON.stringify({ release: { graph: { mode: 'live', version: V } } });
  writeFileSync(path, raw);
  exits.publish = 1;
  const d: ExecDeps = { ...deps('live'), graphConfigPath: path,
    flipBoard: () => ({ kind: 'flipped', previous: V, current: '0.4.17' }) };
  at(CLOCK.publishAt);
  for (let i = 0; i < 40 && !loadRun(root, V)?.hardStop; i++) {
    await tickRelease(V, d);
    advance(1);
  }
  expect(readLedger(root, V)).toContainEqual(expect.objectContaining({ kind: 'hard-stop', step: 'publish', reason: 'publish exited 1' }));
  expect(readFileSync(path, 'utf8')).toBe(raw);
});

describe('another process moves origin/main while the release fetches it', () => {
  // The real step command in a real shell; only git is a stand-in. It refuses the first `refusals` fetches and stops the step at `worktree`.
  const run = (step: 'cut' | 'docs', refusals: number, shell: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-fetch-')), log = join(dir, 'git.log');
    try {
      writeFileSync(join(dir, 'git'), `#!/bin/sh\necho "$1" >> ${log}\n[ "$1" = fetch ] || exit 7\n[ "$(grep -c fetch ${log})" -gt ${refusals} ] || { echo "error: cannot lock ref 'refs/remotes/origin/main'" >&2; exit 1; }\n`, { mode: 0o755 });
      const files = { notesFile: join(dir, 'notes.md'), prepDir: join(dir, 'home', 'prepared') };
      const cmd = releaseSteps(V, CLOCK, files, { ...OPTS, repo: dir } as never).find(s => s.id === step)!.cmd!;
      spawnSync(shell, ['-c', cmd], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FETCH_RETRY_SEC: '0' }, encoding: 'utf8' });
      return readFileSync(log, 'utf8').trim().split('\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  for (const step of ['cut', 'docs'] as const) {
    test(`${step}: two refused fetches, then the step goes on`, () => {
      expect(run(step, 2, '/bin/sh').slice(0, 4)).toEqual(['fetch', 'fetch', 'fetch', 'worktree']);
    });
  }
  test('a fetch that never works stops the cut after five tries, before any worktree', () => {
    expect(run('cut', 99, '/bin/sh')).toEqual(['fetch', 'fetch', 'fetch', 'fetch', 'fetch']);
  });
});

test('install parts use the signed release package and a failed upload alerts without stopping a normal release', async () => {
  const version = '0.4.27';
  const run = createRun(root, { version, quick: true, profile: 'normal', clock: CLOCK, prepDir: join(root, 'prepared') }, now, OPTS);
  const plan = stepsFor(run, OPTS);
  const part = plan.find(s => s.id === 'install-parts')!;
  expect(part.needs).toEqual(['publish', 'desktop-win-sign']);
  expect(part.hard).toBe(false);
  expect(part.cmd).toContain('/prepared/dist/elanous.tgz');
  for (const [id, step] of Object.entries(run.steps)) if (id !== 'install-parts') { step.status = 'done'; step.by = 'graph'; step.exit = 0; }
  saveRun(root, run);
  exits['install-parts'] = 1;
  exitLogs['install-parts'] = 'curl: Could not resolve host\nerror: api_key=sk-abcdefghijklmnopqrstuvwxyz0123456789';
  await tickRelease(version, deps('live'));
  await tickRelease(version, deps('live'));
  // the same retry as every other step first, and nobody is told yet
  const waiting = loadRun(root, version)!;
  expect(waiting.steps['install-parts']?.retryAfter).toBeTruthy();
  expect(waiting.steps['install-parts']?.status).not.toBe('done');
  expect(desktopReleaseWarning(waiting)).toBeUndefined();
  now = new Date(now.getTime() + 60 * 60_000);
  await tickRelease(version, deps('live'));
  await tickRelease(version, deps('live'));
  const updated = loadRun(root, version)!;
  expect(updated.steps['install-parts']?.by).toBe('graph(soft-fail)');
  expect(updated.hardStop).toBeNull();
  const cards = readLedger(root, version).filter(r => r.kind === 'card' && r.key === 'soft:install-parts');
  expect(cards).toHaveLength(1);
  expect(String(cards[0]!.body)).toContain('curl: Could not resolve host');
  expect(String(cards[0]!.body)).toContain(version);
  expect(String(cards[0]!.body)).toContain('doctor-remedy-publish.ts --package');
  expect(desktopReleaseWarning(updated)).toContain(`Windows install parts of ${version} are missing`);
  // made by hand later: the summary is quiet again, and no other step changed
  const marked = markDone(root, version, 'install-parts', 'OP', 'published-by-hand', now, OPTS);
  expect(desktopReleaseWarning(marked)).toBeUndefined();
  expect(Object.values(marked.steps).every(s => s.status === 'done')).toBe(true);
});

test('from 0.4.33 the install part is made before publish, and publish does not wait for it', () => {
  const plan = (version: string) => stepsFor({ version, quick: true, clock: CLOCK, notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS);
  const steps = plan('0.4.33'), find = (id: string) => steps.find(s => s.id === id)!;
  expect(find('install-parts-build')).toMatchObject({ needs: ['desktop-win-sign'], hard: false });
  expect(find('install-parts').needs).toEqual(['publish', 'desktop-win-sign', 'install-parts-build']);
  expect(steps.filter(s => s.needs.includes('install-parts-build')).map(s => s.id)).toEqual(['install-parts']);
  expect(plan('0.4.32').map(s => s.id)).not.toContain('install-parts-build');
});

test('the line for the mail is the first error of the log, without secrets', () => {
  expect(firstErrorLine('packing\nerror: Could not resolve: "../x.json"\nerror: later')).toBe('error: Could not resolve: "../x.json"');
  expect(firstErrorLine('error: token ghp_abcdefghijklmnopqrstuvwxyz0123456789 refused')).not.toContain('abcdefghijklmnop');
  expect(firstErrorLine('Blocked 3 postinstalls. Run `bun pm untrusted` for details.\n670 packages installed\nerror: the service in one file: 12 problems')).toBe('error: the service in one file: 12 problems');
  expect(firstErrorLine('all fine')).toBeUndefined();
});

describe('a cut that a failed rehearsal holds (HELD-CUT-CANNOT-BE-MARKED-DONE)', () => {
  const receipt = (productFailures: string[]) => {
    mkdirSync(dirname(rehearsalReceiptPath(V, root)), { recursive: true });
    writeFileSync(rehearsalReceiptPath(V, root), JSON.stringify({ version: V, ok: !productFailures.length, productFailures, rehearsalFaults: [] }));
  };
  const waive = () => writeFileSync(rehearsalWaiverPath(V, root), 'signed-waiver OP accepted for this cut\n');
  const read = (path: string) => { try { return JSON.parse(readFileSync(path, 'utf8')) as unknown; } catch { return { sha: SHA, ok: true }; } };
  const tick = async (minutes: number) => { for (let m = 0; m < minutes; m++) { const d = deps('live'); await tickRelease(V, { ...d, probes: { ...d.probes, readJson: read } }); advance(1); } };
  const afterCut = () => started.filter(id => ['cut-push', 'notes', 'prepare', 'desktop-win-sign'].includes(id));

  test('mark, skip and --resume-mark-rest are refused with the way out, before the hold and during it; nothing after the cut starts', async () => {
    receipt(['prepare']);
    const wayOut = new RegExp(`failed at prepare.*signed-waiver OP.*rehearsal-waiver\\.txt.*run ${V} --resume cut`);
    expect(() => markDone(root, V, 'cut', 'OP', 'cut by hand', now, OPTS)).toThrow(wayOut);
    at(CLOCK.cutAt); await tick(3);
    expect(loadRun(root, V)!.hardStop?.step).toBe('cut');
    expect(() => markDone(root, V, 'cut', 'OP', 'cut by hand', now, OPTS)).toThrow(wayOut);
    expect(() => markDone(root, V, 'L-1', 'OP', 'cut by hand', now, OPTS)).toThrow(wayOut);
    expect(() => skipStep(root, V, 'cut', 'OP', 'cut by hand', now, OPTS)).toThrow(wayOut);
    expect(() => resumeFrom(root, V, 'publish', 'OP', now, OPTS, { markRest: true })).toThrow(wayOut);
    await tick(3);
    expect(loadRun(root, V)!.steps.cut!.status).toBe('pending');
    expect(afterCut()).toEqual([]);
  });

  test('the card and the call to REL offer the waiver and the resume, never the mark', async () => {
    receipt(['prepare']);
    at(CLOCK.cutAt); await tick(1);
    const about = mail.filter(m => m.body.includes('real cut held'));
    expect(about.map(m => m.to).sort()).toEqual(['OP', 'REL']);
    for (const { body } of about) {
      expect(body).toContain(rehearsalWaiverPath(V, root));
      expect(body).toContain(`eln release graph run ${V} --resume cut`);
      expect(body).not.toContain('graph mark');
    }
  });

  test('with a signed waiver the mark is taken; a cut nobody holds is marked as before', () => {
    receipt(['prepare']); waive();
    expect(markDone(root, V, 'cut', 'OP', 'cut by hand', now, OPTS).steps.cut!.status).toBe('done');
    // A second word about a cut that is already done changes nothing and is not refused.
    rmSync(rehearsalWaiverPath(V, root));
    expect(markDone(root, V, 'cut', 'REL', 'seen', now, OPTS).steps.cut!.status).toBe('done');
  });

  test('a repaired and remeasured failure needs the resume only', async () => {
    receipt(['prepare']); at(CLOCK.cutAt); await tick(2);
    receipt([]); resumeFrom(root, V, 'cut', 'OP', now, OPTS); await tick(1);
    expect(started).toContain('cut');
  });
});
