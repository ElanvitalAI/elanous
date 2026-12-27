// PROMISE-KEPT-QUESTION-PER-LAND-METRIC — same question pattern 3 times auto-creates 1 upstream cell owned by its R&R A regardless of answer count
// Drives the shipped qa-retro graph body (readGraphBody('qa-retro') + createQaRetroBody + tickAgent) against fake devices in ctx.universeRoot.
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createQaRetroBody, type QaRetroDeps } from '../../../loop-agent/v3/qa-retro-kind.js';
import { buildLedger, handRows, judgeRows, type QaLedger, type SubjectRules } from '../../../kit/qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveLedger } from '../../../kit/qa-ledger/ledger-live.js';
import { parseLiaisonMap } from '../../../kit/liaison/index.js';
import { accountableOf } from '../../../kit/liaison/rnr.js';

// Questions about the judgment stage travel as ordinary question mail, not judge events.
async function questionMailCheck(ctx: SimWorldScenarioContext) {
  const state = join(ctx.universeRoot, `question-mail-${ctx.seed}`);
  const seat = join(state, 'seat');
  mkdirSync(seat, { recursive: true });
  const parsed = parseLiaisonMap(ctx.readProduct('graphs/policies/liaison-map.yaml'));
  const owner = parsed.map && accountableOf(parsed.map.rnr, '판정');
  if (!owner) return simWorldFailure(`expected one R&R A for 판정, observed ${JSON.stringify(parsed.errors)}`, 'liaison owner');
  const t0 = new Date(2026, 10, 30, 6).getTime();
  let now = t0;
  const store = new MsgStore(':memory:', { now: () => new Date(now), addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, readers: null });
  try {
    const ask = (n: number, to: string) => {
      now = t0 + n * 60_000;
      store.post({ from: 'HAND-1', to, kind: 'question', body: `How should the judgment stage handle case ${n}?` }, { dedupe: false });
    };
    for (let i = 1; i <= 3; i++) ask(i, owner);
    ask(4, 'COS');
    const policy = readQaRetroPolicy();
    const ledger = (s: number, u: number) => liveLedger(policy, s, u, { stateRoot: state, store, machines: RULES.machines, keepsWaiting: () => false });
    const observed = ledger(t0 - 1, t0 + 10 * 60_000);
    const causes = observed.rows.filter(r => r.source === 'mail').map(r => r.cause);
    if (causes.length !== 4 || causes.filter(c => c === causes[0]).length !== 3 || causes[3] === causes[0]) {
      return simWorldFailure(`expected three same-shape question mails and one different shape, observed ${JSON.stringify(causes)}`, 'question shapes');
    }
    const added: Array<{ id: string; cause: string; owner: string }> = [];
    const graph = readGraphBody('qa-retro');
    const deps: QaRetroDeps = {
      policy: () => policy, seatState: () => seat, ledger, lands: () => 2,
      post: () => 1, lintCell: () => [], prose: async () => null,
      blockTable: () => ({ rules: [], answers: [] }), writePromoted: () => null,
      cellExists: id => added.some(c => c.id === id),
      addCell: cell => { added.push(cell); return '0.4.28'; }, opDecided: () => new Set(),
    };
    const body = createQaRetroBody({ stateRoot: state, card: graph.card }, deps);
    const ports = { memory: fileAgentMemory(state, graph.card.id, graph.card.supervisor), post: () => null, beat: () => {} };
    const opts = { graph: GRAPH_BODY_TICK, ...(graph.card.policies ? { policies: graph.card.policies } : {}) };
    await tickAgent(graph.card, body, ports, new Date(2026, 10, 30, 9, 7), opts);
    if (added.length !== 1 || added[0]?.cause !== causes[0] || added[0]?.owner !== owner) {
      return simWorldFailure(`expected one cell for ${causes[0]} owned by liaison 판정 A ${owner}, observed ${JSON.stringify(added)}`, 'question cell');
    }
    ask(5, owner);
    // Re-run the slot with a new event and the same external board; do not erase the apply ledger.
    unlinkSync(join(seat, 'OPS/qa-retro/20261130-09.md'));
    const four = ledger(t0 - 1, t0 + 10 * 60_000).rows.filter(r => r.cause === causes[0]).length;
    if (four !== 4) return simWorldFailure(`expected four same-shape questions in ledger, observed ${four}`, 'fourth question input');
    const retryPorts = { ...ports, memory: fileAgentMemory(join(state, 'restart'), graph.card.id, graph.card.supervisor) };
    const retryBody = createQaRetroBody({ stateRoot: state, card: graph.card }, deps);
    const retry = await tickAgent(graph.card, retryBody, retryPorts, new Date(2026, 10, 30, 9, 37), opts);
    if (retry.acted.length !== 1) return simWorldFailure(`expected one retro action after fourth question, observed ${JSON.stringify(retry.acted)}`, 'fourth question retry');
    if (added.length !== 1) return simWorldFailure(`expected one cell after fourth same-shape question, observed ${JSON.stringify(added)}`, 'fourth question');
    return { ok: true } as const;
  } finally { store.close(); }
}


