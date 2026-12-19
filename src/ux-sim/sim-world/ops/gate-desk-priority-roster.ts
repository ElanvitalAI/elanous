import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { addItem, setItem, setMust } from '../../../release-loop/checklist.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-PRIORITY-ROSTER',
  title: 'December 18 cut priorities outrun the OP pregate backlog',
  async run(ctx) {
    const root = join(ctx.universeRoot, `desk-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    try {
      setElanousConfigDir(root, 'programmatic');
      const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
      const now = Date.parse('2026-12-18T17:45:00+09:00') + ctx.seed;
      const host = 'desk-sim';
      writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'isolated desk room' }, { ledgerPath, now: new Date(now) });
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      let at = now - 60_000;
      const ask = (pr: number) => submit(store, kinds, {
        kind: 'pregate-light', by: 'OP', params: { pr: String(pr), head: pr.toString(16).padStart(40, 'a') },
      }, ++at);
      for (let pr = 47001; pr <= 47060; pr++) ask(pr);
      const late = [48000, 47971, 47870, 47903, 47956, 47978];
      for (const pr of ctx.seed % 2 ? late : late.reverse()) ask(pr);

      // Synthetic ledger assignments made after submission. The asks carry only PR and head.
      const board = (version: string, minutes: number, prs: number[], must: number[]) => {
        writeSchedule(version, { cutAt: new Date(now + minutes * 60_000).toISOString() }, 'OP', root);
        const cells = prs.map(pr => `CUT-${pr}`);
        writeRoster(root, { version, cells, by: 'OP', nowMs: now });
        for (const [i, pr] of prs.entries()) {
          const id = cells[i]!;
          addItem(version, { id, title: id, priority: 'P0', doneCriterion: 'pregate green' });
          setItem(version, id, { evidence: `PR #${pr}` }, 'OP');
          if (must.includes(pr)) setMust(version, id, { version, reason: 'cut', effect: 'blocks cut' }, 'OP');
        }
      };
      board('0.4.19', -1, [48000], [48000]);
      board('0.4.20', 15, [47903, 47978, 47870], [47978]);
      board('0.4.21', 90, [47971, 47956], [47956]);
      const observed: number[] = [];
      const report = liveDispatch(root, now, {
        room: lane => lane === 'pregate' ? [{ host, free: 6 }] : [],
        launch: job => { observed.push(Number(job.params.pr)); return process.pid; },
      });
      const expected = [47978, 47956, 47903, 47870, 47971, 47001];
      ctx.recorder.event('desk.launch-order', { observed, expected, queued: report.queued });
      if (observed.join() !== expected.join() || report.queued['pregate-light']?.count !== 60)
        return { ok: false, reason: 'C1/E1 pregate launch order or remaining backlog', diff: JSON.stringify({ expected, observed, report }) };
      return { ok: true };
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
  },
}];
