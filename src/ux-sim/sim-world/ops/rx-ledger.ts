import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as chaos } from '../chaos/goal-rx-ledger-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RX-LEDGER',
    title: 'Triage prescriptions close on verified outcomes and legacy elans keep running',
    async run(ctx) {
      const proof = chaos.find(scene => scene.id === 'GOAL-RX-LEDGER-PROOF');
      if (!proof) return simWorldFailure('Missing RX-LEDGER chaos proof');
      const result = await proof.run(ctx);
      if (!result.ok) return result;

      // Inspect the append history directly. The folded ledger only exposes the final state.
      const path = join(ctx.universeRoot, 'elan/train-manager/rx.jsonl');
      const rows = readFileSync(path, 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(row => row.id === 'rx-land-1');
      const history = rows.map(row => row.status);
      ctx.recorder.event('rx-ledger-history', { history });
      if (history.join(',') !== 'open,done,verified' || rows[1]?.why !== 'role:TRAIN-MANAGER/park: done') {
        return simWorldFailure(`Expected open, done by park, verified. Observed ${JSON.stringify(rows)}`);
      }
      const [rx] = rows;
      if (rx.kind !== 'rx' || rx.actor !== 'role:TRAIN-MANAGER/park' || rx.door !== 'land.park'
        || rx.due !== '2026-12-09T10:20:00.000Z' || rx.verify !== 'lands_per_hour >= 22'
        || rx.succession?.join('>') !== 'TRAIN-MANAGER-DEPUTY>OP>DIRECTOR' || rx.treg !== 'none') {
        return simWorldFailure(`Incomplete persisted prescription: ${JSON.stringify(rx)}`);
      }
      return { ok: true };
    },
  },
];
