import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-160CB17DB0B398DF383B-4696-PROOF',
  title: 'An avoided verdict reaches the failure inbox',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12);
      const kinds = loadJobKinds();
      const added = writeHost({ op: 'add', host: 'spot1', by: 'GUARDIAN', reason: 'simulated host', health: 'ready', roles: ['gate'] }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) });
      if (added.result !== 'applied') return { ok: false, reason: 'host setup failed', diff: added.why };
      const spare = writeHost({ op: 'add', host: 'spare', by: 'GUARDIAN', reason: 'simulated host', health: 'ready', roles: ['gate'] }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) });
      if (spare.result !== 'applied') return { ok: false, reason: 'host setup failed', diff: spare.why };
      submit(liveDeskStore(root), kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), avoid_hosts: 'spot1', avoid_log: 'spot1,spot1' } }, start);
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), boundary: {
        room: lane => lane === 'pregate' ? [{ host: 'spot1', free: 4 }] : [], laneCap: () => null,
        launch: () => { throw new Error('avoided host must not launch'); },
      } });
      // source: #63689 — allow the verdict to pass its late threshold.
      const result = await tick({ stateRoot: root, nowMs: start + 80 * 60_000 });
      const rows = failures(root).filter(row => row.ref === 'gate-verdict:avoided');
      ctx.recorder.event('verdict.avoided', { summary: result.summary, rows });
      if (rows.length !== 1 || rows[0]?.line !== 'Gate verdicts held: avoided')
        return { ok: false, reason: 'avoided verdict did not reach the failure inbox', diff: JSON.stringify(rows) };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
