import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { addItem, setItem, setMust } from '../../../release-loop/checklist.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-DESK-PRIORITY-ROSTER-PROOF',
  title: 'Open MUST and P0 pregates pass a 60-job backlog in cut and roster order. Expired cuts lose priority.',
  async run(ctx) {
    const root = join(ctx.universeRoot, `desk-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    try {
      setElanousConfigDir(root, 'programmatic');
      const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
      const now = Date.UTC(2026, 11, 19, 0, ctx.seed);
      const host = `desk-sim-${ctx.seed}`;
      const stamp = new Date(now).toISOString();
      const readiness = { verdict: 'ready', at: stamp, failed: [], passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'] };
      recordWorldEvents([{ event: 'world-actor', at: stamp, by: 'loop:guardian',
        actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
          meta: { roles: ['gate'], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1: 0,
            memAvailGb: 128, factsAt: stamp, readiness } } }], ledgerPath);
      resetResourceFactsCache();
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const base = 1000 * ctx.seed;
      let at = now - 1000;
      const ask = (n: number) => submit(store, kinds, { kind: 'pregate-light', by: 'OP',
        params: { pr: String(base + n), head: (base + n).toString(16).padStart(40, 'a'),
          ...(n === 62 && ctx.seed % 2 === 0 ? { p0: '1' } : {}) } }, ++at);
      for (let i = 1; i <= 60; i++) ask(i);
      for (const n of [61, 62, 63, 64, 65, 66]) ask(n);
      // The board changes after submission. On even seeds the first ranked P1 still carries a stale P0 hint.
      const board = (version: string, minutes: number, cells: number[]) => {
        writeSchedule(version, { cutAt: new Date(now + minutes * 60_000).toISOString() }, 'OP', root);
        const ids = cells.map(n => `DESK-CELL-${n}`);
        writeRoster(root, { version, cells: ids, by: 'OP', nowMs: now });
        cells.forEach((n, i) => {
          const id = ids[i]!;
          addItem(version, { id, title: id, priority: n === 66 || n === 62 ? 'P1' : 'P0', doneCriterion: 'pregate green' });
          setItem(version, id, { evidence: `PR #${base + n}` }, 'OP');
          if (n === 66 || n === 61) setMust(version, id, { version, reason: 'cut', effect: 'blocks cut' }, 'OP');
        });
      };
      board('0.4.1', -1, [61]);
      board('0.4.2', 10, [62, 65, 64, 66]);
      board('0.4.3', 90, [63]);
      const observed: number[] = [];
      let report!: ReturnType<typeof liveDispatch>;
      // desk.admission.new_per_tick (#49845) caps launches per host per pass; drain the 6-slot room across passes.
      for (let tick = 0; tick < 6 && observed.length < 6; tick++) {
        report = liveDispatch(root, now + tick, {
          room: lane => lane === 'pregate' ? [{ host, free: 6 }] : [],
          launch: job => { observed.push(Number(job.params.pr) - base); return process.pid; },
        });
      }
      const expected = [66, 65, 64, 63, 62, 1];
      ctx.recorder.event('desk.launch-order', { observed, expected, queued: report.queued });
      if (observed.join() !== expected.join() || report.queued['pregate-light']?.count !== 60)
        return { ok: false, reason: 'C1/E1 pregate launch order or remaining backlog', diff: JSON.stringify({ expected, observed, queued: report.queued, firstWait: report.waiting?.[0] }) };
      return { ok: true };
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      resetResourceFactsCache();
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
  },
}];
