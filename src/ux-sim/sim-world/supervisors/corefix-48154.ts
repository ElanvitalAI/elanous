import { mkdirSync, mkdtempSync } from 'node:fs';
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
  id: 'COREFIX-48154',
  title: 'Explicit active PRs outrun the backlog even alongside SHA-bound old PRs',
  async run(ctx) {
    const root = join(ctx.universeRoot, `corefix-48154-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    try {
      setElanousConfigDir(root, 'programmatic');
      const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(mkdtempSync('/tmp/corefix-48154-'));
      const now = Date.UTC(2026, 11, 19, 0, ctx.seed);
      const host = `desk-sim-${ctx.seed}`;
      const stamp = new Date(now).toISOString();
      recordWorldEvents([{ event: 'world-actor', at: stamp, by: 'loop:guardian',
        actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
          meta: { roles: ['gate'], tags: ['role:gate'], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1: 0,
            memAvailGb: 128, factsAt: stamp } } }], ledgerPath);
      resetResourceFactsCache();
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const base = ctx.seed * 1000;
      let at = now - 1000;
      const ask = (n: number) => submit(store, kinds, { kind: 'pregate-light', by: 'OP',
        params: { pr: String(base + n), head: (base + n).toString(16).padStart(40, 'a') } }, ++at);
      for (let n = 1; n <= 60; n++) ask(n);
      for (const n of [61, 62, 63]) ask(n);
      const version = '0.4.27';
      writeSchedule(version, { cutAt: new Date(now + 60_000).toISOString() }, 'OP', root);
      writeRoster(root, { version, cells: ['MIXED-MUST', 'MIXED-P0', 'ORDINARY-P0'], by: 'OP', nowMs: now });
      for (const [id, n] of [['MIXED-MUST', 61], ['MIXED-P0', 62], ['ORDINARY-P0', 63]] as const) {
        addItem(version, { id, title: id, priority: 'P0', doneCriterion: 'pregate green' });
        const evidence = n === 63 ? `PR #${base + n}` : `PR #${base + n + 100} merged ${'a'.repeat(40)}\nPR #${base + n}`;
        setItem(version, id, { evidence }, 'OP');
      }
      setMust(version, 'MIXED-MUST', { version, reason: 'cut', effect: 'blocks cut' }, 'OP');
      const observed: number[] = [];
      const report = liveDispatch(root, now, {
        room: lane => lane === 'pregate' ? [{ host, free: 4 }] : [],
        launch: job => { observed.push(Number(job.params.pr) - base); return process.pid; },
      });
      const expected = [61, 62, 63, 1];
      const failures: string[] = [];
      for (const part of ['C1', 'E1', 'U1']) {
        if (observed.join() !== expected.join() || report.queued['pregate-light']?.count !== 59)
          failures.push(`${part}: expected ${expected.join(',')}/59, saw ${observed.join(',')}/${report.queued['pregate-light']?.count ?? 'missing'}`);
      }
      ctx.recorder.event('desk.launch-order', { observed, expected, queued: report.queued, waiting: report.waiting?.[0] });
      return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      resetResourceFactsCache();
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
  },
}];
