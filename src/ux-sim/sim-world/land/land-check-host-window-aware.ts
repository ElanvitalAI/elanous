// Done when: aws1 is reserved in the resource ledger and excluded from landing checks at 00:30 KST.
// Done when: aws1 is healthy and eligible again at 06:30 KST, at the end of its 23:30–06:30 window.
// Done when: a gcp4 check missing main because its origin mirror is stale is unmeasured, not failed.
// The window is a synthetic ledger input, not a claim about the live fleet's current policy.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { rankHostsByCapacity } from '../../../land-graph/land-check-hosts.js';
import { runRemoteCheck } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-CHECK-HOST-WINDOW-AWARE',
  title: 'Landing capacity accounts for host maintenance and stale mirrors',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'devices');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify({ id: 'host:maintenance-host', kind: 'host', host: 'maintenance-host', declaredState: 'on', state: 'on', reason: null,
      meta: { roles: ['gate'], health: 'healthy', ncpu: 16, load1: 1, factsAt: '2026-12-03T15:25:00Z',
        maintenanceWindow: { start: '23:30', end: '06:30', timeZone: 'Asia/Seoul' } } }));
    const actor = JSON.parse(readFileSync(file, 'utf8'));
    const policy = { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15 };
    const sample = (time: string) => {
      const now = new Date(time);
      const fact = resolveFacts({ actors: [actor], policy: null, now }).hosts.find(h => h.host === 'maintenance-host')!;
      const rank = rankHostsByCapacity([fact, { host: 'other', health: 'healthy', ncpu: 8, load1: 1, loadAt: time }], policy, now.getTime());
      return { health: fact.health, ordered: rank.ordered };
    };
    const inside = sample('2026-12-03T15:30:00Z');
    const after = sample('2026-12-03T21:30:00Z');
    const remote = runRemoteCheck('tsc', { pr: '42', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: dir, hosts: ['mirror-host'] }, {
      createBundle: () => null, copy: () => false,
      ssh: () => ({ status: 2, stdout: 'TSC_PREFLIGHT result=unmeasured reason=main-missing:bbbbbbbbbbbb\n', stderr: '' }),
      removeLocal: () => {}, now: () => 0,
    }, { sshConnectTimeoutSec: 1, copyTimeoutSec: 1, timeoutSec: { tsc: 1, isolation: 1 } });
    const checks = [
      { reason: 'maintenance-host maintenance window is not reflected as reserved in resource facts', got: inside, want: { health: 'reserved', ordered: ['other'] } },
      { reason: 'maintenance-host remains ineligible after its maintenance window', got: after, want: { health: 'healthy', ordered: ['other', 'maintenance-host'] } },
      { reason: 'stale mirror-host mirror main-missing is not reported as unmeasured', got: { status: remote.status, rc: remote.rc, host: remote.host }, want: { status: 'unmeasured', rc: 2, host: 'mirror-host' } },
    ];
    for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
    const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
  },
}];
