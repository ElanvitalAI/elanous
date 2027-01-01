// CUT-TAKES-THE-MEASURED-COMMIT — the real graph tick on a real temporary repository. The cut command itself runs up to its worktree.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerReleaseGraphCommands, scheduleGraphTick } from '../cli/release-graph-cli.js';
import { checkMainWebBuild } from '../land-graph/train/main-web-build.js';
import { clearCutCommit, measuredCutCommit, nameCutCommit } from './cut-commit.js';
import { createRehearsal, createRun, defaultHandCut, loadRun, readLedger, rehearsalKey, rehearsalSteps, tickRelease, type ExecDeps } from './release-graph-exec.js';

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
    handCut: defaultHandCut({ worktree: () => wt }), cutCommit: (now, version) => measuredCutCommit(root, repo, now, version),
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

test('CUT-TAKES-THE-NAMED-COMMIT: landings go on after the app was looked at, and the cut takes the commit that was named', async () => {
  const w = world(); w.green(w.c[0]!, w.c[1]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
  const name = (ref: string) => nameCutCommit(w.root, w.repo, V, ref, 'OP', 'the app of this commit was looked at', w.now);
  expect(() => name(w.c[2]!)).toThrow('was not measured green');
  w.git('checkout', '-q', '-b', 'side', w.c[0]!); w.git('commit', '-q', '--allow-empty', '-m', 'side');
  expect(() => name('side')).toThrow('is not on main');
  expect(name(w.c[1]!.slice(0, 12)).sha).toBe(w.c[1]!);
  w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[1]!);
  expect(readLedger(w.root, V).find(r => r.kind === 'cut-from')).toMatchObject({ sha: w.c[1], behind: 3, named: { by: 'OP' } });
  expect(w.mail.some(m => m.includes('the commit OP named'))).toBe(true);
});

