// LOOP-STATUS-ROOT-ISOLATION (0.4.9 P0) — the five failure paths of the loop-check.json producer, in a throwaway test
// universe (mkdtemp). ① one unreadable / invalid loop root is isolated and the others are still aggregated · ② a failed
// write keeps the previous valid file (temp + rename, never 0 bytes) · ③ concurrent writers never publish a broken file ·
// ④ a writer killed mid-update leaves no partial file and the next tick publishes valid JSON · ⑤ an empty root aggregates
// without a crash. No module mocks: failures are injected through publishJsonAtomic's file operations or real processes.
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inventoryCrontab, listSchedules, openSchedulesDb } from '../domains/schedule-registry.js';
import { checkLoops, countLoopStates, publishJsonAtomic } from './checker.js';
import { listAllLoops } from './registry.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    try { chmodSync(join(root, 'graphs', 'unreadable.yaml'), 0o644); } catch { /* not every universe has it */ }
    rmSync(root, { recursive: true, force: true });
  }
});

function universe(): string {
  const root = mkdtempSync(join(tmpdir(), 'loop-check-iso-'));
  roots.push(root);
  return root;
}

const now = new Date('2026-12-08T00:00:00Z');
const checker = resolve(import.meta.dir, 'checker.ts');

function aggregate(root: string, crontab: string[]) {
  const db = openSchedulesDb(join(root, 'schedules.db'));
  try {
    inventoryCrontab(db, { crontab: crontab.join('\n') + '\n' });
    const entries = listAllLoops({ root, stateRoot: root, now, schedules: listSchedules(db) });
    const results = checkLoops(entries, now);
    return { results, counts: countLoopStates(results), scope: 'registry' as const };
  } finally { db.close(); }
}

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const temps = (dir: string) => readdirSync(dir).filter(name => name.endsWith('.tmp'));

test('① a bad loop root (invalid declared root · unreadable graph) is isolated; the other loops are aggregated', () => {
  const root = universe();
  mkdirSync(join(root, 'graphs'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'daily.yaml'), "graph_id: daily\nloop:\n  title: Daily\n  owner: OP\n  trigger:\n    cron: '*/10 * * * *'\n");
  writeFileSync(join(root, 'graphs', 'plugin-scout.yaml'),
    "graph_id: plugin-scout\nloop:\n  title: Plugin scout\n  root: 플러그인정책\n  trigger:\n    cron: '*/30 * * * *'\n");
  writeFileSync(join(root, 'graphs', 'unreadable.yaml'), "graph_id: unreadable\nloop:\n  trigger:\n    cron: '*/5 * * * *'\n");
  chmodSync(join(root, 'graphs', 'unreadable.yaml'), 0o000);
  writeFileSync(join(root, 'graphs', 'broken.yaml'), 'graph_id: [unclosed\n');
  const report = aggregate(root, [
    `*/10 * * * * cd ${root} && bun bin/elanous.mjs graph run graphs/daily.yaml`,
    '*/15 * * * * bun scripts/seat-loop.ts --seat OP',
  ]);
  const ids = report.results.map(result => result.id);
  expect(ids).toContain('daily');
  expect(ids).toHaveLength(2); // daily ⊕ the OP seat cron — the two healthy loops
  expect(ids).not.toContain('plugin-scout');
  expect(ids).not.toContain('unreadable');
  const out = join(root, 'logs', 'loop-check.json');
  publishJsonAtomic(out, report);
  expect((readJson(out).results as unknown[]).length).toBe(report.results.length);
});

test('② a failed write keeps the previous valid file — never 0 bytes, no temp left', () => {
  const root = universe();
  const out = join(root, 'logs', 'loop-check.json');
  publishJsonAtomic(out, { results: [{ id: 'daily' }], tick: 1 });
  const before = readFileSync(out, 'utf8');
  expect(() => publishJsonAtomic(out, { results: [], tick: 2 }, {
    writeFile: (path, data) => { writeFileSync(path, data.slice(0, 3)); throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }); },
  })).toThrow('ENOSPC');
  expect(() => publishJsonAtomic(out, { tick: 3 }, { rename: () => { throw new Error('EACCES: rename refused'); } })).toThrow('EACCES');
  expect(readFileSync(out, 'utf8')).toBe(before);
  expect(readJson(out).tick).toBe(1);
  expect(temps(join(root, 'logs'))).toEqual([]);
  expect(() => publishJsonAtomic(out, undefined)).toThrow('refusing to publish an empty artifact');
  expect(readJson(out).tick).toBe(1);
});

