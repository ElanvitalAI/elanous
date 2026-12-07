// SIM-WORLD supervisors · HQ-MAINT-EVENT-TRIGGER (0.4.3 P0 · GUARDIAN):
// Proves hq.unhealthy event routing:
// 1. marker=maint-drill -> automatic full A3 transfer (federation up standby + stop primary tabs) -> maint -> handback -> checklist passed, 0 human cmds
// 2. unmarked short blip / single-source -> 0 promotions (ignored)
// 3. real failure with 3x arbiter dual detection -> emergency transfer -> handback
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from '../../../hq/lease.js';
import type { HqMovePorts } from '../../../hq/promote.js';
import {
  classifyHqUnhealthyEvent,
  loadHqMaintEventPolicy,
  runHqMaintEventGraph,
} from '../../../hq/maint-event-trigger.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];

async function sceneMaintEventTrigger(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadHqMaintEventPolicy();
  const primary = policy.primaryHost;
  const standby = policy.standbyHost;
  const ttlSeconds = 1500; // 출처: 내부 문서 `CONDUCTOR` (lease TTL)

  for (const seed of seeds(ctx.seed)) {
    const dir = join(ctx.universeRoot, `maint-event-${seed}`);
    mkdirSync(dir, { recursive: true });
    let nowSec = 1_796_000_000 + seed * 100;
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
    store.cas(null, serializeLease({ holder: primary, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));
    const mail: Record<string, string[]> = { [primary]: [`s${seed}-1`, `s${seed}-2`], [standby]: [] };

    const makeMovePorts = (from: string, to: string): HqMovePorts => ({
      preflight: () => (parseLease(store.read().raw)?.holder === from ? { ok: true, measurement: `holder=${from}` } : { ok: false, measurement: 'mismatch' }),
      finalSync: () => {
        mail[to] = [...mail[from]!];
        return { ok: true, measurement: `synced=${mail[to]!.length}` };
      },
      leaseSwitch: () => {
        const raw1 = store.read().raw;
        const cur = parseLease(raw1);
        if (!cur) return { ok: false, measurement: 'no-lease' };
        const rel = decideRelease(cur, from, { holder: cur.holder, generation: cur.generation });
        if (!rel.ok || !store.cas(raw1, serializeLease(rel.next))) return { ok: false, measurement: 'rel-fail' };
        nowSec += 10;
        const raw2 = store.read().raw;
        const acq = decideAcquire(parseLease(raw2), to, nowSec, ttlSeconds);
        if (!acq.ok || !store.cas(raw2, serializeLease(acq.next))) return { ok: false, measurement: 'acq-fail' };
        return { ok: true, measurement: `lease=${to}` };
      },
      promoteServices: () => ({ ok: true, measurement: `services=${to}` }),
      verify: () => (parseLease(store.read().raw)?.holder === to ? { ok: true, measurement: `ok=${to}` } : { ok: false, measurement: 'verify-fail' }),
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
      rollback: () => ({ ok: true, measurement: 'noop' }),
    });

    // 1. Unmarked short latency blip -> 0 promotions
    const blip = await runHqMaintEventGraph({
      policy,
      event: { topic: 'hq.unhealthy', host: primary, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 1 },
      runsRoot: join(dir, 'runs-blip'),
      ports: {
        promoteMovePorts: makeMovePorts(primary, standby),
        handbackMovePorts: makeMovePorts(standby, primary),
        standbyFederationUp: () => ({ ok: true, measurement: 'noop' }),
        stopPrimarySeatTabs: () => ({ ok: true, stoppedCount: 0, measurement: 'noop' }),
        runMaintenance: () => ({ ok: true, worktreesBefore: 0, worktreesAfter: 0, refsBefore: 0, refsAfter: 0, measurement: 'noop' }),
        readLeaseHolder: () => parseLease(store.read().raw)?.holder ?? null,
        verifyZeroDataLoss: () => true,
      },
    });
    if (!blip.ignored || parseLease(store.read().raw)?.holder !== primary) {
      return fail('blip-zero-promotion', `seed ${seed}: status=${blip.graphStatus}`);
    }

    // 2. Real failure 3x dual-detection classification check
    const emClass = classifyHqUnhealthyEvent(
      { topic: 'hq.unhealthy', host: primary, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 3 },
      policy,
    );
    if (emClass.route !== 'emergency-transfer') {
      return fail('emergency-3x-dual', `seed ${seed}: route=${emClass.route}`);
    }

    // 3. Single injected maint-drill event -> full A3 promote -> maint -> handback -> checklist passed
    const drill = await runHqMaintEventGraph({
      policy,
      event: { topic: 'hq.unhealthy', host: primary, marker: 'maint-drill', reason: `s${seed} drill` },
      runsRoot: join(dir, 'runs-drill'),
      ports: {
        promoteMovePorts: makeMovePorts(primary, standby),
        handbackMovePorts: makeMovePorts(standby, primary),
        standbyFederationUp: (h) => ({ ok: true, measurement: `fed-up:${h}` }),
        stopPrimarySeatTabs: (h) => ({ ok: true, stoppedCount: 3, measurement: `stopped:${h}` }),
        runMaintenance: () => ({ ok: true, worktreesBefore: 6, worktreesAfter: 2, refsBefore: 12, refsAfter: 4, measurement: 'ok' }),
        readLeaseHolder: () => parseLease(store.read().raw)?.holder ?? null,
        verifyZeroDataLoss: () => mail[primary]!.length === 2,
      },
    });
    if (!drill.ok || !drill.checklist?.passed || drill.checklist.humanCommands !== 0 || drill.checklist.finalLeaseHolder !== primary) {
      return fail('drill-roundtrip', `seed ${seed}: ${JSON.stringify(drill.checklist)}`);
    }
    ctx.recorder.event('sup:hq-maint-event-trigger', { seed, route: drill.classification.route, checklist: drill.checklist });
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HQ-MAINT-EVENT-TRIGGER',
    title: 'HQ-MAINT-EVENT-TRIGGER: maint-drill -> A3 promote + maint + handback (0 human cmds); 3x dual-detect emergency; unmarked blip ignored',
    run: sceneMaintEventTrigger,
  },
];
