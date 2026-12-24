import * as fs from 'node:fs';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { haveTools, proveBackupRecovery, universe } from '../../../../scripts/hq-backup-chain.test-fixture.js';
import type { SimWorldScenario } from '../types.js';

function fullRetries(root: string) {
  const { dest, env, run } = universe(root);
  const copy = dest + '-copy';
  const bin = join(root, 'bin'); fs.mkdirSync(bin);
  const mode = join(root, 'mode'); fs.writeFileSync(mode, 'all');
  const cp = Bun.spawnSync(['which', 'cp']).stdout.toString().trim();
  fs.writeFileSync(join(bin, 'cp'), `#!/bin/sh
case "$2" in
  "$COPY_DEST"/full/*)
    failure=$(cat "$COPY_MODE")
    case "$failure:$2" in all:*|*/full/"$failure"/*) exit 1 ;; esac ;;
esac
exec '${cp}' "$@"
`, { mode: 0o755 });
  Object.assign(env, { PATH: `${bin}:${process.env.PATH}`, HQ_CHAIN_DEST: `local:${dest},local:${copy}@chain`, COPY_MODE: mode, COPY_DEST: copy });
  const ptr = (dir: string) => JSON.parse(fs.readFileSync(join(dir, 'LATEST.json'), 'utf8'));
  const write = (kind: string) => { const r = run(kind); assert.equal(r.code, 0, r.out); };
  write('full'); const f1 = ptr(dest).full;
  write('full'); const f2 = ptr(dest).full;
  assert.notEqual(f1, f2);
  const retry = join(root, 'work/copy-retry/override1/full');
  for (const id of [f1, f2]) assert.deepEqual(fs.readdirSync(join(retry, id)).sort(), ['MANIFEST.json', 'bundle.tar.zst.age']);
  assert.equal(fs.existsSync(join(copy, 'LATEST.json')), false);
  fs.writeFileSync(mode, f1); write('tail');
  assert.equal(ptr(copy).full, f2);
  assert.deepEqual(fs.readdirSync(join(retry, f1)).sort(), ['MANIFEST.json', 'bundle.tar.zst.age']);
  fs.writeFileSync(mode, 'none'); write('tail');
  assert.equal(ptr(copy).full, f2);
  for (const id of [f1, f2]) for (const name of ['MANIFEST.json', 'bundle.tar.zst.age'])
    assert.deepEqual(fs.readFileSync(join(copy, 'full', id, name)), fs.readFileSync(join(dest, 'full', id, name)));
}

function alertRetries(root: string) {
  const { env, run } = universe(root);
  const bin = join(root, 'bin'); fs.mkdirSync(bin);
  const log = join(root, 'eln.log');
  fs.writeFileSync(join(bin, 'eln'), `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in "fed health post"*) [ -f '${join(root, 'no-fed')}' ] && exit 1;; "fed health telegram"*) [ -f '${join(root, 'no-tg')}' ] && exit 1;; esac
exit 0
`, { mode: 0o755 });
  Object.assign(env, { PATH: `${bin}:${process.env.PATH}`, HQ_CHAIN_NO_ALERT: '0' });
  const stamp = (suffix = '') => join(root, 'work/state/alert-hq-backup-recoverable' + suffix);
  const send = () => { const r = run('status', '--alert'); assert.equal(r.code, 2, r.out); };
  const count = (re: RegExp) => fs.readFileSync(log, 'utf8').split('\n').filter(l => re.test(l)).length;
  fs.writeFileSync(join(root, 'no-tg'), ''); send();
  assert.equal(fs.existsSync(stamp()), true); assert.equal(fs.existsSync(stamp('.tg')), false);
  const posts = count(/fed health post.*hq-backup-recoverable/);
  fs.rmSync(join(root, 'no-tg')); send();
  assert.equal(fs.existsSync(stamp('.tg')), true); assert.equal(count(/fed health post.*hq-backup-recoverable/), posts);
  fs.rmSync(join(root, 'work/state'), { recursive: true });
  fs.writeFileSync(join(root, 'no-fed'), ''); send();
  assert.equal(fs.existsSync(stamp()), false); assert.equal(fs.existsSync(stamp('.tg')), true);
  const telegram = count(/fed health telegram/); const failed = count(/fed health post.*hq-backup-recoverable/);
  send(); assert.equal(count(/fed health telegram/), telegram); assert.equal(count(/fed health post.*hq-backup-recoverable/), failed + 1);
  fs.rmSync(join(root, 'no-fed')); send();
  assert.equal(fs.existsSync(stamp()), true); assert.equal(count(/fed health telegram/), telegram);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-BACKUP-CHAIN-EDGE-HARDEN',
  title: 'HQ backup chain edge hardening',
  async run(ctx) {
    if (!haveTools) throw new Error('Backup proof requires sqlite3, rsync, tar, zstd, age, age-keygen and shasum');
    try {
      proveBackupRecovery(join(ctx.universeRoot, 'chain'), (kind, data) => ctx.recorder.event(kind, data));
      fullRetries(join(ctx.universeRoot, 'full-retries'));
      ctx.recorder.event('backup.full-retries', { result: 'delivered' });
      alertRetries(join(ctx.universeRoot, 'alert-retries'));
      ctx.recorder.event('backup.alert-retries', { result: 'delivered' });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
  },
}];