test('③ concurrent writers: every read of the published file is complete valid JSON', async () => {
  const root = universe();
  const out = join(root, 'logs', 'loop-check.json');
  publishJsonAtomic(out, { writer: 'seed', results: [] });
  const script = join(root, 'writer.ts');
  writeFileSync(script, `import { publishJsonAtomic } from ${JSON.stringify(checker)};
const [out, writer] = process.argv.slice(2);
const results = Array.from({ length: 2000 }, (_, i) => ({ id: writer + '-' + i, state: 'alive', reason: 'x'.repeat(40) }));
for (let tick = 0; tick < 40; tick++) publishJsonAtomic(out!, { writer, tick, results });
`);
  const children = ['a', 'b', 'c', 'd'].map(writer => Bun.spawn(['bun', script, out, writer], { stdout: 'ignore', stderr: 'pipe' }));
  let reads = 0;
  let broken = 0;
  const done = Promise.all(children.map(child => child.exited));
  let finished = false;
  void done.then(() => { finished = true; });
  while (!finished) {
    const text = readFileSync(out, 'utf8');
    try { if (!text.length) broken++; else JSON.parse(text); } catch { broken++; }
    reads++;
    await Bun.sleep(1);
  }
  expect(await done).toEqual([0, 0, 0, 0]);
  expect(reads).toBeGreaterThan(0);
  expect(broken).toBe(0);
  expect((readJson(out).results as unknown[]).length).toBe(2000);
  expect(temps(join(root, 'logs'))).toEqual([]);
});

