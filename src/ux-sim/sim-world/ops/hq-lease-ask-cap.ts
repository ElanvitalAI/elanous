// Run the hand-door proof unchanged, plus recovery from an old abandoned OS lock file.
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { simWorldScenarios as handsProof } from '../hands/GOAL-HQ-LEASE-ASK-CAP-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LEASE-ASK-CAP',
  title: 'Remote hand lease asks are bounded and single-flight',
  async run(ctx) {
    // The hands proof checks literal timeout, fallback, concurrency, lock release and child cleanup outcomes.
    const proof = await handsProof[0]!.run(ctx);
    if (!proof.ok) return proof;

    const home = join(ctx.universeRoot, 'abandoned-ask');
    const real = join(home, '.local/share/elanous/bin');
    const bin = join(home, 'bin');
    mkdirSync(real, { recursive: true }); mkdirSync(bin, { recursive: true });
    const asks = join(home, 'asks'); const hops = join(home, 'hops');
    writeFileSync(asks, ''); writeFileSync(hops, '');
    const arbiter = join(real, 'eln');
    writeFileSync(arbiter, `#!/bin/sh\necho ask >> '${asks}'\necho '{"ok": true, "record": {"holder": "hq-b"}, "expired": false}'\n`);
    chmodSync(arbiter, 0o755);
    const ssh = join(bin, 'ssh');
    writeFileSync(ssh, `#!/bin/sh\nfor a in "$@"; do case "$a" in -o) skip=1;; *) if [ -n "$skip" ]; then skip=; elif [ -z "$h" ]; then h="$a"; fi;; esac; done\necho "$h" >> '${hops}'\n`);
    chmodSync(ssh, 0o755);
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('hq-a', 'HAND-17', '/seats')); chmodSync(wrapper, 0o755);
    const lock = join(home, '.elanous-hq-holder.ask.lock');
    writeFileSync(lock, ''); utimesSync(lock, new Date(0), new Date(0));
    const result = spawnSync(wrapper, ['msg', 'list', '--to', 'HAND-17'], {
      encoding: 'utf8', timeout: 20_000,
      env: { NODE_ENV: 'test', HOME: home, TMPDIR: home, PATH: `${bin}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_LEASE_ASK_CAP: '5' },
    });
    // Match the hands proof's independent OS lock probe on hosts without flock(1).
    const check = spawnSync('perl', [
      '-MFcntl=:flock', '-e', 'open(my $f, ">>", $ARGV[0]) or exit 70; flock($f, LOCK_EX | LOCK_NB) or exit 75', lock,
    ], { timeout: 5000, env: { NODE_ENV: 'test', HOME: home, PATH: '/usr/bin:/bin' } });
    const ok = result.status === 0 && readFileSync(asks, 'utf8') === 'ask\n'
      && readFileSync(hops, 'utf8') === 'hq-b\n' && check.status === 0;
    ctx.recorder.event('hq.lease-ask-cap.abandoned', { ok, status: result.status, lockStatus: check.status, stderr: result.stderr?.slice(0, 240) });
    return ok ? { ok: true } : { ok: false, reason: 'abandoned lock did not recover', diff: `wrapper=${result.status} lock=${check.status}` };
  },
}];
