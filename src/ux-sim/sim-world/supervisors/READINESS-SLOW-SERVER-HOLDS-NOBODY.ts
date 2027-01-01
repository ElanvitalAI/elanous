// READINESS-SLOW-SERVER-HOLDS-NOBODY (DIRECTOR 12-29): a real readiness sweep over 20 servers, one of which answers only after 15 s.
// While the sweep runs, the 19 others stay placeable the whole time (no «readiness measurement pending»), and so does the slow one:
// its last good verdict stays valid until its new one is written. Only the ssh transport and the registry write are fixtures.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { holdReadiness, readinessPending } from '../../../kit/host-readiness/inflight.js';
import type { HostFact } from '../../../kit/resource-facts/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ready = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok',
  `disk_free_kb=${200 * 1048576}`, `mem_total_kb=${32 * 1048576}`].join('\n');
const fact = (host: string): HostFact => ({ host, roles: ['gate'], tags: ['role:gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1,
  ncpu: 8, note: null, source: 'ledger', preemptible: true } as HostFact);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READINESS-SLOW-SERVER-HOLDS-NOBODY',
  title: 'One server silent for 15 s during a readiness sweep: the other 19 stay placeable the whole time',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'readiness-slow-'));
    try {
      const hosts = Array.from({ length: 20 }, (_, i) => `fixture-server-${String(i + 1).padStart(2, '0')}`);
      const slow = hosts[13]!;
      const written: string[] = [];
      const ssh = async (host: string) => {
        if (host === slow) await new Promise(r => setTimeout(r, 15_000)); // wait-reason: the scene's silent server answers after 15 s
        const now = Date.now();
        return { status: 0, stdout: `${ready}\nepoch=${Math.round(now / 1000)}`, stderr: '', startMs: now, endMs: Date.now() };
      };
      const started = Date.now();
      const sweep = sweepStep(root, { hosts: hosts.map(fact), ssh, holds: true, tipEpoch: null, done: null,
        writeRows: rows => { written.push(...rows.map(r => r.host)); return rows.length; } });
      // Placement asks every half second while the sweep runs.
      let looks = 0, heldSeen = 0, slowHeld = 0, done = false;
      void sweep.finally(() => { done = true; });
      while (!done) {
        looks++;
        for (const h of hosts) if (readinessPending(h, root)) { if (h === slow) slowHeld++; else heldSeen++; }
        await new Promise(r => setTimeout(r, 500)); // wait-reason: placement looks again every half second during the sweep
      }
      const out = await sweep;
      const sweepMs = Date.now() - started;
      // A sweep that died: its probe hold counts, and ends by itself.
      holdReadiness(root, [slow], 'probe-cut-off', Date.now(), 300, { pid: 2 ** 22 + 7, startedAtMs: 1 });
      const deadHeld = readinessPending(slow, root);
      const deadBack = !readinessPending(slow, root, Date.now() + 301_000);
      const seen = { looks, heldSeen, slowHeld, sweepMs, written: written.length, outcome: out.outcome, deadHeld, deadBack, othersAfter: hosts.filter(h => h !== slow && readinessPending(h, root)).length };
      ctx.recorder.event('readiness.slow-server', seen);
      if (looks < 20 || heldSeen !== 0 || slowHeld !== 0) return simWorldFailure(JSON.stringify(seen), 'a server counted as pending while the sweep that measures it was alive');
      if (written.length !== 20 || sweepMs < 15_000) return simWorldFailure(JSON.stringify(seen), 'the sweep did not measure all 20 servers including the slow one');
      if (!deadHeld || !deadBack || seen.othersAfter !== 0) return simWorldFailure(JSON.stringify(seen), 'a dead sweep\'s hold did not count, or did not end');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