test('④ a writer killed mid-update leaves no partial file; the next tick publishes valid JSON', async () => {
  const root = universe();
  const out = join(root, 'logs', 'loop-check.json');
  publishJsonAtomic(out, { tick: 1, results: [{ id: 'daily' }] });
  const script = join(root, 'crash.ts');
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
import { publishJsonAtomic } from ${JSON.stringify(checker)};
publishJsonAtomic(process.argv[2]!, { tick: 2, results: [] }, {
  writeFile: (path, data) => { writeFileSync(path, data.slice(0, 5)); process.kill(process.pid, 'SIGKILL'); },
});
`);
  const child = Bun.spawn(['bun', script, out], { stdout: 'ignore', stderr: 'ignore' });
  expect(await child.exited).not.toBe(0);
  expect(child.signalCode).toBe('SIGKILL');
  expect(readJson(out).tick).toBe(1);
  expect(temps(join(root, 'logs')).length).toBe(1); // the killed writer's half temp — never the published name
  publishJsonAtomic(out, { tick: 3, results: [{ id: 'daily' }] });
  expect(readJson(out).tick).toBe(3);
  expect(readFileSync(out, 'utf8').length).toBeGreaterThan(0);
});

test('⑤ an empty loop root (no graphs dir · empty graphs dir) aggregates without a crash and publishes valid JSON', () => {
  for (const withGraphsDir of [false, true]) {
    const root = universe();
    if (withGraphsDir) mkdirSync(join(root, 'graphs'), { recursive: true });
    const empty = aggregate(root, []);
    expect(empty.results).toEqual([]);
    const withSeat = aggregate(root, ['*/15 * * * * bun scripts/seat-loop.ts --seat OP']);
    expect(withSeat.results.length).toBeGreaterThan(0);
    const out = join(root, 'logs', 'loop-check.json');
    publishJsonAtomic(out, empty);
    expect(readJson(out)).toMatchObject({ results: [], scope: 'registry' });
    expect(existsSync(out) && readFileSync(out, 'utf8').length > 0).toBe(true);
  }
});

test('⑥ the real listAllLoops re-read fails for one graph → that loop stays, losing only its header selection fields', () => {
  // listLoops reads every graph first; listAllLoops then re-reads each graph for its optional header (host ·
  // observationCategory). The victim graph turns unreadable exactly between the two reads: listLoops gets a spread copy
  // of `opts.root`, and the re-read resolves `opts.root` again — this getter chmods the victim at that moment.
  const root = universe();
  mkdirSync(join(root, 'graphs'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'daily.yaml'),
    "graph_id: daily\nloop:\n  title: Daily\n  owner: OP\n  host: daily-host\n  observationCategory: daily.custom\n  trigger:\n    cron: '*/10 * * * *'\n");
  const victim = join(root, 'graphs', 'unreadable.yaml'); // afterEach restores its mode before cleanup
  writeFileSync(victim,
    "graph_id: victim\nloop:\n  title: Victim\n  owner: OP\n  host: victim-host\n  observationCategory: victim.custom\n  trigger:\n    cron: '*/5 * * * *'\n");
  const db = openSchedulesDb(join(root, 'schedules.db'));
  try {
    inventoryCrontab(db, { crontab: '*/15 * * * * bun scripts/seat-loop.ts --seat OP\n' });
    let reads = 0;
    const opts = { stateRoot: root, now, schedules: listSchedules(db),
      get root() { if (++reads > 1) chmodSync(victim, 0o000); return root; } };
    const entries = listAllLoops(opts);
    expect(reads).toBeGreaterThan(1); // the re-read ran after listLoops' own read
    const ids = entries.map(entry => entry.id);
    expect(ids).toContain('victim');
    expect(ids).toContain('daily');
    expect(ids).toHaveLength(3); // daily ⊕ victim ⊕ the OP seat cron
    expect(ids.some(id => id.startsWith('op-seat:'))).toBe(true);
    const kept = entries.find(entry => entry.id === 'victim')!;
    expect(kept).toMatchObject({ kind: 'graph', title: 'Victim', owner: 'OP', cron: '*/5 * * * *', observationCategory: 'graph.runner' });
    expect(kept.host).toBeUndefined(); // the declared host is a header selection field — lost with the failed re-read
    expect(entries.find(entry => entry.id === 'daily')).toMatchObject({ host: 'daily-host', observationCategory: 'daily.custom' });
    expect(checkLoops(entries, now).map(result => result.id)).toEqual(ids);
  } finally { db.close(); }
});

// ⑦ the real tree CLI (simCli spawn mode · R-LIVE10) in an isolated state/config dir and HOME — no repo file is touched.
const repoRoot = resolve(import.meta.dir, '..', '..');
const gitStatus = () => Bun.spawnSync(['git', 'status', '--porcelain', '--ignored'], { cwd: repoRoot, stdout: 'pipe' }).stdout.toString();
async function cli(root: string, args: string[]) {
  const run = await simCli(['loop', 'status', ...args], { mode: 'spawn', stateRoot: join(root, 'state'), allowPaths: [['loop', 'status']],
    timeoutMs: 150_000, env: { HOME: join(root, 'home') } });
  return { status: run.exitCode, stdout: run.stdout, stderr: run.stderr };
}

test('⑦ tree CLI `loop status --all --out` publishes JSON · `--out` without `--all` is refused · a failed publish keeps the old file', async () => {
  const before = gitStatus();
  const root = universe();
  mkdirSync(join(root, 'home'), { recursive: true });
  const out = join(root, 'pub', 'loop-check.json');

  const ok = await cli(root, ['--all', '--out', out]);
  expect(ok.status).toBe(0);
  const published = readJson(out);
  expect(Array.isArray(published.results)).toBe(true);
  expect(published).toHaveProperty('counts');
  expect(published).toHaveProperty('scope');
  expect(published).toHaveProperty('prune');
  expect(temps(join(root, 'pub'))).toEqual([]);

  const refused = join(root, 'refused', 'loop-check.json');
  const noAll = await cli(root, ['daily', '--out', refused]);
  expect(noAll.status).toBe(1);
  expect(noAll.stderr).toContain('loop status --out requires --all');
  expect(existsSync(refused)).toBe(false);

  const kept = readFileSync(out, 'utf8');
  chmodSync(join(root, 'pub'), 0o555); // the temp file cannot be created → publish fails
  try {
    const failed = await cli(root, ['--all', '--out', out]);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('loop:');
  } finally { chmodSync(join(root, 'pub'), 0o755); }
  expect(readFileSync(out, 'utf8')).toBe(kept);
  expect(temps(join(root, 'pub'))).toEqual([]);
  expect(gitStatus()).toBe(before);
}, 400_000);
