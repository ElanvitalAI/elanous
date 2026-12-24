// MIRROR-KEEPS-ITS-BASE (12-23): t1 runs every few minutes with about 1,000 files, and each run copied the whole t2 base (110,000 files) for
// the mirror again. It took over 15 minutes, six of seven were cut, and nobody could be sure the standby's mirror was a current one.
// The real script, rsync and SQLite on a temp home. Its runs: the base is copied once per t2 generation and working copy, a changed file
// in one copy leaves the t2 original and the other copy alone, and a damaged copy is refused before it replaces the good mirror.
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export function runMirrorTurns(root: string) {
  const src = join(root, 'source'), standby = join(root, 'standby'), mirror = join(root, 'mirror'), bin = join(root, 'bin'), log = join(root, 'rsync.log');
  const base = (tag: string, files: Record<string, string>) => {
    const dir = join(standby, 't2', tag, 'elanous');
    mkdirSync(join(dir, 'loops'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const db = new Database(join(dir, 'loops/run.db')); db.exec('CREATE TABLE t (v); INSERT INTO t VALUES (1)'); db.close();
    rmSync(join(standby, 't2/latest'), { force: true }); symlinkSync(tag, join(standby, 't2/latest'));
    return dir;
  };
  const first = base('one', { 'loops/kept.json': 'base kept', 'loops/both.json': 'base both' });
  mkdirSync(join(src, 'loops'), { recursive: true }); mkdirSync(bin);
  writeFileSync(join(src, 'loops/both.json'), 'newest both'); writeFileSync(join(src, 'loops/only.json'), 'newest only');
  const real = spawnSync('bash', ['-c', 'type -P rsync'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'rsync'), `#!/bin/sh\necho "$@" >> '${log}'\ncase "$*" in *t1/latest/elanous/*) if [ -n "$CUT_T1" ]; then '${real}' --exclude='*.json' "$@"; exit 1; fi ;; esac\nexec '${real}' "$@"\n`, { mode: 0o700 });
  const graph = join(root, 'graph.json');
  writeFileSync(graph, JSON.stringify([{ host: 'host-b', path: 'loops', tags: ['backup', 't1', 'path'] }]));
  /** One t1 run: did it copy the whole base, and what did the mirror step say. */
  const run = (env: Record<string, string> = {}) => {
    writeFileSync(log, '');
    const r = spawnSync('bash', [resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh'), 't1'], { cwd: root, encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, NODE_ENV: 'test', HQ_BACKUP_SUPERVISED: '1', HQ_FORCE_APPLY_MIRROR: '1',
      HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_PEER: 'host-b', HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_STANDBY_ROOT: standby, HQ_BACKUP_STANDBY_SEAT_STATE: '', HQ_BACKUP_MIRROR: mirror, HQ_BACKUP_WORK: join(root, 'work'), HQ_BACKUP_LEDGER: join(root, 'work/LEDGER.tsv'), ...env } });
    const out = r.stdout + r.stderr, whole = /\/t2\/[^/\s]+\/elanous\/ /u.test(readFileSync(log, 'utf8'));
    return [whole ? 'whole base' : 'changes only', /mirror=\w+ dbs=\d+\/\d+|t1 SAME-CONTENT/.exec(out)?.[0] ?? out.slice(-300)].join(' · ');
  };
  const text = (dir: string, name: string) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null;
  const files = () => ['kept', 'both', 'only', 'new', 'fresh'].map(name => text(mirror, `loops/${name}.json`));
  const hash = () => createHash('sha256').update(readFileSync(join(first, 'loops/kept.json'))).digest('hex');

  const turns = [run(), run(), run()], laid = files(), before = hash();
  appendFileSync(join(mirror, 'loops/kept.json'), ' changed here'); // in place: only this copy may change
  const alone = { originalHashSame: hash() === before, otherCopy: text(`${mirror}.incoming`, 'loops/kept.json') };
  rmSync(join(src, 'loops/both.json')); rmSync(join(src, 'loops/only.json')); writeFileSync(join(src, 'loops/new.json'), 'new');
  const dropped = { said: run(), files: files() }, stamp = text(mirror, '.mirror-applied');
  writeFileSync(join(`${mirror}.incoming`, 'loops/run.db'), 'not a database');
  const damaged = { said: run(), goodMirrorStays: text(mirror, '.mirror-applied') === stamp, files: files() }, mended = run();
  // A run that is cut while it lays t1 down, then a t1 without that file: what the older t1 brought must not come back.
  run(); // both copies hold new.json
  rmSync(join(src, 'loops/new.json')); writeFileSync(join(src, 'loops/later.json'), 'later');
  const cut = run({ CUT_T1: '1' }).includes('mirror='), afterCut = { said: run(), files: files() };
  // The same content again: the mirror's own databases are still read, and a damaged one is replaced.
  const same = { HQ_FORCE_APPLY_MIRROR: '0' }, calm = run(same);
  writeFileSync(join(mirror, 'loops/run.db'), 'not a database');
  const repaired = [run(same), run(same)];
  // A database that is gone from the mirror is no better than a damaged one. The other copy still is the damaged one from above: it is
  // refused first, and the next run lays the whole base.
  rmSync(join(mirror, 'loops/run.db'));
  const gone = [run(same), run(same), run(same), existsSync(join(mirror, 'loops/run.db'))];
  // A packed copy left in its place counts only when it unpacks to a sound database. (The other copy lost its own in the step before: refused, then the whole base.)
  rmSync(join(mirror, 'loops/run.db')); writeFileSync(join(mirror, 'loops/run.db.zst'), 'not a packed database');
  const packed = [run(same), run(same), existsSync(join(mirror, 'loops/run.db'))];
  base('two', { 'loops/fresh.json': 'fresh' });
  return { turns, laid, alone, dropped, damaged, mended, cut, afterCut, calm, repaired, gone, packed, next: { said: run(), files: files() } };
}

const kept = ['base kept', 'base both', null, 'new', null];
export const mirrorTurnsWanted: ReturnType<typeof runMirrorTurns> = {
  turns: ['whole base · mirror=applied dbs=1/1', 'whole base · mirror=applied dbs=1/1', 'changes only · mirror=applied dbs=1/1'],
  laid: ['base kept', 'newest both', 'newest only', null, null], alone: { originalHashSame: true, otherCopy: 'base kept' },
  dropped: { said: 'changes only · mirror=applied dbs=1/1', files: kept },
  damaged: { said: 'changes only · mirror=REFUSED dbs=0/1', goodMirrorStays: true, files: kept },
  mended: 'whole base · mirror=applied dbs=1/1',
  cut: false, afterCut: { said: 'changes only · mirror=applied dbs=1/1', files: ['base kept', 'base both', null, null, null] },
  calm: 'changes only · t1 SAME-CONTENT', repaired: ['changes only · mirror=applied dbs=1/1', 'changes only · t1 SAME-CONTENT'],
  gone: ['changes only · mirror=REFUSED dbs=0/1', 'whole base · mirror=applied dbs=1/1', 'changes only · t1 SAME-CONTENT', true],
  packed: ['changes only · mirror=REFUSED dbs=0/1', 'whole base · mirror=applied dbs=1/1', true],
  next: { said: 'whole base · mirror=applied dbs=1/1', files: [null, null, null, null, 'fresh'] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MIRROR-KEEPS-ITS-BASE',
  title: 'Standby mirror copies t2 base once per generation and working copy, then writes only t1 changes',
  async run(ctx) {
    const seen = runMirrorTurns(join(ctx.universeRoot, 'mirror-turns'));
    ctx.recorder.event('mirror', seen);
    return Bun.deepEquals(seen, mirrorTurnsWanted) ? { ok: true } : { ok: false, reason: 'the mirror did not keep its base, its files apart or the good copy', diff: JSON.stringify(seen) };
  },
}];
