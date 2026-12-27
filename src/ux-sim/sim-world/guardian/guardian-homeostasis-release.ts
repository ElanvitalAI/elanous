// GUARDIAN-HOMEOSTASIS-RELEASE — every load (move-heavy-work maintenance window) and disk hold homeostasis places has a release
// duty: once the measured reading is back under the class's re-admit line, the guardian's next consume-prescriptions tick (or the
// disk-pressure duty when it runs first) lifts the hold without running a relief door and leaves a `hold-release` row in the
// homeostasis ledger. A `host-exclude` reach hold is skipped by consume-prescriptions and released when `host-facts` confirms reach.
// Drives the REAL playbooks with the REAL kit ports (world ledger · homeostasis ledger) in ctx.universeRoot;
// only the host readings, reachability, relief doors and prescription queue are fakes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const PLAYBOOKS = 'graphs/loop-agents/guardian/homeostasis';

export const runHomeostasisReleaseProof: SimWorldScenario['run'] = async (ctx) => {
  const [loadHost, diskHost, stillHot, diskEarly, reachHost] = ['sim-gate-a', 'sim-gate-b', 'sim-gate-c', 'sim-gate-d', 'sim-gate-e'] as const;
  const hosts: readonly string[] = [loadHost, diskHost, stillHot, diskEarly, reachHost];
  const path = resourceLedgerPath(ctx.universeRoot);
  const live = kitPorts(ctx.universeRoot);
  recordWorldEvents(hosts.map((host, i) => ({
    event: 'world-actor', at: new Date().toISOString(), by: 'sim', actor: {
      id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, heartbeatSource: 'host-registry', slaMin: 60,
      meta: { health: 'healthy', roles: ['gate'], priority: i, diskFreeMb: 300_000 },
    },
  })), path);

  const actor = (host: string) => foldWorld(readResourceLedger(path), new Date()).actors.find(a => a.id === `host:${host}`);
  const load: Record<string, number> = { [loadHost]: 2.4, [diskHost]: 0.2, [stillHot]: 2.0, [diskEarly]: 0.2, [reachHost]: 0.2 };
  const disk: Record<string, number> = { [loadHost]: 600, [diskHost]: 20, [stillHot]: 600, [diskEarly]: 20, [reachHost]: 600 };
  const reach: Record<string, boolean> = { [loadHost]: true, [diskHost]: true, [stillHot]: true, [diskEarly]: true, [reachHost]: false };
  const doors: string[] = [];
  const rx: Array<Record<string, unknown>> = [];
  const consumed = new Set<unknown>();
  const ports = {
    ...live,
    // the fleet view from the real world ledger fold (resource-facts host registry is outside this sandbox) — holdNote exactly as
    // live.hosts() derives it: meta.maintenance written by homeostasis
    hosts: () => hosts.map(h => {
      const a = actor(h); const hold = a?.meta.maintenance as { by?: string; note?: string } | null | undefined;
      return { host: h, hq: false, health: String(a?.meta.health ?? 'unknown'), note: null, ...(hold?.by === 'homeostasis' && typeof hold.note === 'string' ? { holdNote: hold.note } : {}) };
    }),
    reachable: (h: string) => reach[h] ?? true,
    loadRatio: (h: string) => load[h] ?? null,
    diskSpace: (h: string) => disk[h] == null ? null : ({ totalGb: 1000, freeGb: disk[h]! }),
    runDoor: (h: string, argv: readonly string[]) => { doors.push(`${h}: ${argv.join(' ')}`); return { ok: true, line: 'ok' }; },
    prescriptions: () => rx.filter(r => !consumed.has(r.finding)),
    consume: (row: Record<string, unknown>) => { consumed.add(row.finding); },
    card: () => {},
  };
  const opts = { owner: 'guardian', by: 'GUARDIAN', degraded: false, forbidArgv: ['release', 'cut', 'push'] };
  const tick = () => runPlaybook(`${PLAYBOOKS}/consume-prescriptions.yaml`, 'K-GUARDIAN-DUTY-RX', ports, { ...opts, duty: 'consume-prescriptions' });
  const holdOf = (host: string) => (actor(host)?.meta.maintenance as { by?: string; note?: string } | null | undefined) ?? null;
  const ledger = join(ctx.universeRoot, 'homeostasis', 'emergency.jsonl');
  const ledgerRows = () => existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : [];
  const releaseRows = () => ledgerRows()
    .filter(r => r.kind === 'hold-release').map(r => `${String(r.host)}:${String(r.class)}:${String(r.measured)}:${String(r.ok)}`);

  // Legacy load holds (older version before LOAD-HOLD-RETURNS-BY-LOAD stopped closing busy hosts)
  for (const [h, pct] of [[loadHost, '240%'], [stillHot, '200%']] as const) {
    ports.setHealth(h, 'unhealthy', `homeostasis:move-heavy-work ${pct} (by GUARDIAN)`);
  }
  const st = ports.readState();
  ports.writeState({ ...st, excluded: [...st.excluded, loadHost, stillHot] });

  // tick 1 — the auditor prescribes disk holds and a host-exclude reach hold (after 2 prior unreachable sweeps so the 3rd excludes)
  runPlaybook(`${PLAYBOOKS}/host-facts.yaml`, 'K-GUARDIAN-DUTY-HOSTS', ports, { ...opts, duty: 'host-facts' });
  runPlaybook(`${PLAYBOOKS}/host-facts.yaml`, 'K-GUARDIAN-DUTY-HOSTS', ports, { ...opts, duty: 'host-facts' });
  rx.push({ finding: 'D-1', host: diskHost, sign: 'disk', action: 'disk-pressure-gc', deadline: new Date().toISOString() });
  rx.push({ finding: 'D-2', host: diskEarly, sign: 'disk', action: 'disk-pressure-gc', deadline: new Date().toISOString() });
  rx.push({ finding: 'R-1', host: reachHost, sign: 'host-exclude', action: 'host-exclude', deadline: new Date().toISOString() });
  const first = tick();
  const heldLoad = holdOf(loadHost); const heldDisk = holdOf(diskHost); const heldHot = holdOf(stillHot);
  const heldEarly = holdOf(diskEarly); const heldReach = holdOf(reachHost);

  // Finding 1: diskEarly recovers and disk-pressure duty runs BEFORE consume-prescriptions tick — it must still leave a hold-release row
  disk[diskEarly] = 300;
  runPlaybook(`${PLAYBOOKS}/disk-pressure.yaml`, 'K-GUARDIAN-DUTY-DISK', ports, { ...opts, duty: 'disk-pressure', onlyHost: diskEarly });
  const earlyAfterDiskDuty = [holdOf(diskEarly), actor(diskEarly)?.meta.health];
  const earlyReleaseRows = releaseRows();

  // measured recovery: load falls on loadHost (stillHot stays above 1.0) · disk frees on diskHost · reachHost answers again
  load[loadHost] = 0.3; load[stillHot] = 1.2; disk[diskHost] = 300; reach[reachHost] = true;
  const doorsBefore = doors.length;
  const second = tick();
  // Finding 2: consume-prescriptions skips reach-owned `homeostasis:host-exclude`; host-facts sweep lifts it on reach recovery
  const reachAfterConsume = [holdOf(reachHost)?.by, actor(reachHost)?.meta.health];
  runPlaybook(`${PLAYBOOKS}/host-facts.yaml`, 'K-GUARDIAN-DUTY-HOSTS', ports, { ...opts, duty: 'host-facts' });
  const reachAfterFacts = [holdOf(reachHost), actor(reachHost)?.meta.health];

  const checks: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['tick 1 consumed all prescriptions', first.failed, []],
    ['load window held', heldLoad?.by, 'homeostasis'],
    ['disk hold held', heldDisk?.by, 'homeostasis'],
    ['control load hold held', heldHot?.by, 'homeostasis'],
    ['early disk hold held', heldEarly?.by, 'homeostasis'],
    ['host-exclude reach hold held', heldReach?.note?.startsWith('homeostasis:host-exclude'), true],
    ['disk duty releases diskEarly', earlyAfterDiskDuty, [null, 'healthy']],
    ['disk duty leaves hold-release row', earlyReleaseRows, ['sim-gate-d:disk:300 GB free:true']],
    ['tick 2 ok', second.failed, []],
    ['C1 E1 U1 load hold after the load fell', [holdOf(loadHost), actor(loadHost)?.meta.health], [null, 'healthy']],
    ['C1 E1 disk hold after the free space came back', [holdOf(diskHost), actor(diskHost)?.meta.health], [null, 'healthy']],
    ['still-hot host stays held', [holdOf(stillHot)?.by, actor(stillHot)?.meta.health], ['homeostasis', 'reserved']],
    ['consume-prescriptions skips host-exclude reach hold', reachAfterConsume, ['homeostasis', 'reserved']],
    ['host-facts releases host-exclude on reach recovery', reachAfterFacts, [null, 'healthy']],
    ['C1 E1 cleaning doors run on the tick that ended the load hold and the disk hold', doors.length - doorsBefore, 0],
    ['C1 holds left once every reading recovered (load, disk, disk freed by the disk duty, unreachable host)', [loadHost, diskHost, diskEarly, reachHost].filter(h => holdOf(h)), []],
    ['C1 holds that no release duty owns', ledgerRows().filter(r => r.kind === 'hold-unowned').map(r => `${String(r.host)}:${String(r.hold)}`), []],
    ['release rows retained', releaseRows(), ['sim-gate-d:disk:300 GB free:true', 'sim-gate-a:load:load/cores 0.30:true', 'sim-gate-b:disk:300 GB free:true']],
    ['release rows survive a third tick', (tick(), releaseRows().length), 3],
  ];
  const failures: string[] = [];
  for (const [check, actual, expected] of checks) {
    ctx.recorder.event('guardian.hold-release-check', { check, actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${check}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-HOMEOSTASIS-RELEASE',
    title: 'Homeostasis load and disk holds auto-release on measured recovery with a release row',
    run: runHomeostasisReleaseProof,
  },
];
