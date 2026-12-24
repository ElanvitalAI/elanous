// CUT-TAKES-THE-MEASURED-COMMIT — the real graph tick on a real temporary repository. The cut command itself runs up to its worktree.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scheduleGraphTick } from '../cli/release-graph-cli.js';
import { checkMainWebBuild } from '../land-graph/train/main-web-build.js';
import { measuredCutCommit } from './cut-commit.js';
import { createRun, defaultHandCut, loadRun, readLedger, tickRelease, type ExecDeps } from './release-graph-exec.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const V = '0.4.99', CUT = '2026-12-24T19:00:00.000Z';
const CLOCK = { rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: CUT, publishAt: '2026-12-24T21:00:00.000Z' };

/** main = five commits, c[0] the oldest, one landing each 10 minutes; the last one lands a minute before the cut. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'cut-commit-')); roots.push(root);
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), wt = join(root, 'cut'), rail = join(root, 'land-rail');
  mkdirSync(repo); mkdirSync(rail);
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid'); git('remote', 'add', 'origin', remote);
  const c = [4, 3, 2, 1, 0].map(n => {
    const at = new Date(Date.parse(CUT) - (n * 10 + 1) * 60_000).toISOString();
    execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', `landing ${n}`], { env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } });
    return git('rev-parse', 'HEAD');
  });
  git('push', '-q', '-u', 'origin', 'main');
  const mail: string[] = [], started: string[] = [];
  const w = { root, repo, wt, c, mail, started, now: new Date(Date.parse(CUT) + 60_000), git,
    green: (...passed: string[]) => writeFileSync(join(rail, 'installable-main.json'), JSON.stringify({ head: passed.at(-1), passed })),
    built: (what: 'web' | 'desktop', row: object) => writeFileSync(join(rail, `${what}-build.json`), JSON.stringify({ at: CUT, ...row })),
    /** Where the cut really started: HEAD of its worktree. */
    cut: () => existsSync(wt) ? execFileSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : null };
  const deps: ExecDeps = {
    now: () => w.now, stateRoot: root, mode: () => 'live', detect: async () => null, alive: () => false,
    probes: { now: () => w.now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [], cells: async () => [],
      idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
    start: (step, cmd, logPath, rcPath) => {
      started.push(step.id);
      const run = step.id === 'cut' ? spawnSync('sh', ['-c', cmd.slice(0, cmd.indexOf(' && cd ', cmd.indexOf('worktree add')))], { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' };
      writeFileSync(logPath, run.stdout + run.stderr); writeFileSync(rcPath, `${run.status}\n`); return 100 + started.length;
    },
    post: (_to, _kind, body) => { mail.push(body); return `msg#${mail.length}`; },
    planOptions: { seatState: root, repo, worktree: wt, instanceRoot: root, cli: 'synthetic' },
    handCut: defaultHandCut({ worktree: () => wt }), cutCommit: now => measuredCutCommit(root, repo, now),
  };
  const run = () => createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir: join(root, 'home', 'prep'), by: 'sim' }, w.now);
  return Object.assign(w, { deps, run, tick: () => tickRelease(V, deps) });
}

test('an unmeasured tip is not cut: the newest green commit is, and the ledger and the card say how far behind main it is', async () => {
  const w = world(); w.green(w.c[1]!, w.c[2]!); w.built('web', { ok: true, commit: w.c[3] }); w.built('desktop', { ok: true, commit: w.c[3] });
  w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[2]!);
  expect(loadRun(w.root, V)!.steps.cut!.cutFrom).toBe(w.c[2]!);
  expect(readLedger(w.root, V).find(r => r.kind === 'cut-from')).toMatchObject({ sha: w.c[2], tip: w.c[4], behind: 2 });
  expect(w.mail.filter(m => m.includes('2 commits behind main'))).toHaveLength(1);
});

test('a green commit whose web screen or desktop program does not build is passed by', async () => {
  for (const what of ['web', 'desktop'] as const) {
    const w = world(); w.green(w.c[1]!, w.c[2]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
    w.built(what, { ok: false, commit: w.c[3], broken: { after: w.c[1] } });
    w.run(); await w.tick();
    expect([what, w.cut()]).toEqual([what, w.c[1]!]);
  }
});

test('with no commit known to build, the cut waits with one card and starts by itself, once', async () => {
  const w = world(); w.green(w.c[2]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] });
  w.run(); await w.tick(); await w.tick();
  expect([w.cut(), w.started.includes('cut'), w.mail.filter(m => m.includes('The cut waits')).length]).toEqual([null, false, 1]);
  w.built('desktop', { ok: true, commit: w.c[3] });
  await w.tick(); await w.tick();
  expect([w.cut(), w.started.filter(s => s === 'cut').length]).toEqual([w.c[3]!, 1]);
});

test('an old measured commit with newer landings behind it waits; a quiet main does not', async () => {
  const w = world(); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
  w.now = new Date(Date.parse(CUT) + 200 * 60_000);
  w.green(w.c[3]!); w.run(); await w.tick();
  expect([w.cut(), w.mail.some(m => m.includes('1 commits behind main (limit 180 min)'))]).toEqual([null, true]);
  w.green(w.c[3]!, w.c[4]!); await w.tick();
  expect(w.cut()).toBe(w.c[4]!);
});

test('after hours of landings that only changed documents, the cut goes on without a new build', async () => {
  const w = world(); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[2] }); w.green(w.c[2]!, w.c[4]!);
  w.now = new Date(Date.parse(CUT) + 300 * 60_000);
  await checkMainWebBuild(w.root, w.c[4]!, { clock: () => w.now, changed: () => ['docs/a.md'], build: async () => { throw new Error('built'); } }, 'desktop');
  w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[4]!);
});

test('a cut made by hand is adopted whatever was measured', async () => {
  const w = world(); w.git('worktree', 'add', '-q', '--detach', w.wt, w.c[4]!);
  w.run(); mkdirSync(join(w.root, 'release', V), { recursive: true }); mkdirSync(join(w.root, 'home'), { recursive: true });
  let adopted = false;
  w.deps.handCut = () => { adopted = true; return { kind: 'adopt', sha: w.c[4]!, worktree: w.wt, ref: 'hand' }; };
  await w.tick();
  expect([adopted, w.started.includes('cut'), loadRun(w.root, V)!.steps.cut!.status]).toEqual([true, false, 'done']);
});

test('an hour before the cut, OP is told once which commit it would take or why it would wait', async () => {
  for (const good of [true, false]) {
    const w = world(); w.green(w.c[1]!); w.built('web', { ok: true, commit: w.c[4] }); if (good) w.built('desktop', { ok: true, commit: w.c[4] });
    const look = (min: number) => { w.now = new Date(Date.parse(CUT) - min * 60_000); return scheduleGraphTick({ stateRoot: w.root, version: V, d: w.deps, schedule: () => ({ version: V, ...CLOCK }) as never }); };
    await look(70); const before = w.mail.filter(m => m.includes('the cut at')).length;
    await look(59); await look(57);
    const told = w.mail.filter(m => m.includes('the cut at'));
    expect([before, told.length, told[0]!.includes(good ? `would take ${w.c[1]!.slice(0, 12)}` : 'would wait: no commit of main')]).toEqual([0, 1, true]);
    expect(w.started).toEqual([]);
  }
});
