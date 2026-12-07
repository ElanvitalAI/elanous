import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decideAcquire, fileLeaseStore, parseLease, serializeLease, type SshRunner } from '../../src/hq/lease.js';
import { hqLease } from '../../src/hq/hq.js';
import { type TransferDeps } from '../../src/hq/transfer.js';

export function drill(hosts: readonly [readonly [string, string], readonly [string, string]] = [['mbp', 'MacBookProM5'], ['msb1', 'MacStudioB1']]) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-transfer-'));
  let now = 100;
  const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => now);
  store.cas(null, serializeLease({ holder: hosts[0][1], generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
  const calls: string[] = [];
  const fenceOutputs: { host: string; stdout: string; stderr: string }[] = [];
  const helper = join(dir, 'fence.ts');
  writeFileSync(helper, `import { hqFenceRun } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, '../../src/hq/hq.ts')).href)};
import { fileLeaseStore } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, '../../src/hq/lease.ts')).href)};
import { join } from 'node:path';
const root = process.env.HQ_TEST_ROOT!;
const host = process.env.HQ_TEST_HOST!;
if (process.argv[2] !== 'hq' || process.argv[3] !== 'fence' || process.argv[4] !== '--role' || process.argv[5] !== 'cron' || process.argv[6] !== '--') process.exit(90);
process.exit(hqFenceRun('cron', process.argv.slice(7), {
  config: { arbiter: 'local' }, store: fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => 100),
  hostPath: join(root, host + '.host'), localPath: join(root, host + '.local'),
  seenPath: join(root, host + '.seen'), now: () => 100, log: () => {},
}));
`);
  const legacyHome = hosts[0][0]; // this drill keeps the pre-11-11 home alias; production defaults to the current HQ
  for (const [host, name] of hosts) writeFileSync(join(dir, `${host}.host`), `${name}\n`);
  const shim = join(dir, 'elanous');
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${helper}" "$@"\n`);
  chmodSync(shim, 0o700);
  const run: SshRunner = (host, script) => {
    calls.push(`${host} ${script}`);
    const name = host === hosts[0][0] ? hosts[0][1] : hosts[1][1];
    const current = store.read();
    const record = parseLease(current.raw);
    if (script.includes('python3 -')) return { status: 0, stdout: `${name}\n`, stderr: '' };
    if (script.includes('fence-audit --json')) return { status: 0, stdout: `*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n`, stderr: '' };
    if (script.startsWith('elanous hq fence --role cron --')) {
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8', cwd: dir,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, HQ_TEST_ROOT: dir, HQ_TEST_HOST: host, ELANOUS_HQ_GENERATION: 'outer-stale' },
      });
      const output = { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      fenceOutputs.push({ host, stdout: output.stdout, stderr: output.stderr });
      return output;
    }
    if (script.includes('lease release')) {
      const match = script.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
      if (!match) return { status: 2, stdout: '', stderr: 'missing release expectation' };
      const released = hqLease('release', {
        config: { hostName: name }, store,
        hostPath: join(dir, `${host}.host`), localPath: join(dir, `${host}.local`), seenPath: join(dir, `${host}.seen`), log: () => {},
      }, { expectedHolder: match[1], expectedGeneration: Number(match[2]) });
      return released.ok
        ? { status: 0, stdout: JSON.stringify(released), stderr: '' }
        : { status: 2, stdout: '', stderr: released.reason };
    }
    if (script.includes('lease acquire')) {
      const decision = decideAcquire(record, name, now);
      if (!decision.ok || !store.cas(current.raw, serializeLease(decision.next))) return { status: 2, stdout: '', stderr: 'refused' };
      return { status: 0, stdout: JSON.stringify({ ok: true, record: decision.next }), stderr: '' };
    }
    throw new Error(`unexpected: ${script}`);
  };
  const returnSyncs: Array<[string, string, string]> = [];
  let confirmations = 0;
  let promotions = 0;
  const deps: TransferDeps = {
    store, run, journalDir: join(dir, 'journal'), home: legacyHome, standby: hosts[1][0],
    mirrorCheck: () => ({ ok: true, measurement: 'mirror tag=t age=60s≤1800s dbs=5/5 lint=0' }),
    reallocatePools: () => 0,
    returnSync: (from, to) => { { const held = parseLease(store.read().raw); returnSyncs.push([from, to, held && held.renewedAt !== 0 ? held.holder : 'released']); } return { ok: true, measurement: 'return-snapshot=t dbs=2 paths=1 → return-sync=t dbs=2 paths=1' }; },
    confirm: () => { confirmations++; return true; },
    promote: (host) => { promotions++; return { ok: true, host, apply: true, lines: [{ step: '⑤ nexus health', status: 'done', measurement: 'health=200', command: 'nexus' }] }; },
  };
  return { dir, store, calls, fenceOutputs, deps, returnSyncs, get confirmations() { return confirmations; }, get promotions() { return promotions; }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
