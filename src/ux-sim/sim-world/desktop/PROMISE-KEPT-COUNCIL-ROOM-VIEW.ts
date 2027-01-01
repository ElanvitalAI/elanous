// PROMISE-KEPT-COUNCIL-ROOM-VIEW — the promise-named desktop scene is the shipped council-room proof.
// Keep the original GOAL scene as the landed check; this scene gives the contract reader the exact PROMISE-KEPT reference
// while reusing the same product-entry test and mutation checks rather than creating a synthetic second implementation.
import { simWorldScenarios as goalScenarios } from './GOAL-COUNCIL-ROOM-VIEW-PROOF.js';
import { councilRoomView } from '../../../../apps/pwa/src/lib/rooms-view.js';
import { readCouncilRows } from '../../../council-room/ledger.js';
import { redactCouncilText } from '../../../council-room/redact.js';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const goal = goalScenarios[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-COUNCIL-ROOM-VIEW',
  title: 'Council room promise: ledger-backed view@1 speech, minutes, seats and red-cell pointing',
  async run(ctx) {
    const old = await goal.run(ctx);
    if (!old.ok) return old;
    // Reuse the original fixture, not a claimed record of the actual incident.
    const rows = readCouncilRows(join(ctx.universeRoot, 'council', 'rows.jsonl')).map(row => ({
      ...row, evidence: row.metrics.map(m => `${m.name} ${m.value}${m.unit ?? ''}`).join(', '),
    }));
    for (const surface of ['desktop', 'pwa'] as const) for (const dimension of ['2d', '3d'] as const) for (const mode of ['replay', 'live'] as const) {
      const v = councilRoomView(rows, text => redactCouncilText(text, ['Globex Ltd']), { surface, dimension, mode, redCells: ['land'] });
      const checks: [string, unknown, unknown][] = [
        ['contract', v.contract, 'view@1'], ['surface', v.surface, surface], ['dimension', v.dimension, dimension], ['mode', v.mode, mode],
        ['order', v.turns.map(t => t.order), [1, 2]], ['speakers', v.turns.map(t => t.speaker), ['DSP', 'TC']],
        ['points', v.turns.map(t => t.point), [null, 'land']],
        ['seats', v.seats.map(s => s.position), dimension === '2d' ? [[0, 0], [1, 0]] : [[1, 0, 0], [-1, 0, 0]]],
        ['bubbles', v.turns.map(t => t.bubble), v.minutes],
      ];
      for (const [name, observed, expected] of checks) if (JSON.stringify(observed) !== JSON.stringify(expected))
        return simWorldFailure(`${surface}/${dimension}/${mode} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`, 'PWA council projection broken');
      if (/Globex|sk9fG3hJ2kL8mN1p/.test(JSON.stringify(v))) return simWorldFailure('expected redacted view, observed customer or secret', 'redaction broken');
    }
    for (const input of [[], [{ ...rows[0]!, speaker: ' ' }]]) {
      const v = councilRoomView(input, text => redactCouncilText(text));
      if (v.status !== 'empty' || v.label !== '회의 없음' || v.seats.length || v.turns.length || v.minutes.length)
        return simWorldFailure(`expected empty 회의 없음 room, observed ${JSON.stringify(v)}`, 'empty room broken');
    }
    return { ok: true };
  },
}];
