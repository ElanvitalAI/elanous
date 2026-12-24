import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tickDeps } from './trigger-cli.js';
import { claimLaunch, finishLaunch, loadRunTimeoutPolicy, recordLaunchPid } from './trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from './trigger-registry.js';
import { tickAlive } from './tick-process.js';
import { foldedWindows } from './trigger-ledger-read.js';

const repo = resolve(import.meta.dir, '../..');
const t0 = Date.parse('2026-12-23T01:00:00Z');
const iso = (n: number) => new Date(t0 + n * 1000).toISOString();
const fake = (code: string) => { const e = new Error(code) as NodeJS.ErrnoException; e.code = code; throw e; };

test('a failed group hold at its deadline, failed stop, restart and racing processes retain records and launch once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'group-recovery-'));
  const db = openTriggerRegistry(root);
  let now = 0;
  let failStop = true;
  let alive = true;
  let stopped = 0;
  try {
    expect(foldedWindows(join(root, 'missing'), iso(0))).toBeNull();
    const decl = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
    const id = 'sim-unrelated';
    registerTrigger(db, { ...decl, graphId: id, owner: 'SIM', group: 'SIM' }, { now: new Date(iso(now)), packageRoot: repo });
    const deps = { ...tickDeps({ now: () => new Date(iso(now)), postCard: async () => 'card', launcher: {
      root: repo, timeouts: loadRunTimeoutPolicy(), alive: (pid: number) => pid === 10000 && alive,
      stop: () => { stopped++; if (failStop) throw Error('unknown process state'); alive = false; return 'stopped'; },
      start: async () => ({ pid: 10001, pidStartedAt: iso(now) }),
    } }, repo, root), tickLimit: 1, tickShort: undefined, tickStages: new Map() };
    await tickTriggers(db, deps, { only: id });
    const timeoutSec = Number("900"); // scenario literal: 15-minute job deadline
    claimLaunch(db, { runId: 'bad', graphId: 'sim-bad', window: iso(0), attempt: 1, launchKey: 'bad', graphPath: join(repo, 'graphs/triggers/judge-butler.yaml'), startedAt: iso(0), timeoutSec, inputJson: '{}' });
    recordLaunchPid(db, 'bad', 10000, iso(0));
    finishLaunch(db, 'bad', 'failed', iso(0), 'failure remains');
    db.query('INSERT INTO tick_groups VALUES (?, ?, ?, ?)').run('bad', 'sim-bad', 10000, iso(0));
    now = 900;
    requestFire(db, id, new Date(iso(now)));
    await tickTriggers(db, deps, { only: id });
    expect(stopped).toBe(0);
    expect(db.query('SELECT count(*) AS n FROM tick_groups').get()).toEqual({ n: 1 });
    now = 901;
    await tickTriggers(db, deps, { only: id });
    expect(stopped === 0).toBe(false);
    expect(db.query('SELECT count(*) AS n FROM tick_groups').get()).toEqual({ n: 1 });
    expect(db.query("SELECT status, error FROM graph_trigger_launches WHERE run_id='bad'").get()).toEqual({ status: 'failed', error: 'failure remains' });
    // Reopen the registry as if this process died while the stop was unresolved.
    db.close();
    writeFileSync(join(root, 'alive'), 'alive');
    const worker = join(import.meta.dir, 'fixtures', 'trigger-group-recovery-worker.ts');
    const run = () => new Promise<number | null>((done, reject) => {
      const p = spawn(process.execPath, [worker, root, id, iso(960)], { stdio: 'ignore' });
      p.once('error', reject); p.once('exit', done);
    });
    expect(await Promise.all([run(), run()])).toEqual([0, 0]);
    expect(readFileSync(join(root, 'starts'), 'utf8').trim().split('\n')).toEqual([id]);
    const reopened = openTriggerRegistry(root);
    try {
      expect(reopened.query("SELECT status, error FROM graph_trigger_launches WHERE run_id='bad'").get()).toEqual({ status: 'failed', error: 'failure remains' });
      expect(reopened.query("SELECT count(*) AS n FROM graph_trigger_launches WHERE graph_id=? AND status='running'").get(id)).toEqual({ n: 1 });
      expect(reopened.query("SELECT count(*) AS n FROM tick_groups WHERE id='bad'").get()).toEqual({ n: 0 });
    } finally { reopened.close(); }
    expect(await run()).toBe(0);
    expect(readFileSync(join(root, 'starts'), 'utf8').trim().split('\n')).toEqual([id]);
  } finally { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); }
});

test('process liveness fails closed on unknown access on Linux, macOS and Windows', () => {
  const started = iso(0), birth = () => t0;
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    expect(tickAlive(10000, started, platform, () => fake('EPERM'), birth)).toBe(true);
    expect(tickAlive(10000, started, platform, () => fake('ESRCH'), birth)).toBe(false);
  }
  expect(tickAlive(10000, started, 'darwin', () => true, () => t0 + 60_000)).toBe(false);
  expect(tickAlive(0, started, 'win32', () => true, birth)).toBe(false);
});
