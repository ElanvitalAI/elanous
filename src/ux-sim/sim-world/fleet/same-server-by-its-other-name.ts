// Synthetic failure and fleet boundary; the conductor graph, ledger, holds and cards are real.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { changeOperatorHostHold, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-SERVER-BY-ITS-OTHER-NAME', title: 'A retry goes to another machine, while holds keep their full names',
  async run({ universeRoot }) {
    const old = getTestStateRoot();
    setTestStateRoot(universeRoot);
    try {
      mkdirSync(join(universeRoot, 'nexus'), { recursive: true });
      writeFileSync(join(universeRoot, 'nexus', 'host-registry.json'), JSON.stringify({ version: 1, hosts: {
        h1: { host: 'h1', aliases: ['h1.example', 'side-door'], channel: 'unknown', installedSha: '', lastHeartbeatMs: 0, state: 'unknown' },
        h2: { host: 'h2', aliases: ['h2.example'], channel: 'unknown', installedSha: '', lastHeartbeatMs: 0, state: 'unknown' },
      } }));
      const fail = (what: string, detail: unknown) => simWorldFailure(`${what}: ${JSON.stringify(detail)}`);
      for (const mode of ['only-alias', 'other', 'non-prefix-alias', 'hold'] as const) {
        const hosts = mode === 'only-alias' ? ['h1', 'h1.example'] : mode === 'non-prefix-alias' ? ['h1', 'side-door', 'h2'] : mode === 'hold' ? ['h1', 'h1.example', 'h1.other'] : ['h1', 'h1.example', 'h2'];
        const w = world(universeRoot, mode, { goals: [goal('G', 'placed', 'first')], batches: [batchRow('first', ['G'])], hosts });
        const cards: string[] = [];
        const ports = { ...w.d('ports').ports,
          mail: (key: string, _from: string, _to: string, body: string) => { if (key.startsWith('fleet-card:')) cards.push(body); return true; },
          readBatch: (_host: string, batch: string) => w.seen.ended.includes(batch) ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'failed', summary: 'first stopped\nfirst last line' }] }) : null,
        } as unknown as ConductorPorts;
        const round = (n: number) => walkConductorGraph({ ...w.d(`${mode}-${n}`, n), ports });
        if (mode === 'hold') changeOperatorHostHold(w.d('hold'), 'h1.example', 'OP', { until: w.d('until', 1000).now.toISOString(), why: 'maintenance' });
        w.seen.ended.push('first');
        await round(0); await round(500); await round(501);
        const row = w.goals().G!;
        if (mode === 'only-alias') {
          if (w.seen.launched.length || row.status !== 'carded' || row.cls !== 'no-other-server' || cards.length !== 1 || !cards[0]!.includes('no other server: first last line')) return fail(mode, { launched: w.seen.launched, row, cards });
        } else {
          const target = mode === 'hold' ? 'h1.other' : 'h2';
          const ledger = JSON.parse(readFileSync(join(w.dir, 'ledger.json'), 'utf8'));
          if (w.seen.launched.join() !== `${target}:G` || row.host !== target || ledger.batches[row.batch!]?.host !== target || cards.length) return fail(mode, { launched: w.seen.launched, row, cards });
          if (mode === 'hold' && (!ledger.operatorHostHolds?.['h1.example']?.fullHostKey || ledger.operatorHostHolds?.h1)) return fail('hold key was shortened', ledger.operatorHostHolds);
        }
      }
      // A fresh goal has no retry exclusion: the full-name hold itself must
      // block h1.example without also blocking the distinct h1.other.
      const held = world(universeRoot, 'fresh-hold', { goals: [goal('FRESH', 'verified')], batches: [], hosts: ['h1.example', 'h1.other'] });
      changeOperatorHostHold(held.d('hold'), 'h1.example', 'OP', { until: held.d('until', 1000).now.toISOString(), why: 'maintenance' });
      await walkConductorGraph(held.d('fresh'));
      if (held.seen.launched.join() !== 'h1.other:FRESH') return fail('full-name hold did not block only its named host', held.seen.launched);
      return { ok: true };
    } finally { setTestStateRoot(old ?? null); }
  },
}];
