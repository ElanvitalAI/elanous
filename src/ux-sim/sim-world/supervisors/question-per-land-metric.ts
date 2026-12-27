// Partial evidence: the real COS retrospective counts hand questions, not other question sources.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createQaRetroBody, type QaRetroDeps } from '../../../loop-agent/v3/qa-retro-kind.js';
import { buildLedger, handRows, mailRows } from '../../../kit/qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUESTION-PER-LAND-METRIC', title: 'COS hand questions per landing',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'question-metric');
    const seat = join(state, 'seat'); mkdirSync(seat, { recursive: true });
    const rules = { cos: ['COS'], docPrefixes: ['DOC'], machines: new Set<string>() };
    const at = new Date(2026, 10, 30, 7, 0).toISOString();
    const answerAt = new Date(2026, 10, 30, 7, 5).toISOString();
    const hands = handRows([1, 2, 3].map(id => ({
      id, at, from: 'HAND-1', to: 'TC', reason: 'WAIT', body: '',
      ...(id <= 2 ? { outcome: { at: answerAt, by: 'TC', how: 'resolve' as const } } : {}),
    })), rules);
    const mails = mailRows([{ id: 4, at, from: 'TC', to: 'OP', kind: 'question', refs: [], body: '' }], rules);
    const graph = readGraphBody('qa-retro');
    const added: Array<{ id: string; cause: string; owner: string }> = [];
    const deps: QaRetroDeps = {
      policy: () => readQaRetroPolicy(), seatState: () => seat,
      ledger: (s, u) => buildLedger(new Date(s).toISOString(), new Date(u).toISOString(), [{ source: 'hand', rows: hands }, { source: 'mail', rows: mails }]),
      lands: () => 2, post: () => null, lintCell: () => [], prose: async () => null,
      blockTable: () => ({ rules: [], answers: [] }), writePromoted: () => null,
      cellExists: () => false, addCell: (cell) => { added.push({ id: cell.id, cause: cell.cause, owner: cell.owner }); return '0.4.2'; }, opDecided: () => new Set(),
    };
    const body = createQaRetroBody({ stateRoot: state, card: graph.card }, deps);
    const ports = { memory: fileAgentMemory(state, graph.card.id, graph.card.supervisor), post: () => null, beat: () => {} };
    const result = await tickAgent(graph.card, body, ports, new Date(2026, 10, 30, 9, 7), { graph: GRAPH_BODY_TICK, ...(graph.card.policies ? { policies: graph.card.policies } : {}) });
    const page = readFileSync(join(seat, 'OPS/qa-retro/20261130-09.md'), 'utf8');
    ctx.recorder.event('question-per-land', { kpi: result.kpi, added });
    if (result.kpi !== 1.5) return simWorldFailure(`COS KPI expected 1.5; got ${result.kpi}`, 'hand KPI');
    if (!page.includes('✋ 질문 3 · 착지 2 · 질문/착지 1.5')) return simWorldFailure('retro did not report the hand ratio', 'retro ratio');
    if (added.length !== 1 || added[0]!.cause !== 'hand:WAIT' || added[0]!.owner !== 'TC') {
      return simWorldFailure(`expected 1 upstream cell for hand:WAIT owned by TC; got ${JSON.stringify(added)}`, 'upstream cell');
    }
    return { ok: true };
  },
}];
