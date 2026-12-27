// GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF — cell ED73E9CB7F4D3799AC1C-14 (x15 «Organ tick stale» on
// elan/organs/op/ceo-ticks.jsonl, last row 2026-12-21T23:53, zero traces of the declared organs in any live
// registry or state root). The watcher's organ loop read the five declared organ YAMLs and required their tick
// files to move — organs the trigger registry has never operated on this root. A declaration alone invented a
// death: every sweep re-accused, the ladder promoted it x15, and the real signal drowned.
// The fix gates the organ loop on the registry: only an organ with a registry row (stage ≠ retired) can go
// stale; steward-mail (no graph) keeps its always-watch. C1: an unregistered organ never hits nor pollutes
// `missing`, a registered organ with no ticks at all is still caught, resumed ticks heal, a genuinely aged
// tick is caught again. E1 (in the .sim test, via a fresh subprocess): removing the registry gate re-accuses
// a never-operated organ — the same informational drop returns.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { openTriggerRegistry, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

// PLUGIN-ONLY-RATCHET: a graph id is policy, not code — derive it from the trigger declaration
// (graphs/triggers/op-ceo-tick.yaml) instead of hardcoding the value inside a src/ file.
const DECL_PATH = join(import.meta.dirname, '../../../../graphs/triggers/op-ceo-tick.yaml');
const GRAPH_ID = oldFormText(readFileSync(DECL_PATH, 'utf8'), DECL_PATH).match(/^graph_id:\s*(\S+)/m)?.[1]
  ?? (() => { throw new Error(`op-ceo-tick declaration carries no graph_id: ${DECL_PATH}`); })();

export const ORGAN = 'elan/organs/op/ceo-ticks.jsonl';
export const ORGAN_HIT = 'Organ tick stale:' + ORGAN;
export const TICK_T0 = Date.UTC(2026, 11, 23, 12, 0, 0);
export const MUTATION = "const operated = !graph || (() => { const db = openTriggerRegistry(root); try { return listTriggers(db).some(r => r.graphId === graph && r.stage !== 'retired'); } finally { db.close(); } })();";

type Pass = { active: string[]; missing: string[] };

export interface OrganSeen {
  thresholdMin: number;
  unregistered: { pass1: Pass; pass2: Pass };
  operatedNoTick: Pass;
  tickFresh: Pass;
  tickStale: Pass;
}

/** A long-lived watcher's memory: the organ has been watched for two hours already. */
export const seedWatcherState = (root: string, now: number) => {
  const home = join(root, 'loop-agents/fed-auditor/catch');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    started: now - 120 * 60_000, organStarted: { [ORGAN]: now - 120 * 60_000 },
    samples: [], sent: [], alerts: [], digestAt: now - 120 * 60_000, summary: [], pending: {}, urgent: {},
  }));
};

const io = {
  git: () => ({ status: 1, stdout: '', stderr: 'sim-no-git' }),
  door: () => ({ rc: 1, out: 'sim-no-door' }),
  snapshot: null,
  hosts: () => [] as string[],
  decisions: [] as { id: string; category: string; refs?: string[] }[],
  surgery: { wake: () => true, value: () => true, repair: () => 'sim-no-surgery' },
} satisfies Parameters<typeof catchTick>[2];

export async function organProof(root: string): Promise<OrganSeen> {
  const minute = 60_000;
  const periodMin = 15; // op-ceo-tick cron: every 15 minutes (organPeriods)
  const thresholdMin = periodMin * opsNumber('director-catch.yaml#periods', root);
  seedWatcherState(root, TICK_T0);
  // C1-a: the declaration alone — the x15 shape. Two sweeps, no death invented.
  const unregistered = {
    pass1: catchTick(root, TICK_T0, io).result as Pass,
    pass2: catchTick(root, TICK_T0 + 20 * minute, io).result as Pass,
  };
  // C1-b: the registry now operates this organ — and it has truly never ticked. Still death, plus the missing entry.
  const db = openTriggerRegistry(root);
  registerTrigger(db, { graphId: GRAPH_ID, file: 'op-ceo-tick.yaml', owner: 'OP', cron: '* * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: join(root, ORGAN) }, goalDeadlineMin: 10, maxAttempts: 1, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 15 });
  setTriggerStage(db, GRAPH_ID, 'live');
  db.close();
  const operatedNoTick = catchTick(root, TICK_T0 + 40 * minute, io).result as Pass;
  // C1-c: ticks resumed — the same operated organ does not accuse.
  mkdirSync(join(root, ORGAN, '..'), { recursive: true });
  const tickFile = join(root, ORGAN);
  writeFileSync(tickFile, '');
  utimesSync(tickFile, new Date(TICK_T0 + 57 * minute), new Date(TICK_T0 + 57 * minute));
  const tickFresh = catchTick(root, TICK_T0 + 60 * minute, io).result as Pass;
  // C1-d: the tick went quiet past the period multiple — a genuinely operated organ is caught again.
  const staleAt = TICK_T0 + 80 * minute;
  const old = new Date(staleAt - (thresholdMin + 30) * minute);
  utimesSync(tickFile, old, old);
  const tickStale = catchTick(root, staleAt, io).result as Pass;
  return { thresholdMin, unregistered, operatedNoTick, tickFresh, tickStale };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF',
  title: 'The organ-stale watcher only accuses organs the trigger registry operates; real deaths stay detected',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'organ-stale-'));
    try {
      const seen = await organProof(dir);
      ctx.recorder.event('fu-recovery-14.gate', { ...seen });
      const { unregistered: u, operatedNoTick: b, tickFresh: c, tickStale: d } = seen;
      const ok = !u.pass1.active.includes(ORGAN_HIT) && !u.pass1.missing.includes(ORGAN)
        && !u.pass2.active.includes(ORGAN_HIT) && !u.pass2.missing.includes(ORGAN)
        && b.active.includes(ORGAN_HIT) && b.missing.includes(ORGAN)
        && !c.active.includes(ORGAN_HIT) && !c.missing.includes(ORGAN)
        && d.active.includes(ORGAN_HIT);
      if (!ok) return { ok: false, reason: 'C1 registry gate mis-judges organ liveness', diff: JSON.stringify(seen) };
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
