import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { decideGateDispatch, dispatchHeavyCheck, GATE_REMOTE_DEFAULTS } from '../../../self-implement/gate-remote.js';
import { fullGateHosts } from '../../../cli/pr-land-heavy-remote.js';
import { loadCatalog, planCapacity } from '../../../res-graphs/capacity.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-REMOTE-DEFAULTS-LITERAL', title: 'Only ledger workers can receive gates or leases', async run(ctx) {
    const root = ctx.universeRoot, now = new Date(), at = now.toISOString();
    const worker = `worker-${ctx.seed}`, ledger = join(root, 'world.jsonl');
    const saved = process.env.RESOURCE_FACTS_LEDGER;
    const put = (host: string, tags: string[], hq = false) => recordWorldEvents([{
      event: 'world-actor', by: 'sim-guardian', at,
      actor: { id: 'host:' + host, host, mode: 'owner', owner: 'RES', registered: true, kind: 'host',
        meta: { roles: ['gate', 'burst'], tags, hq, registryHealth: 'ready', health: 'healthy',
          readiness: { verdict: 'ready', failed: [], at, passed: ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'] },
          ncpu: 16, load1: ctx.seed, loadAt: at, diskFreeMb: 100000, memAvailGb: 64, capacity: { memGb: 64, cores: 16 } } },
    }], ledger);
    const decide = () => decideGateDispatch({ flags: { local: false, remote: true }, settings: GATE_REMOTE_DEFAULTS, load1: ctx.seed, env: { NODE_ENV: 'test' } });
    const plan = () => planCapacity(root, { ramGiB: 64, ttlMin: 60, count: 1, reason: 'sim', requester: 'OP' }, now);
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      put(worker, []);
      put(`headquarters-${ctx.seed}`, [], true);
      writeFileSync(join(root, 'host-catalog.json'), JSON.stringify([{ host: 'deleted-vm', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1 }]));
      writeFileSync(join(root, 'reservation.json'), JSON.stringify({ active: true, version: 'sim' }));
      const selected = decide(), catalog = loadCatalog(root), free = plan(), full = fullGateHosts();
      put(worker, ['role:release-host']);
      const held = plan();
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing');
      let local = false;
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: root, flags: { local: false }, remoteArgv: [],
        runLocal: () => { local = true; return 0; } }, { settings: GATE_REMOTE_DEFAULTS, env: { NODE_ENV: 'test' }, write: { out() {}, err() {} } });
      const missing = decide(), empty = loadCatalog(root);
      const observed = { selected, catalog, full, free, held, missing, empty, rc, local };
      ctx.recorder.event('gate.ledger', observed);
      const ok = !('host' in GATE_REMOTE_DEFAULTS) && selected.host === worker && full.join() === worker
        && catalog.length === 1 && catalog[0]?.host === worker && free.outcome === 'picked' && free.reasons.join().includes('no hosts reserved')
        && held.outcome === 'refused' && held.rejected.some(r => r.host === worker && r.why.includes('reserved for release'))
        && missing.mode === 'unmeasured' && !empty.length && !fullGateHosts().length && rc === 1 && !local;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      if (saved === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved;
    }
  },
}];
