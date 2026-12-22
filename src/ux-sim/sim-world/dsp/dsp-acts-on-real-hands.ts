// 12-22: DSP spent its acts on hands that exist only in the registry. Eight seats without a pane and ready cells must cost no act;
// a seat without a pane that still holds a cell, by the hand pool or only by the board, gives the cell back, without mail; a cell that stays held is a failed act.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-ACTS-ON-REAL-HANDS',
  title: 'Seats without a pane cost no act unless they hold a cell',
  async run({ universeRoot, seed }) {
    const now = new Date('2026-12-22T10:26:35Z'); const card = loadCard('dsp');
    const tick = async (name: string, frees: boolean) => {
      const root = join(universeRoot, `${name}-${seed}`); mkdirSync(root, { recursive: true });
      const memory = fileAgentMemory(root, card.id, card.supervisor); const mail: string[] = []; const freed: string[] = [];
      const cell = (id: string, owner?: string) => ({ id, title: id, status: 'yellow' as const, paths: [], ...(owner ? { owner } : {}) });
      const deps: DspDeps = {
        readHands: () => [...[19, 26, 27, 29, 31, 32, 33, 35].map(n => ({ seat: `HAND-${n}`, state: 'no-pane' as const })),
          { seat: 'HAND-34', state: 'no-pane', cell: 'HELD' }, { seat: 'HAND-36', state: 'no-pane' }, { seat: 'HAND-01', state: 'working', cell: 'BUSY' }],
        readCells: () => ({ version: '0.4.24', cells: [cell('HELD', 'HAND-34'), cell('ON-BOARD', 'HAND-36'), cell('BUSY', 'HAND-01'), ...Array.from({ length: 10 }, (_, i) => cell(`READY-${i}`))] }),
        // the stuck-hands reading names an empty seat and one that holds a cell; neither gets mail
        readStuck: () => ({ line: 'two stopped', fuel: [], tally: { count: 2, oldest: null, owners: [], unobserved: [],
          hands: [19, 34].map(n => ({ seat: `HAND-${n}`, owner: 'DSP', ageMs: 5_400_000, sources: ['block'] as const, why: 'block' })) } }),
        readHints: () => ({}), hint: () => {}, unhint: () => false, modelFor: () => ({ line: '', tier: 'easy' }),
        unclaim: (id, seat) => { if (frees) freed.push(`${id}@${seat}`); return frees; },
        post: (_key, to) => { mail.push(to); return 1; }, wake: seat => { mail.push(seat); return 'woke'; },
      };
      const r = await tickAgent(card, createBody({ stateRoot: root, card }, deps), { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now);
      return { recovered: r.acted.filter(a => a.startsWith('recover-stopped-hand:')).sort(), failed: r.failed.map(String), mail: mail.filter(m => m.startsWith('HAND-')), freed: freed.sort() };
    };
    const good = await tick('frees', true); const stuck = await tick('held', false); const HELD = ['recover-stopped-hand:HELD@HAND-34', 'recover-stopped-hand:ON-BOARD@HAND-36'];
    if (JSON.stringify([good.recovered, good.freed, good.mail]) !== JSON.stringify([HELD, ['HELD@HAND-34', 'ON-BOARD@HAND-36'], []])) return simWorldFailure(`only the held cells are recovered ${JSON.stringify(good)}`);
    if (stuck.recovered.length || stuck.mail.length || !stuck.failed.some(f => f.includes('HELD@HAND-34'))) return simWorldFailure(`a cell that stays held is a failed act ${JSON.stringify(stuck)}`);
    return { ok: true };
  },
}];
