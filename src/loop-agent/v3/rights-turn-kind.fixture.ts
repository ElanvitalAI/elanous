// Synthetic BRD ports shared by the independent suites and the supervisors scene.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import type { AgentPorts, VoiceLlm } from '../runtime.js';
import { loadRights, type RightsPorts } from '../../kit/agent-rights/index.js';
import { createRightsTurnBody, flowPolicyCard, type RightsTurnDeps, type RightsTurnSpec } from './rights-turn-kind.js';

export const fakeLlm = (answers: string[], log: Array<{ system: string; user: string }> = []): VoiceLlm => ({
  async complete(system, user) { log.push({ system, user }); return { text: answers.shift() ?? '{"summary":"없음","commands":[]}', model: 'fake/sim' }; },
});

export type Cell = { id: string; priority: string | null };
export function world(o: { ready: number | null; claims?: number | null; tabLive?: boolean; turn?: string[]; noLlm?: boolean; pull?: boolean; boards?: Record<string, Cell[]>; root?: string; rosterBoards?: ReturnType<NonNullable<RightsTurnDeps['boards']>>; failMoveOnCall?: number; recordThrows?: boolean; spec?: RightsTurnSpec; boardsNull?: boolean; readyOnThrows?: boolean; stockThrows?: boolean }) {
  const root = o.root ?? mkdtempSync(join(tmpdir(), 'brd-loop-'));
  const card = flowPolicyCard(loadCard('brd'));
  const calls: string[] = [];
  const cards: Array<{ key: string; to: string; body: string }> = [];
  const log: Array<{ system: string; user: string }> = [];
  let moveAttempts = 0;
  const ports: RightsPorts = {
    record: (kind, subject, why) => {
      if (o.recordThrows) throw new Error('ledger write failed');
      calls.push(`record ${kind} ${subject} | ${why}`);
      return 'case:rights:sim';
    },
    receipt: (m, s) => { calls.push(`receipt ${m} ${s}`); return true; },
    mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
    eln: argv => {
      // the sim board: a move takes the cell off the source board and onto the target board (and the stock rises)
      if (argv[0] === 'release' && argv[2] === 'move' && o.boards) {
        moveAttempts += 1;
        if (o.failMoveOnCall && moveAttempts >= o.failMoveOnCall) {
          calls.push(`eln-fail ${JSON.stringify(argv)}`);
          return { ok: false, out: 'simulated move write failure' };
        }
        calls.push(`eln ${JSON.stringify(argv)}`);
        const id = argv[3]!; const from = argv[argv.indexOf('--from') + 1]!; const to = argv[argv.indexOf('--to') + 1]!;
        const c = (o.boards[from] ?? []).find(x => x.id === id);
        if (!c) return { ok: false, out: `${id} not on ${from}` };
        o.boards[from] = o.boards[from]!.filter(x => x.id !== id); (o.boards[to] ??= []).push(c); if (o.ready !== null) o.ready += 1;
        return { ok: true, out: '' };
      }
      calls.push(`eln ${JSON.stringify(argv)}`);
      return { ok: true, out: '' };
    },
  };
  const deps: RightsTurnDeps = {
    spec: () => o.spec ?? ({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', context: [['release', 'checklist', 'green-triage', '--json']], tab: 'BRD',
      ...(o.pull ? { pull: { stock: 'readyCells', action: 'cell-move', then: 'ask-dsp', priorities: ['P0', 'P1'], max: 30 } } : {}) }),
    table: ref => loadRights(ref),
    measure: key => {
      if (key === 'readyCells' && o.stockThrows) throw new Error('stock read failed');
      return key === 'readyToClaimPerH' ? (o.claims === undefined ? o.ready : o.claims) : key === 'readyCells' ? o.ready : null;
    },
    ...(o.rosterBoards ? { rosterRoot: root } : {}),
    boards: () => o.rosterBoards ?? (o.boardsNull ? null : { current: '0.4.10', next: '0.4.11' }),
    readyOn: v => {
      if (o.readyOnThrows) throw new Error(`readyOn(${v}) read failed`);
      return [...(o.boards?.[v] ?? [])];
    },
    situation: () => '상황 sim · 준비 칸 3',
    tabLive: seat => seat === 'BRD' && !!o.tabLive,
    context: argv => (argv.join(' ') === 'release checklist green-triage --json' ? '{"supply":["GRAPH-NODE-A","GRAPH-NODE-B"]}' : null),
    llm: () => (o.noLlm ? null : fakeLlm(o.turn ?? [], log)),
    ports,
    post: (key, to, body) => { if (cards.some(c => c.key === key)) return null; cards.push({ key, to, body }); return 700 + cards.length; },
  };
  const body = createRightsTurnBody({ stateRoot: root, card }, deps);
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const agentPorts: AgentPorts = { memory, post(key, to, b) { posts.push({ key, to, body: b }); return 900 + posts.length; }, beat: () => {}, llm: null };
  return { root, card, body, calls, cards, log, memory, posts, agentPorts };
}
