// Done when: an Elan claim left «active» by a process that died (SIGKILL · OOM — no end()) does not block its area: the next claim on the
//            same host retires it because the holder pid is gone (12-04 run4: promo refused «locked» for wall_min by a dead run2 row).
// Done when: a claim held by a process on ANOTHER host is retired when its heartbeat lease lapsed — and kept while the lease is fresh.
// Done when: a live holder on this host is never retired (its pid answers) — even when the clock jumped past its lease.
// Done when: an Elan started on the area a dead row held actually starts and ends its own row (startElan · the real ledger).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger, type ElanRow } from '../../../loop-agent/v5/elan-ledger.js';
import { areaOf, minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

/** A pid that existed and exited (the run2 process the OOM killer took). */
function deadPid(): number { return Bun.spawnSync(['true']).pid; }

const readRows = (file: string): ElanRow[] => (JSON.parse(readFileSync(file, 'utf8')) as { rows: ElanRow[] }).rows;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-LEDGER-STALE-CLAIM-LIFE',
  title: 'A dead process claim does not block a real Elan life on its area',
  async run(ctx) {
    resetElanWorldCache();
    let clock = Date.parse('2026-12-04T00:00:00Z');
    const now = () => new Date(clock);
    const root = join(ctx.universeRoot, 'ledger');
    const ledger = createElanLedger(root, now);
    const base = { template: 'promo-video', goal: 'storyboard', owner: 'organ:event-prep', parent: null, maxActive: 2, staleMs: 60 * 60_000, reuse: null };

    // 1 · same host · the holder died without end() → the next claim retires it and takes the area
    const dead = deadPid();
    const a = ledger.claim({ ...base, area: 'a-promo', holder: 'run2', holderPid: dead, leaseMs: 120_000 });
    if (!a.ok) return { ok: false, diff: `first claim refused: ${a.detail}` };
    clock += 60_000; // one minute later · far inside wall_min (60) — the old rule refused «locked» here
    const b = ledger.claim({ ...base, area: 'a-promo', holder: 'run4', leaseMs: 120_000 });
    ctx.recorder.event('ledger.claim', { case: 'dead-pid', ok: b.ok, retired: b.ok ? b.orphansRetired : [], detail: b.ok ? null : b.detail });
    if (!b.ok || !b.orphansRetired.includes(a.row.id)) return { ok: false, diff: `dead pid ${dead}: ${JSON.stringify(b)}` };
    const deadRow = ledger.get(a.row.id);
    if (deadRow?.state !== 'retired' || !deadRow.reason?.includes(`pid ${dead}`)) return { ok: false, diff: `dead row: ${JSON.stringify(deadRow)}` };

    // 2 · a live holder on this host (this process) survives a clock jump past its lease — the pid is the exact answer here
    clock += 10 * 60_000;
    const c = ledger.claim({ ...base, area: 'a-promo', holder: 'run5', leaseMs: 120_000 });
    ctx.recorder.event('ledger.claim', { case: 'live-pid', ok: c.ok, detail: c.ok ? null : c.detail });
    if (c.ok || c.refused !== 'locked') return { ok: false, diff: `live holder was retired: ${JSON.stringify(c)}` };

    // 3 · another host's holder: kept while the heartbeat is fresh · retired once the lease lapsed
    const file = join(root, 'promo-video.json');
    const rows = readRows(file);
    const remote: ElanRow = { ...rows.find(r => r.state === 'active')!, id: 'elan-promo-video-90', area: 'a-remote', holder: 'remote-1',
      holderHost: `${hostname()}-other`, holderPid: 1, heartbeatAt: now().toISOString(), lastTickAt: now().toISOString(), leaseMs: 120_000 };
    writeFileSync(file, JSON.stringify({ schema: 1, rows: [...rows, remote] }));
    clock += 60_000;
    const d = ledger.claim({ ...base, area: 'a-remote', holder: 'run6', leaseMs: 120_000 });
    if (d.ok) return { ok: false, diff: `fresh remote lease retired: ${JSON.stringify(d)}` };
    clock += 3 * 60_000;
    const e = ledger.claim({ ...base, area: 'a-remote', holder: 'run6', leaseMs: 120_000 });
    ctx.recorder.event('ledger.claim', { case: 'remote-lease', ok: e.ok, retired: e.ok ? e.orphansRetired : [] });
    if (!e.ok || !e.orphansRetired.includes('elan-promo-video-90')) return { ok: false, diff: `lapsed remote lease kept: ${JSON.stringify(e)}` };

    // 4 · the real life: a dead row on the area, then startElan on that area starts and ends its own row
    const compiled = lintAgentDir(join(repoRoot, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repoRoot, 'graphs/triggers') });
    if (!compiled.compiled || !compiled.ok) return { ok: false, diff: `template: ${compiled.errors.join(', ')}` };
    const repo = join(ctx.universeRoot, 'fixture-repository'); mkdirSync(repo, { recursive: true });
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'), now);
    let spawned = 0;
    const make = (id: string): FleetDriver => ({
      id,
      async spawn(_input, _policy, emit) {
        spawned += 1;
        setTimeout(() => emit({ kind: 'result', ok: id === 'child-harness', summary: id === 'child-harness' ? 'pregate green · ready' : 'pregate red' }), 0);
        return { ref: `${id}-${spawned}`, registryId: `organ:${id}-${spawned}`, adopt: false };
      },
      async collect() { return {}; },
      async stop(ref) { return `stopped ${ref}`; },
    });
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(make) });
      const w0 = minimalWorld({ stateRoot: join(ctx.universeRoot, 'state'), localOrgan: 'subagent', cwd: repo, universe: 'sim', envKeep: ['PATH'] });
      const world = { ...w0, name: 'federation', minimal: false, organs: ['subagent', 'hand', 'child-harness', 'ta'], locations: { repo, train: repo, gate: repo }, secrets: [], skillsAvailable: [],
        // a synthetic idle host: the scene judges the ledger, never the load of the machine it runs on
        host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } };
      const lifeLedger = createElanLedger(world.ledgerRoot, now);
      const deps: ElanDeps = {
        template: compiled.compiled, fleet, worldGuide: async () => world, minimalWorld: () => w0,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'sim-run4',
        ledger: () => lifeLedger,
      };
      const req = { goal: 'Repair the refused PR and make it ready with a fresh receipt', doneWhen: ['probe:pr-ready'], owner: 'TRAIN', area: { repo: 'fixture' } };
      // the run2 row on the very area this life claims (one active per area): claimed by a process that is gone now — what SIGKILL /
      // the OOM killer leaves behind (active · no end())
      const area = areaOf(compiled.compiled.task!.memory.areaKey, world, req.area);
      if ('missing' in area) return { ok: false, diff: `area: ${area.missing.join(' · ')}` };
      const run2 = lifeLedger.claim({ template: compiled.compiled.id, area: area.id, goal: req.goal, owner: 'TRAIN', parent: null, holder: 'sim-run2', maxActive: 9, staleMs: 60 * 60_000, reuse: null, holderPid: deadPid(), leaseMs: 120_000 });
      if (!run2.ok) return { ok: false, diff: `run2 claim: ${run2.detail}` };
      const second = await startElan(req, deps);
      ctx.recorder.event('elan.start', { case: 'after-dead-row', refused: 'refused' in second ? second.refused : null });
      if ('refused' in second) return { ok: false, diff: `start on the dead row's area refused: ${second.refused}` };
      const result = await second.done;
      const after = lifeLedger.get(second.id);
      ctx.recorder.event('elan.result', { verdict: result.verdict, state: after?.state ?? null });
      if (result.verdict !== 'done') return { ok: false, diff: `the second Elan did not finish: ${result.reason}` };
      if (after?.state === 'active') return { ok: false, diff: `the second Elan left its row active: ${JSON.stringify(after)}` };
      if (lifeLedger.get(run2.row.id)?.state !== 'retired') return { ok: false, diff: `dead row not retired: ${JSON.stringify(lifeLedger.get(run2.row.id))}` };
      return { ok: true };
    } finally { store.close(); }
  },
}];
