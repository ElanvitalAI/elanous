import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listedAgents } from '../../../loop-agent/v3/listed.js';
import { tickLand, readLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { loadIncidentPolicy as loadKitPolicy, readIncidents } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B6BAB635E9B1B30EAFBC-PROOF',
  title: 'One refusal notifies its writer or coordinator once across retries',
  async run({ universeRoot, recorder }) {
    const incident = loadIncidentPolicy();
    const kit = loadKitPolicy();
    if (!incident || !kit.policy) return simWorldFailure('incident policy unavailable');
    const policy = loadRepairCellPolicy();
    const rows = [
      { body: '작성: UX', author: 'MK', card: 'UX', recipient: 'UX' },
      { body: '', author: 'MK', card: 'MK', recipient: 'MK' },
      { body: '', author: 'DSP', card: 'OP', recipient: 'TRAIN-MANAGER' },
    ] as const;
    for (const [index, row] of rows.entries()) {
      const stateRoot = join(universeRoot, `case-${index}`);
      const pr = { number: 40001, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const,
        title: 'change', author: row.author, body: row.body, files: ['src/x.ts'] };
      const posts: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-11-25T21:00:00Z'), stateRoot, mode: 'live', slots: 2,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => ({ dir: '/r/40001-aaaaaaaaaaaa-minim5', head: pr.head, host: 'minim5', focused: ['src/x.test.ts'], rawDir: '/raw' }),
        olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
        incident, repairCell: { policy: () => policy, board: () => null, add: () => {} },
        land: async () => ({ rc: 10, text: 'STOP tsc-preflight rc=1' }), post: to => { posts.push(to); }, record: () => {},
      };
      await tickLand(deps);
      await tickLand(deps);
      const cards = readLedger(stateRoot).filter(r => r.event === 'card').map(r => r.to);
      const owners = readIncidents({ stateRoot, policy: kit.policy, domain: 'land-refusal' }).filter(r => r.state !== 'resolved').map(r => r.owner);
      const actual = { cards, posts, owners };
      recorder.event('incident-owner-retries', { input: { body: row.body, author: row.author }, ...actual });
      const expected = { cards: [[row.card]], posts: [row.recipient], owners: [row.card] };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('incident owner or retry mismatch', JSON.stringify({ actual, expected }));
    }
    // Real listing entry, real agent definition, synthetic tick and injected clock.
    const cardsRoot = join(universeRoot, 'clock-cards');
    const stateRoot = join(universeRoot, 'clock-state');
    cpSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/judge-butler'), join(cardsRoot, 'judge-butler'), { recursive: true });
    const home = join(stateRoot, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: '2020-01-01T00:00:00.000Z', kpi: { greensLastHour: 4 } }));
    const read = (nowMs: number) => {
      const result = listedAgents({ cardsRoot, stateRoot, skip: new Set(), nowMs });
      return { errors: result.errors, value: result.agents[0]?.kpis.find(k => k.name === 'greens_per_hour')?.value ?? null };
    };
    const boundary = read(Date.parse('2020-01-01T01:00:00.000Z'));
    const stale = read(Date.parse('2020-01-01T01:00:00.001Z'));
    const freshAgain = read(Date.parse('2020-01-01T00:00:00.000Z'));
    writeFileSync(join(home, 'last-tick.json'), '{broken');
    const broken = read(Date.parse('2020-01-01T00:00:00.000Z'));
    const actual = { boundary, stale, freshAgain, broken };
    const expected = { boundary: { errors: [], value: 4 }, stale: { errors: [], value: null }, freshAgain: { errors: [], value: 4 }, broken: { errors: [], value: null } };
    recorder.event('listed-injected-clock', actual);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('listed injected clock mismatch', JSON.stringify({ actual, expected }));
    return { ok: true };
  },
}];
