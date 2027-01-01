// HQ-RESTORE-TRIAL — a made-up daily copy is really packed and opened; only age, zstd and eln are stand-ins that record what they got.
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const KEY = 'AGE-SECRET-KEY-MADE-UP', SUNDAY = '2099-01-04T07:30:00+09:00', MONDAY = '2099-01-05T07:30:00+09:00';

function world(o: { damaged?: boolean; without?: boolean; copy?: boolean; ageH?: number; at?: string; mailFails?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'restore-trial-')); roots.push(root);
  const put = (p: string, text: string, mode = 0o600) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); chmodSync(join(root, p), mode); };
  put('bin/age', '#!/bin/sh\necho "$@" >> "$TRIAL/age.argv"\ncat > "$TRIAL/age.stdin"\ncat "$4"\n', 0o755);
  put('bin/zstd', '#!/bin/sh\ncat\n', 0o755);
  put('bin/eln', `#!/bin/sh\necho try >> "$TRIAL/tries"\n[ "$(wc -l < "$TRIAL/tries")" -gt ${o.mailFails ?? 0} ] || exit 1\necho "$@" >> "$TRIAL/mail"\n`, 0o755);
  put('state/secrets.json', JSON.stringify({ secrets: { 'hq.backup.key': KEY } }));
  put('state/decisions/a.json', '{}');
  put('policy.yaml', 'entries:\n  - { host: standby, path: msg/messages.db, tags: [backup, t1, sqlite] }\n  - { host: standby, path: decisions, tags: [backup, t1, path] }\n  - { host: standby, path: never-there, tags: [backup, t2, path] }\n');
  mkdirSync(join(root, 'state/msg')); mkdirSync(join(root, 'pack/elanous/msg'), { recursive: true }); mkdirSync(join(root, 'stage/daily'), { recursive: true });
  for (const p of ['state/msg/messages.db', 'pack/elanous/msg/messages.db']) { const db = new Database(join(root, p)); db.run('create table m (id integer, body text)'); for (let i = 0; i < 500; i++) db.run('insert into m values (?, ?)', [i, 'x'.repeat(50)]); db.close(); }
  if (o.damaged) writeFileSync(join(root, 'pack/elanous/msg/messages.db'), 'no database');
  if (!o.without) put('pack/elanous/decisions/a.json', '{}');
  const at = new Date(o.at ?? SUNDAY), born = new Date(at.getTime() - (o.ageH ?? 3) * 3_600_000);
  if (o.copy !== false) {
    const file = join(root, 'stage/daily/hq-daily-20990104-044000.tar.zst.age');
    expect(spawnSync('tar', ['-cf', file, '-C', join(root, 'pack'), '.']).status).toBe(0);
    utimesSync(file, born, born);
  }
  const run = (when = o.at ?? SUNDAY, how = '--weekly') => {
    const r = spawnSync('python3', [join(import.meta.dir, 'restore-trial.py'), how, '--state-dir', join(root, 'state'), '--stage', join(root, 'stage'), '--policy', join(root, 'policy.yaml'), '--load', '100000'],
      { encoding: 'utf8', env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, TRIAL: root, RESTORE_TRIAL_NOW: when } });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const read = (p: string) => existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '';
  return { run, read, ledger: () => read('state/loops/hq-restore-trial/trials.jsonl').split('\n').filter(Boolean).map(l => JSON.parse(l)), left: () => readdirSync(join(root, 'stage')).filter(f => f !== 'daily') };
}

test('a good copy: every database and every part, no mail, nothing left, and the key only on standard input', () => {
  const w = world(), r = w.run();
  expect(r.status).toBe(0);
  expect(w.ledger()).toEqual([expect.objectContaining({ kind: 'trial', bad: [], dbs: '1/1', parts: '3/3', files: 2, removed: true })]);
  expect([w.read('mail'), w.left()]).toEqual(['', []]);
  expect(w.read('age.stdin')).toBe(KEY);
  expect(w.read('age.argv') + r.out + JSON.stringify(w.ledger())).not.toContain('AGE-SECRET-KEY');
});

test('a damaged database, a missing part, an old copy and no copy at all are red, told to OP, and leave no folder', () => {
  for (const [o, why] of [[{ damaged: true }, 'database msg/messages.db'], [{ without: true }, 'part missing: decisions'], [{ ageH: 60 }, 'hours old'], [{ copy: false }, 'there is no daily copy']] as const) {
    const w = world(o);
    expect(w.run().status).toBe(1);
    expect(w.ledger()[0].bad.join()).toContain(why);
    expect(w.read('mail')).toContain('--to OP');
    expect(w.read('mail')).toContain(why);
    expect(w.left()).toEqual([]);
  }
});

test('a Sunday without a trial is told once on the days after it; a trial, also a red one, is not missing', () => {
  const w = world({ copy: false });
  expect(w.run('2098-12-31T07:30:00+09:00').status).toBe(0);   // the first day of the graph: nothing was due
  expect(w.run('2099-01-03T07:30:00+09:00').status).toBe(0);
  expect(w.read('mail')).toBe('');
  expect(w.run(MONDAY).status).toBe(1);
  expect(w.run('2099-01-06T07:30:00+09:00').status).toBe(1);
  expect(w.read('mail').trim().split('\n')).toHaveLength(1);
  expect(w.read('mail')).toContain('no trial of the daily survival copy on Sunday 2099-01-04');
  const held = world({ damaged: true });
  held.run();
  expect(held.run(MONDAY).status).toBe(0);
});

test('a red trial whose letter did not go out is told on the next day, once', () => {
  const w = world({ damaged: true, mailFails: 1 });
  expect(w.run().status).toBe(1);
  expect([w.read('mail'), w.ledger()[0].told]).toEqual(['', false]);
  w.run(MONDAY); w.run('2099-01-06T07:30:00+09:00');
  expect(w.read('mail').trim().split('\n')).toHaveLength(1);
  expect(w.read('mail')).toContain('database msg/messages.db');
});