const RULES: SubjectRules = { cos: ['COS', 'STEWARD-MAIL'], docPrefixes: ['DOC'], machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']) };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-QUESTION-PER-LAND-METRIC',
    title: 'same question pattern 3 times auto-creates 1 upstream cell owned by its R&R A regardless of answer count',
    async run(ctx) {
      const state = join(ctx.universeRoot, `promise-${ctx.seed}`);
      const seat = join(state, 'seat');
      mkdirSync(seat, { recursive: true });

      const t0 = new Date(2026, 10, 30, 6, 0).getTime();
      const iso = (ms: number) => new Date(ms).toISOString();
      const variant = ((ctx.seed - 1) % 3) + 1;

      let ledgerForWindow: (s: number, u: number) => QaLedger;
      let expectedCause: string;
      let expectedOwner: string;

      if (variant === 1) {
        // 3 occurrences of hand:WAIT where 2 of 3 received answers (1/3 unanswered < 0.5) + 2 of hand:MINOR (below 3)
        expectedCause = 'hand:WAIT';
        expectedOwner = readQaRetroPolicy().retro.upstreamOwner.default!;
        const hands = handRows([
          ...[1, 2, 3].map(id => ({
            id, at: iso(t0 + id * 60_000), from: 'HAND-1', to: 'TC', reason: 'WAIT', body: '',
            ...(id <= 2 ? { outcome: { at: iso(t0 + id * 60_000 + 30_000), by: 'TC', how: 'resolve' as const } } : {}),
          })),
          ...[4, 5].map(id => ({ id, at: iso(t0 + id * 60_000), from: 'HAND-2', to: 'TC', reason: 'MINOR', body: '' })),
        ], RULES);
        ledgerForWindow = (s, u) => buildLedger(iso(s), iso(u), [{ source: 'hand', rows: hands }]);
      } else if (variant === 2) {
        // 3 occurrences of hand:DEPENDENCY_WAIT where all 3 received answers (0/3 unanswered) + 2 of hand:MINOR
        expectedCause = 'hand:DEPENDENCY_WAIT';
        expectedOwner = readQaRetroPolicy().retro.upstreamOwner.default!;
        const hands = handRows([
          ...[1, 2, 3].map(id => ({
            id, at: iso(t0 + id * 60_000), from: 'HAND-1', to: 'OP', reason: 'DEPENDENCY_WAIT', body: '',
            outcome: { at: iso(t0 + id * 60_000 + 30_000), by: 'OP', how: 'resolve' as const },
          })),
          ...[4, 5].map(id => ({ id, at: iso(t0 + id * 60_000), from: 'HAND-2', to: 'TC', reason: 'MINOR', body: '' })),
        ], RULES);
        ledgerForWindow = (s, u) => buildLedger(iso(s), iso(u), [{ source: 'hand', rows: hands }]);
      } else {
        // 3 occurrences of judge:not-signed where all 3 received sign answers (0/3 unanswered) + 2 of judge:door-block
        expectedCause = 'judge:not-signed';
        expectedOwner = readQaRetroPolicy().retro.upstreamOwner.judge!;
        const judge = judgeRows([
          ...[1, 2, 3].flatMap(i => [
            { at: iso(t0 + i * 60_000), kind: 'not-signed', subject: `CELL-${i}`, why: 'no E4', decidedBy: 'JUDGE-BUTLER' },
            { at: iso(t0 + i * 60_000 + 30_000), kind: 'sign', subject: `CELL-${i}`, why: 'signed', decidedBy: 'JUDGE-BUTLER' },
          ]),
          ...[4, 5].map(i => ({ at: iso(t0 + i * 60_000), kind: 'door-block', subject: `CELL-${i}`, why: 'door', decidedBy: 'JUDGE-BUTLER' })),
        ], { sinceMs: t0 - 60_000, untilMs: t0 + 3 * 3_600_000, refusedKinds: ['sign-refused', 'not-signed', 'door-block'], signKinds: ['sign'] }, RULES);
        ledgerForWindow = (s, u) => buildLedger(iso(s), iso(u), [{ source: 'judge', rows: judge }]);
      }

      const added: Array<{ id: string; cause: string; owner: string; priority: string }> = [];
      const posts: Array<{ key: string; to: string; body: string; kind: string }> = [];
      const graph = readGraphBody('qa-retro');
      const deps: QaRetroDeps = {
        policy: () => readQaRetroPolicy(),
        seatState: () => seat,
        ledger: ledgerForWindow,
        lands: () => 2,
        post: (key, to, body, kind) => { posts.push({ key, to, body, kind }); return posts.length; },
        lintCell: () => [],
        prose: async () => null,
        blockTable: () => ({ rules: [], answers: [] }),
        writePromoted: () => null,
        cellExists: (id) => added.some(c => c.id === id),
        addCell: (cell, priority) => { added.push({ id: cell.id, cause: cell.cause, owner: cell.owner, priority }); return '0.4.28'; },
        opDecided: () => new Set(),
      };

      const body = createQaRetroBody({ stateRoot: state, card: graph.card }, deps);
      const ports = { memory: fileAgentMemory(state, graph.card.id, graph.card.supervisor), post: () => null, beat: () => {} };
      const tickOpts = { graph: GRAPH_BODY_TICK, ...(graph.card.policies ? { policies: graph.card.policies } : {}) };
      const r1 = await tickAgent(graph.card, body, ports, new Date(2026, 10, 30, 9, 7), tickOpts);
      const r2 = await tickAgent(graph.card, body, ports, new Date(2026, 10, 30, 9, 37), tickOpts);

      const pagePath = join(seat, 'OPS/qa-retro/20261130-09.md');
      const page = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
      const appliedPath = join(seat, 'OPS/qa-retro/applied.jsonl');
      const applied = existsSync(appliedPath)
        ? readFileSync(appliedPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { op: string; cause: string; owner: string; result: string })
        : [];

      ctx.recorder.event('promise-kept-question-per-land-metric', { seed: ctx.seed, variant, added, appliedCount: applied.length });

      if (added.length !== 1) return simWorldFailure(`expected 1 upstream cell, got ${added.length}: ${JSON.stringify(added)}`, 'upstream cell count');
      if (added[0]!.cause !== expectedCause) return simWorldFailure(`expected cause ${expectedCause}, got ${added[0]!.cause}`, 'upstream cell cause');
      if (added[0]!.owner !== expectedOwner) return simWorldFailure(`expected owner ${expectedOwner}, got ${added[0]!.owner}`, 'upstream cell owner');
      if (!page.includes('**상류 칸 제안 1 → BRD**') || !page.includes(`(주인 ${expectedOwner})`)) {
        return simWorldFailure(`expected retro page with one upstream proposal for owner ${expectedOwner}, observed ${JSON.stringify(page)}`, 'retro page');
      }
      if (!applied.some(a => a.op === 'cell' && a.cause === expectedCause && a.owner === expectedOwner && a.result === 'added')) {
        return simWorldFailure(`expected added cell row for ${expectedCause} owner ${expectedOwner}, observed ${JSON.stringify(applied)}`, 'applied ledger');
      }
      if (r1.acted.length !== 1 || r2.acted.length !== 0) {
        return simWorldFailure(`expected idempotent second tick in same slot, got acted1=${JSON.stringify(r1.acted)} acted2=${JSON.stringify(r2.acted)}`, 'idempotency');
      }

      return questionMailCheck(ctx);
    },
  },
];
