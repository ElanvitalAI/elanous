// PROBE-STARTS-ELN-TOGETHER · test universe: the shipped probe script, run by the shells a server has; a stand-in `eln` that takes a second to start.
// S: 12-23 10:39 the readiness sweep called 9 of 20 servers unreachable at its 40 s limit. C: one probe took 14 to 32 s on eight healthy spots asked
//    together, and most of it was four starts of `eln`, 2 to 11 s each, one after another.
// Q: do the starts run at the same time, does the probe still wait for every answer, and does one that fails or is slow keep the others' answers?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessPolicy, parseProbe, probeScript } from '../../../kit/host-readiness/index.js';
import { sweepHost, sweepHostSync, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const usage = JSON.stringify({ commands: { run: { flags: ['--agent <name>'] } } });
const spot = { host: 'spot-sim', roles: ['gate'], tags: ['role:gate', 'os:linux', 'billing:spot'], paid: true, paidApproved: true, preemptible: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger' } as unknown as HostFact;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PROBE-STARTS-ELN-TOGETHER-PROOF', title: 'The probe starts its `eln` checks together and still reports every one',
  async run(ctx) {
    try {
      const home = join(ctx.universeRoot, 'home'), bin = join(home, '.bun/bin'), log = join(home, 'eln.log'); mkdirSync(bin, { recursive: true });
      const put = (name: string, body: string) => { writeFileSync(join(bin, name), '#!/bin/sh\n' + body); chmodSync(join(bin, name), 0o755); };
      function eln(relayRc: number, versionS: string): void { put('eln', `echo start >> "${log}"
case "$*" in
  *--version*) sleep ${versionS}; echo "1.2.3 261223_1000 abcdef0" ;;
  *relay*) sleep 1; echo end >> "${log}"; exit ${relayRc} ;;
  *mission*) sleep 1; echo '${usage}' ;;
  *) echo '{}' ;;
esac
echo end >> "${log}"
`); }
      put('codex', 'exit 0\n'); put('gh', 'exit 0\n'); put('tailscale', 'exit 0\n');
      const env = { NODE_ENV: 'test' as const, HOME: home, PATH: process.env.PATH ?? '', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1' };
      /** The most `eln` processes at once, from the order of their starts and ends. */
      const most = () => { let n = 0, top = 0; for (const l of readFileSync(log, 'utf8').split('\n')) { if (l === 'start') top = Math.max(top, ++n); if (l === 'end') n--; } return top; };
      const probe = (shell: string, script: string) => { rmSync(log, { force: true }); const r = spawnSync(shell, ['-c', script], { env, encoding: 'utf8' });
        return { most: most(), last: r.stdout.trim().split('\n').at(-1)!, ...parseProbe(r.stdout) } as Record<string, string> & { most: number; last: string }; };
      const policy = loadReadinessPolicy(), told = (p: Record<string, string>) => [p.eln_version, p.eln_sha, p.mission_launch, p.relay_session ?? null];
      // C1 a fixed server: the three starts overlap, every answer is there, and `epoch` (which says «the probe ran») still comes last
      // E1 the same in zsh, which is the shell of the Mac servers
      eln(0, '1');
      const zsh = ['/bin/zsh', '/usr/bin/zsh'].find(existsSync);
      if (!zsh) return simWorldFailure('zsh is missing here, so the Mac servers\' shell was not checked (install zsh)');
      const shells = ['sh', zsh];
      const fixed = shells.map(s => probe(s, probeScript(policy)));
      ctx.recorder.event('together.fixed', { shells, most: fixed.map(p => p.most), told: fixed.map(told) });
      for (const p of fixed) { assert.equal(p.most, 3); assert.deepEqual(told(p), ['1.2.3', 'abcdef0', 'ok', 'ok']); assert.match(p.last, /^epoch=\d+$/u); }
      // C2 a spot, through both sweeps: its relay check is one of the overlapping starts, and is asked once
      const ran: ReturnType<typeof probe>[] = [], answer = (script: string) => { const at = Date.now(), p = probe('sh', script); ran.push(p); return { status: 0, stdout: Object.entries(p).map(([k, v]) => `${k}=${v}`).join('\n'), stderr: '', startMs: at, endMs: Date.now() }; };
      const deps: SweepDeps = { policy, done: null, hosts: [spot], tipEpoch: null, now: () => new Date(), writeRows: rows => rows.length, role: { hqVersion: null, maxPatchLag: 0 }, ssh: async (_h, s) => answer(s) };
      const wide = await sweepHost(deps, spot);
      const pulse = sweepHostSync(deps, spot, (_h, s) => answer(s));
      const relay = [wide, pulse].map(r => (r.passed ?? []).includes('relay_status'));
      ctx.recorder.event('together.spot', { most: ran.map(p => p.most), brain: ran.map(p => p.brain_auth), relay });
      assert.deepEqual([ran.map(p => p.most), ran.map(p => p.brain_auth), relay], [[3, 3], ['ok', 'ok'], [true, true]]);
      // E2 a relay that is down is its own answer; E3 a version that comes long after everything else is still waited for
      eln(1, '4'); // not-policy: scene clock, longer than the rest of the probe
      const down = probe('sh', probeScript(policy)), spotDown = await sweepHost(deps, spot);
      ctx.recorder.event('together.down', { told: told(down), relay: (spotDown.passed ?? []).includes('relay_status') });
      assert.deepEqual([told(down), (spotDown.passed ?? []).includes('relay_status')], [['1.2.3', 'abcdef0', 'ok', null], false]);
      assert.match(down.last, /^epoch=\d+$/u);
      // E4 no `eln` at all: the probe ends, and says what is missing
      rmSync(join(bin, 'eln')); writeFileSync(log, '');
      const bare = parseProbe(spawnSync('sh', ['-c', probeScript(policy)], { env: { ...env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).stdout);
      ctx.recorder.event('together.bare', { version: bare.eln_version, answered: !!bare.epoch });
      assert.deepEqual([bare.eln_version, bare.relay_session, !!bare.epoch], ['', undefined, true]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
