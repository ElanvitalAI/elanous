import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-088FB0BB758582B19796-6172-PROOF',
  title: 'A lane-cap wait reaches the server owner without a repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      // source: src/ux-sim/sim-world/supervisors/gate-body-end-to-verdict.ts
      const start = Date.UTC(2026, 11, 23, 12);
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      const store = liveDeskStore(root);
      submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
      const sent: string[] = [];
      let available = false;
      const tick = gateDeskScaleWith({
        tellServers: (body, key) => { if (!available) return false; sent.push(`${key} | ${body}`); return true; },
        mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        boundary: { room: () => [], laneCap: () => 0, launch: () => { throw new Error('zero room cannot launch'); } },
      });
      // source: src/ux-sim/sim-world/supervisors/gate-body-end-to-verdict.ts
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any;
      const first = await run(20), second = await run(50), unheard = await run(80);
      available = true;
      const retried = await run(81), later = await run(802);
      const records = failures(root);
      ctx.recorder.event('lane-cap', { first: first.verdict, second: second.verdict, unheard: unheard.verdict, retried: retried.verdict, later: later.verdict, sent, records });
      if (first.verdict.steps[0]?.code !== 'lane cap' || first.verdict.steps[0]?.count !== 1 || first.verdict.results[0]?.way !== 'gate-room-request' || first.verdict.results[0]?.ok !== false || second.verdict.results[0]?.way !== 'closed-hosts-recheck' || second.verdict.results[0]?.ok !== true || unheard.verdict.results[0]?.way !== 'repair' || unheard.verdict.results[0]?.ok !== false || retried.verdict.results[0]?.way !== 'repair' || retried.verdict.results[0]?.ok !== true || sent.length !== 1 || !sent[0]?.includes('checks-wait-for-a-server:2026-12-23T12:00 | 1 checks wait for a server since 2026-12-23T12:00Z (81 min):') || records.length !== 0) {
        return { ok: false, reason: 'lane-cap wait was not retried and reported once without a failure record', diff: JSON.stringify({ first: first.verdict, second: second.verdict, unheard: unheard.verdict, retried: retried.verdict, later: later.verdict, sent, records }) };
      }
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
