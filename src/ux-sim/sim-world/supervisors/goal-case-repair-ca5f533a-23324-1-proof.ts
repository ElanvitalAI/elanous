// Exercise the shipped checkout lock against an old dead owner and BSD-only command behavior.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetCheckoutLockLines } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-CA5F533A-23324-1-PROOF',
  title: 'Old checkout locks recover without GNU find when their holder is dead',
  async run(ctx) {
    const root = ctx.universeRoot;
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    const checkout = join(root, 'checkout'); const lock = `${checkout}.checkout-lock`; mkdirSync(lock);
    const dead = spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(lock, `owner.${dead}`), '');
    // source: src/kit/fleet-conductor/index.ts — exceed the existing 15-minute expiry.
    const old = new Date(Date.now() - 16 * 60_000); utimesSync(lock, old, old);
    writeFileSync(join(bin, 'find'), '#!/bin/sh\nexit 64\n', { mode: 0o755 });
    const nativeStat = process.platform === 'darwin' ? '-f %m' : '-c %Y';
    writeFileSync(join(bin, 'stat'), `#!/bin/sh\n[ "$1" = -f ] || exit 64\nexec /usr/bin/stat ${nativeStat} "$3"\n`, { mode: 0o755 });
    const policy = loadFleetConductorPolicy();
    const p = { ...policy, placement: { ...policy.placement, remoteRepo: checkout } };
    const r = spawnSync('sh', ['-c', `${fleetCheckoutLockLines(p).join('\n')}\necho acquired\nfleet_unlock`], {
      // source: 내부 문서 `SIMKIT` — stop the scene if a stale lock cannot be recovered.
      encoding: 'utf8', timeout: 4000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    ctx.recorder.event('checkout-lock-recovery', { status: r.status, stderr: r.stderr });
    if (r.status !== 0 || r.stdout.trim() !== 'acquired' || existsSync(lock)) {
      return simWorldFailure('dead old checkout lock must recover with BSD commands', `status ${r.status}: ${r.stderr}`);
    }
    // No other process uses this isolated fixture: it models an operator-held, drained host.
    mkdirSync(lock); utimesSync(lock, old, old);
    const legacy = spawnSync('sh', ['-c', fleetCheckoutLockLines(p).join('\n')], {
      // source: 내부 문서 `SIMKIT` — bound refusal of an ownerless legacy lock.
      encoding: 'utf8', timeout: 4000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    if (legacy.status !== 83 || !legacy.stderr.includes('docs/manual/MANUAL-fleet-checkout-lock-recovery.md') || !existsSync(lock)) {
      return simWorldFailure('ownerless lock must be left intact with a recovery runbook', `status ${legacy.status}: ${legacy.stderr}`);
    }
    const remove = spawnSync('rmdir', [lock]);
    const retry = spawnSync('sh', ['-c', `${fleetCheckoutLockLines(p).join('\n')}\necho acquired\nfleet_unlock`], {
      // source: 내부 문서 `SIMKIT` — bound the post-recovery retry.
      encoding: 'utf8', timeout: 4000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    if (remove.status !== 0 || retry.status !== 0 || retry.stdout.trim() !== 'acquired' || existsSync(lock)) {
      return simWorldFailure('drained host can remove the empty legacy lock and retry', `remove ${remove.status}, retry ${retry.status}: ${retry.stderr}`);
    }
    return { ok: true };
  },
}];