test('a named commit that cannot be cut any more never stops the release: the newest measured one is cut, and the card says why', async () => {
  for (const spoil of [
    (w: ReturnType<typeof world>) => w.built('web', { ok: true, commit: w.c[4], broken: { after: w.c[0], until: w.c[2] } }),
    (w: ReturnType<typeof world>) => w.green(w.c[3]!), // measured again, and red this time
    (w: ReturnType<typeof world>) => writeFileSync(join(w.root, 'release', V, 'cut-from.json'), '{'),
  ]) {
    const w = world(); w.green(w.c[1]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
    nameCutCommit(w.root, w.repo, V, w.c[1]!, 'OP', 'looked at', w.now);
    spoil(w); w.run(); await w.tick();
    expect(w.cut()).toBe(w.c[3]!);
    expect(w.mail.filter(m => m.includes('Not the one that was named'))).toHaveLength(1);
  }
});

test('a cleared name leaves the cut as it was before', async () => {
  const w = world(); w.green(w.c[1]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
  nameCutCommit(w.root, w.repo, V, w.c[1]!, 'OP', 'looked at', w.now); clearCutCommit(w.root, V);
  w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[3]!);
  expect(readLedger(w.root, V).find(r => r.kind === 'cut-from')).not.toHaveProperty('named');
});

test('eln release graph cut-from names, refuses and clears', async () => {
  const w = world(); w.green(w.c[1]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
  const cli = async (...args: string[]) => {
    const said: string[] = [], write = process.stdout.write, code = process.exitCode;
    process.stdout.write = ((chunk: string) => { said.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const program = new Command().exitOverride(); registerReleaseGraphCommands(program.command('release'), { stateRoot: w.root, exec: () => w.deps });
      await program.parseAsync(['node', 'elanous', 'release', 'graph', 'cut-from', V, ...args, '--by', 'OP', '--json']);
      return JSON.parse(said.join('')) as { ok: boolean; error?: string };
    } finally { process.stdout.write = write; process.exitCode = code ?? 0; }
  };
  expect(await cli(w.c[2]!, '--reason', 'x')).toMatchObject({ ok: false, error: expect.stringContaining('was not measured green') });
  expect(await cli(w.c[1]!, '--reason', 'looked at')).toMatchObject({ ok: true, cutFrom: { sha: w.c[1] } });
  expect(await cli('--clear')).toMatchObject({ ok: true, cutFrom: null });
  await cli(w.c[1]!, '--reason', 'looked at'); w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[1]!);
  expect(await cli('--clear')).toMatchObject({ ok: false, error: expect.stringContaining('was already cut') });
});

test('REHEARSAL-TAKES-THE-NAMED-COMMIT: the rehearsal cuts the commit that was named; unnamed, cleared or unusable, it cuts the tip as before', async () => {
  for (const [named, spoil, want] of [[true, false, 1], [false, false, 4], [true, true, 4]] as const) {
    const w = world(); w.green(w.c[1]!, w.c[3]!); w.built('web', { ok: true, commit: w.c[4] }); w.built('desktop', { ok: true, commit: w.c[4] });
    if (named) nameCutCommit(w.root, w.repo, V, w.c[1]!, 'OP', 'looked at', w.now);
    if (spoil) w.green(w.c[3]!); // measured again, and red this time
    createRehearsal(w.root, { version: V, clock: { ...CLOCK, rehearsalAt: CUT } }, w.now, w.deps.planOptions);
    await tickRelease(rehearsalKey(V), w.deps);
    const at = execFileSync('git', ['-C', join(w.repo, '.claude', 'wt', `release-${V}-rehearsal`), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect([named, spoil, w.c.indexOf(at)]).toEqual([named, spoil, want]);
    expect(readLedger(w.root, rehearsalKey(V)).find(r => r.kind === 'cut-from')).toMatchObject({ rehearsal: true, sha: w.c[want] });
    expect(w.mail.filter(m => m.includes('The cut takes'))).toEqual([]);
  }
});

test('rehearsal steps accept PlanPaths and derive the rehearsal worktree from the requested repo', () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-paths-')); roots.push(root);
  const repo = join(root, 'repo');
  const worktree = join(root, 'cut-worktree');
  const steps = rehearsalSteps(V, CLOCK, { notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, { repo, worktree, instanceRoot: root });
  expect(steps.find(step => step.id === 'cut')?.cmd).toContain(join(repo, '.claude', 'wt', `release-${V}-rehearsal`));
});

test('CUT-KNOWS-WHAT-IT-LEAVES-BEHIND: a cut older than the newest green main names the landings it leaves behind before it cuts', async () => {
  const w = world();
  // c[1] and c[3] are measured green, c[3] is the newest green main, but c[2]..c[3] has desktop broken so cut takes c[1]
  w.green(w.c[1]!, w.c[3]!);
  w.built('web', { ok: true, commit: w.c[4] });
  w.built('desktop', { ok: false, commit: w.c[3], broken: { after: w.c[1] } });
  const got = measuredCutCommit(w.root, w.repo, w.now, V);
  expect('sha' in got).toBe(true);
  if ('sha' in got) {
    expect(got.sha).toBe(w.c[1]!);
    expect(got.newestGreen).toBe(w.c[3]!);
    expect(got.leftBehind?.map(l => l.sha)).toEqual([w.c[2]!, w.c[3]!]);
  }
  w.run(); await w.tick();
  expect(w.cut()).toBe(w.c[1]!);
  const cutCard = w.mail.find(m => m.includes('Leaves behind 2 green landing(s)'));
  expect(cutCard).toBeDefined();
  expect(cutCard).toContain(w.c[2]!.slice(0, 12));
  expect(cutCard).toContain(w.c[3]!.slice(0, 12));
  expect(readLedger(w.root, V).find(r => r.kind === 'cut-from')).toMatchObject({
    sha: w.c[1]!,
    newestGreen: w.c[3]!,
    leftBehind: [{ sha: w.c[2]!, title: 'landing 2' }, { sha: w.c[3]!, title: 'landing 1' }],
  });
});
