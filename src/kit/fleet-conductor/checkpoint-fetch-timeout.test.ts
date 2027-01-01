import { expect, test } from 'bun:test';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cleanInterruptedFetches, ensureCheckpointStore, liveFetchCheckpointsAsync } from './spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

test('a timed out checkpoint git command leaves no child running', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ck-timeout-')), bin = join(root, 'bin'), pidfile = join(root, 'pid');
  const repo = resolve(import.meta.dir, '../../..'), original = process.env.PATH;
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(repo));
  // source: 내부 문서 `SIMKIT` — a deliberately slow outside device for this test.
  const quick = { ...policy, hq: { ...policy.hq, timeoutSec: 0.2 } };
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *ls-remote*) sleep 30 >/dev/null 2>&1 & echo $! > '${pidfile}'; wait;; *) exec /usr/bin/git "$@";; esac\n`);
  chmodSync(join(bin, 'git'), 0o755);
  process.env.PATH = `${bin}:${original}`;
  let pid = 0;
  try {
    const answer = await liveFetchCheckpointsAsync('slow', { policy: quick, storeAbs: join(root, 'store'), objectsFromAbs: repo, remoteRepo: '', url: () => join(root, 'remote') });
    expect(answer.ok).toBe(false);
    expect(existsSync(pidfile)).toBe(true);
    pid = Number(readFileSync(pidfile, 'utf8'));
    let alive = true;
    // source: 내부 문서 `SIMKIT`; allow the OS to reap the killed child before judging it.
    const deadline = Date.now() + 4000;
    while (alive && Date.now() < deadline) {
      try { process.kill(pid, 0); } catch { alive = false; }
      if (alive) await Bun.sleep(50); // wait for the OS to reap the child
    }
    expect(alive).toBe(false);
  } finally {
    if (!pid && existsSync(pidfile)) pid = Number(readFileSync(pidfile, 'utf8'));
    if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* already ended */ }
    process.env.PATH = original;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed fetch cleanup removes only stale closed temporary packs and records their sizes', () => {
  const root = mkdtempSync(join(tmpdir(), 'ck-cleanup-')), repo = resolve(import.meta.dir, '../../..'), store = join(root, 'store'), packDir = join(store, 'objects', 'pack');
  const old = new Date('2026-12-23T00:00:00.000Z'), now = Date.parse('2026-12-31T00:00:00.000Z');
  try {
    expect(ensureCheckpointStore(store, repo)).toEqual({ ok: true });
    mkdirSync(packDir, { recursive: true });
    const oldName = 'tmp_pack_ABC123', newer = 'tmp_pack_NEW123', openName = 'tmp_pack_OPN123', wrong = 'tmp_pack_TOO_LONG';
    writeFileSync(join(packDir, oldName), 'old');
    writeFileSync(join(packDir, newer), 'new');
    writeFileSync(join(packDir, openName), 'open');
    writeFileSync(join(packDir, wrong), 'wrong');
    for (const name of [oldName, openName, wrong]) utimesSync(join(packDir, name), old, old);
    const fd = openSync(join(packDir, openName), 'r');
    try {
      expect(cleanInterruptedFetches(store, now)).toEqual([{ name: oldName, bytes: 3 }]);
    } finally { closeSync(fd); }
    expect(existsSync(join(packDir, oldName))).toBe(false);
    expect(existsSync(join(packDir, newer))).toBe(true);
    expect(existsSync(join(packDir, openName))).toBe(true);
    expect(existsSync(join(packDir, wrong))).toBe(true);
    expect(JSON.parse(readFileSync(join(store, 'fetch-cleanup.jsonl'), 'utf8'))).toMatchObject({ name: 'objects/pack/tmp_pack_ABC123', bytes: 3 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
