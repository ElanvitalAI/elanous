import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlaybook } from '../../../kit/homeostasis/playbook.js';
import { sanitizeHosts } from '../../../kit/resource-facts/route.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { detectDrift } from '../../../resource-ledger/host-registry.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2026-12-12T00:00:00Z');
const fail = (reason: string, value: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(value) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEANUP-SCOPE-FC-PROOF',
  title: 'Cloud census reaches registry zero and disk pressure reclaims finished fleet capsules',
  async run(ctx) {
    const schema = loadHostTagSchema();
    const active: HostFact[] = [];
    const instances = [{ provider: schema.reconcile.providers[0]!, id: 'vm-1', name: 'fleet-vm', state: schema.reconcile.presentStates[0]! }];
    const drift = detectDrift({ active, retired: [], instances, measured: [instances[0]!.provider], schema });
    if (drift.length !== 1 || drift[0]?.kind !== 'cloud-unregistered' || !drift[0].safe) return fail('C1 census missed the unregistered VM', drift);
    active.push({ host: drift[0].heal.host, paid: true, hq: false } as HostFact);
    const remaining = detectDrift({ active, retired: [], instances, measured: [instances[0]!.provider], schema });
    if (remaining.some(d => d.kind === 'cloud-unregistered')) return fail('C1 registry did not converge to zero', remaining);
    if (!sanitizeHosts(active).includes(active[0]!.host)) return fail('C1 reachable paid fleet host omitted from sanitize and hand disk', active);

    const pb = loadPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', () =>
      readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml'), 'utf8'));
    if (!pb.pb.nodes.some(n => n.op === 'doors.run' && n.doors.some(d => d.join(' ') === 'hand workspace gc --worktrees --apply'))) {
      return fail('C2 disk-pressure door has no fleet-capable cleanup pass', pb.pb.nodes);
    }
    const home = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'cleanup-fc-'));
    try {
      const root = join(home, 'hands'); mkdirSync(root);
      const fleet = join(home, 'fleet-work');
      const done = join(fleet, 'fc-done'); const running = join(fleet, 'fc-running');
      for (const dir of [done, running]) {
        mkdirSync(join(dir, 'tree'), { recursive: true });
        writeFileSync(join(dir, 'goals.json'), '{}'); writeFileSync(join(dir, 'batch.rc'), '0\n');
        writeFileSync(join(dir, 'tree', 'artifact'), 'large');
        const old = new Date(at.getTime() - 60_000);
        for (const p of [join(dir, 'goals.json'), join(dir, 'batch.rc'), join(dir, 'tree', 'artifact'), join(dir, 'tree'), dir]) utimesSync(p, old, old);
      }
      let n = 0;
      const policy = loadHandWtAgePolicy();
      const receipt = runHandWtAge({ root, homeDir: home, apply: true, policy }, {
        ...liveHandWtAgeDeps, now: () => at,
        freeMb: () => [policy.pressure.freeMbBelow - 1, policy.hold.releaseFreeMbAtLeast][Math.min(n++, 1)]!,
        busyPaths: () => [`bun run --cwd ${join(running, 'tree')}`],
      });
      ctx.recorder.event('cleanup-scope-fc', { driftBefore: drift.length, driftAfter: remaining.length, receipt });
      if (!receipt.removed.includes(done) || existsSync(done) || !existsSync(running) || receipt.freeMbAfter! < policy.hold.releaseFreeMbAtLeast) {
        return fail('C2/E1/U1 finished batch not reclaimed or running capsule not pinned', receipt);
      }
      return { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
