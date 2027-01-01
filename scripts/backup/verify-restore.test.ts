// RESTORE-CHECK-ASKS — the weekly restore check never goes quiet: every way out leaves a row with its reason, and a red of a run by the clock reaches OP.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Database } from 'bun:sqlite';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { LogStore } from '../../src/mss/logging/log-store.js';

setDefaultTimeout(180_000);
const SCRIPT = resolve(import.meta.dir, 'verify-restore.sh');
const CUT = Date.UTC(2026, 11, 30, 21, 27, 46);
const COPY = '2026-12-30T21-03-45Z';

/** One home with a fake Google command and a fake mail command; the restored store is opened by the real log command. */
function check(opts: { gcloud?: string; rows?: number[]; damaged?: boolean; source?: string; account?: boolean; times?: number; mailFails?: number }) {
  const root = mkdtempSync(join(tmpdir(), 'restore-check-')), bin = join(root, 'bin'), state = join(root, 'state'), mail = join(root, 'mail.txt'), tries = join(root, 'tries.txt'), asked = join(root, 'asked.txt');
  try {
    for (const d of [bin, state, join(root, 'home'), join(root, 'tmp'), join(root, 'seat-state/OP/tools')]) mkdirSync(d, { recursive: true });
    if (opts.account !== false) writeFileSync(join(root, 'seat-state/OP/tools/gcp-auto-env.sh'), '[ -n "$NEVER_SET_ANYWHERE" ] || export CLOUDSDK_CORE_ACCOUNT=automation\n');
    const db = join(root, 'logs.db'), gz = join(root, 'logs.db.gz');
    const store = new LogStore(db, { instance: 'prod' });
    store.insertBatch((opts.rows ?? [CUT - 60_000]).map(ts => ({ surface: 'nexus', rec: { ts: new Date(ts).toISOString(), category: 'c', event: 'e', data: {} } })));
    store.close();
    const copy = new Database(db); copy.exec(`VACUUM INTO '${db}.copy'`); copy.close(); // one whole file, as the backup takes it
    writeFileSync(gz, opts.damaged ? 'not packed' : gzipSync(readFileSync(`${db}.copy`)));
    const tool = (name: string, text: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`); chmodSync(join(bin, name), 0o755); };
    tool('gcloud', opts.gcloud ?? `echo "$CLOUDSDK_CORE_ACCOUNT $*" >> ${asked}
case "$2 $3" in
  'ls -l') echo " 547712732  2026-12-30T21:27:46Z  $4" ;;
  ls*) echo "$3"; echo "$3"2026-12-29T19-46-18Z/; echo "$3"${COPY}/ ;;
  cp*) cp ${gz} "$4" ;;
esac`);
    tool('eln', `echo try >> ${tries}\n[ "$(wc -l < ${tries})" -gt ${opts.mailFails ?? 0} ] || { echo 'relay refused' >&2; exit 1; }\nprintf '%s\\n' "$*" >> ${mail}`);
    let last = { status: null as number | null, output: '' };
    for (let i = 0; i < (opts.times ?? 1); i++) {
      const r = spawnSync('bash', [SCRIPT, '--source', opts.source ?? 'cron'], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'),
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`, ELANOUS_STATE_DIR: state, ELANOUS_SEAT_STATE: join(root, 'seat-state'), RESTORE_CHECK_GCLOUD: join(bin, 'gcloud') } });
      last = { status: r.status, output: `${r.stdout}${r.stderr}` };
    }
    const read = (p: string) => existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n') : [];
    const left = spawnSync('ls', [join(root, 'tmp')], { encoding: 'utf8', timeout: 10_000 }).stdout.split('\n').filter(n => n.startsWith('elanous-restore'));
    return { ...last, rows: read(join(state, 'botlab/restore-verifications.jsonl')).map(l => JSON.parse(l) as Record<string, unknown>), mail: read(mail), tries: read(tries), asked: read(asked), left };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a good copy: the newest one of this machine, asked with the automation account · green row · no mail · nothing left behind', () => {
  const r = check({});
  expect(r.output).toContain('복원된다');
  expect(r.status).toBe(0);
  expect(r.rows).toMatchObject([{ run: COPY, verdict: 'ok', positive: 1, negative: 0, source: 'cron' }]);
  expect(r.rows[0]).not.toHaveProperty('why');
  expect(r.asked[0]).toMatch(/^automation storage ls gs:\/\/[a-z-]+\/[^/*]+\/$/u);
  expect(r.mail).toEqual([]);
  expect(r.left).toEqual([]);
});

test('a login that wants a new sign-in: the row and the mail carry what Google said, without the address, and only once a day', () => {
  const r = check({ gcloud: "echo 'Updates are available.' >&2; echo 'ERROR: (gcloud.storage.ls) Reauthentication failed for some.one@example.com. cannot prompt' >&2; exit 1", account: false, times: 2 });
  expect(r.status).toBe(1);
  expect(r.rows).toHaveLength(2);
  expect(r.rows[0]).toMatchObject({ verdict: 'unmeasured', source: 'cron' });
  expect(String(r.rows[0]!.why)).toContain('Reauthentication failed for <account>');
  expect(r.mail).toHaveLength(1);
  expect(r.mail[0]).toContain('--to OP');
  expect(r.mail[0]).toContain('Reauthentication failed for <account>');
});

test('a letter that did not go out silences nothing: the next run sends it, and only then the same red is quiet', () => {
  const r = check({ gcloud: 'exit 0', times: 4, mailFails: 2 });
  expect(r.rows).toHaveLength(4);
  expect(r.tries).toHaveLength(3);   // refused, refused, sent · the fourth run stays quiet
  expect(r.mail).toHaveLength(1);
});

test('no copy, a damaged copy, an empty copy, a living store: each is a red with its own words', () => {
  const none = check({ gcloud: 'exit 0' });
  expect(none.rows).toMatchObject([{ verdict: 'empty', why: expect.stringContaining('백업이 하나도 없다') }]);
  const damaged = check({ damaged: true });
  expect(damaged.rows).toMatchObject([{ run: COPY, verdict: 'damaged' }]);
  const empty = check({ rows: [CUT - 30 * 86_400_000] });
  expect(empty.rows).toMatchObject([{ verdict: 'empty', positive: 0, why: expect.stringContaining('7일') }]);
  const living = check({ rows: [CUT - 60_000, CUT + 60_000] });
  expect(living.rows).toMatchObject([{ verdict: 'contaminated', negative: 1 }]);
  for (const r of [none, damaged, empty, living]) { expect(r.status).toBe(1); expect(r.mail).toHaveLength(1); expect(r.left).toEqual([]); }
});

test('a run by hand writes its row and sends no mail', () => {
  const r = check({ gcloud: 'echo ERROR: no >&2; exit 1', source: 'manual' });
  expect(r.rows).toMatchObject([{ verdict: 'unmeasured', source: 'manual' }]);
  expect(r.mail).toEqual([]);
});
