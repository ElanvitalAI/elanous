// Exercise the shipped TC Rx hook and registry in an isolated universe; no shadow mode.
import { join, resolve } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { liveSubRxTick } from '../../../kit/elan-organ/rx-levers-live.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-LEVER-SUBCOORD-IDLE-STALLED',
  title: 'Subcoordinator idle reassignment and stalled wake',
  async run({ universeRoot: root, recorder }) {
    const now = new Date('2026-12-20T02:30:00Z');
    const ledger = loadElanLedgerPolicy();
    const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
    const repo = resolve(import.meta.dir, '../../../..');
    const db = openTriggerRegistry(root);
    try {
      for (const id of ['fleet-conductor', 'rail-canary-agent'])
        registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers', `${id}.yaml`), repo), { now });
    } finally { db.close(); }
    const seed = (part: string, actor: string, kpi: string) => {
      const id = `tc:subcoord:${part}@${now.toISOString()}`;
      appendRx(file, [rxRow({ id, actor, elan: 'TC', kpi, symptom: part, door: 'repair', due: '2026-12-20T04:30:00Z', verify: `${kpi} <= 0`, succession: ['TC', 'OP'] }, now, ledger)]);
      return id;
    };
    const idle = seed('idle:DSP', 'DSP', 'subcoord_breached:DSP');
    const stalled = seed('stalled:RAIL-CANARY', 'RUN-DOCTOR', 'subcoord_silent:RAIL-CANARY');
    const a = liveSubRxTick(root, 'DSP', now);
    const b = liveSubRxTick(root, 'RUN-DOCTOR', now);
    const rows = () => readRx(file);
    const fires = () => {
      const d = openTriggerRegistry(root);
      try { return d.query('SELECT graph_id, status FROM graph_trigger_fires ORDER BY graph_id').all(); } finally { d.close(); }
    };
    const fail = (reason: string) => ({ ok: false as const, reason, diff: JSON.stringify({ a, b, rows: rows(), fires: fires() }) });
    if (rows().find(r => r.id === idle)?.status !== 'done') return fail('idle reassignment was not done');
    if (rows().find(r => r.id === stalled)?.status !== 'done') return fail('stalled wake was not done');
    if (JSON.stringify(fires()) !== '[{"graph_id":"fleet-conductor","status":"retry-wait"},{"graph_id":"rail-canary-agent","status":"retry-wait"}]') return fail('expected one real registry request for each action');
    liveSubRxTick(root, 'DSP', now);
    liveSubRxTick(root, 'RUN-DOCTOR', now);
    if (fires().length !== 2) return fail('repeated tick duplicated an action');
    const bad = seed('stalled:UNKNOWN', 'RUN-DOCTOR', 'subcoord_silent:UNKNOWN');
    liveSubRxTick(root, 'RUN-DOCTOR', now);
    if (rows().find(r => r.id === bad)?.status === 'done' || fires().length !== 2) return fail('unknown loop became a successful wake');
    recorder.event('rx-actions', { idle: 'dsp-reassign', stalled: 'relaunch', requests: 2 });
    return { ok: true };
  },
}];
