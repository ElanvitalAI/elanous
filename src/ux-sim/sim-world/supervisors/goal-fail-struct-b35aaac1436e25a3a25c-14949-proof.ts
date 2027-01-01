import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';

// 칸: FAIL-STRUCT-B35AAAC1436E25A3A25C-14949 · SCENE-AUTHOR-476C9655423391CF291D44E8
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-B35AAAC1436E25A3A25C-14949-PROOF',
  title: 'Placement rejection waits notify the server owner without opening repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12);
      writeHost({ op: 'add', host: 'stale-host', health: 'ready', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) });
      resetResourceFactsCache();
      const kinds = loadJobKinds(), store = liveDeskStore(root);
      submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '12', head: 'a'.repeat(40) } }, start);
      const messages: Array<{ body: string; key: string }> = [];
      let reachable = false;
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        tellServers: (body, key) => { if (!reachable) return false; messages.push({ body, key }); return true; },
        boundary: { room: () => [{ host: 'stale-host', free: 4, tags: [] }], laneCap: () => null, launch: () => { throw new Error('rejected host must not launch'); } } });
      // source: #63689 — exercise the late verdict and its retry after a failed notification.
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any;
      const failed = await run(20);
      reachable = true;
      const retried = await run(21), repeated = await run(22);
      // source: #63689 — observe the same wait after the repair rest period.
      const later = await run(400);
      const records = failures(root);
      ctx.recorder.event('placement-rejection', { failed: failed.verdict, retried: retried.verdict, repeated: repeated.verdict, later: later.verdict, messages, records });
      if (failed.verdict.steps[0]?.code !== 'placement rejected candidates' || failed.verdict.steps[0]?.count !== 1 || failed.verdict.results[0]?.ok !== false || retried.verdict.results[0]?.ok !== true || messages.length !== 1 || messages[0]?.key !== 'checks-wait-for-a-server:2026-12-23T12:00' || !messages[0]?.body.startsWith('1 checks wait for a server since 2026-12-23T12:00Z (21 min): placement rejected candidates:') || records.length !== 0)
        return simWorldFailure(`placement notification or repair mismatch: ${JSON.stringify({ failed: failed.verdict, retried: retried.verdict, repeated: repeated.verdict, messages, records })}`);
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
