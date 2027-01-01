// Done-when: Small board cells become capsule goals; an organ/live cell is routed to a decompose card and a design cell to a human card — never launched.
// Done-when: A batch refused for lack of slots is placed again on the next hand host; a held conductor lock makes a second run busy.
// Done-when: A failed envelope is classified (tool budget → retry ⊕ organ evidence row) instead of dropped.
// Done-when: LIGHT_PASS at an unchanged head → ready (only if draft) ⊕ board evidence command ⊕ one landing mail; a moved head is pregated again, never readied; a timed-out pregate moves to another gate host.
//
// The scene walks the REAL graph file (graphs/triggers/fleet-conductor.yaml) over the REAL node bodies
// (src/kit/fleet-conductor/graph-nodes.ts) and policy, with fake ports: a fake board, fake fleet batch outputs (refused · done
// with CHILD_RESULT · failed «tool budget»), fake light pregates (PASS · RED · exit 124) and fake gh / mail doors. Every
// expectation below is a literal.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const A = 'GRAPH-KIND-USAGE-KPI';
const B = 'HAND-LOOP-DETECT';
const C = 'JUDGE-BUTLER-STALL';
const D = 'ELAN-ORGAN-LIVE-STARTELAN';
const E = 'OP-RFC-ONE';
const HEAD_A = 'a'.repeat(40);
const HEAD_C1 = '1'.repeat(40);
const HEAD_C2 = '2'.repeat(40);
const HEAD_B = '3'.repeat(40);
const pass = (head: string) => `{"status":"LIGHT_PASS_NOT_FULL_GATE","mode":"light","head":"${head}"}`;
// PREGATE-INFRA-RED-NOT-REUSED: a real focused RED always carries the worker's receipt pointer (pregate.py L1954) —
// the fixture keeps that real shape so the scene's 50003 stays a sealed code red (PREGATE-SAME-HEAD-REUSE's refused),
// while a receipt-less RED is the infra-red shape covered by the pregate-room tests.
const red = (head: string) => `{"status":"RED","mode":"light","head":"${head}","receipt":"/worker/receipt.json","receiptSha256":"deadbeef"}`;
const batchOut = (slots: number, envelopes: Array<{ id: string; state: string; summary: string }>) =>
  `batch summary line\n${JSON.stringify({ plan: { slots: { slots } }, envelopes })}`;

export interface ConductorSceneResult {
  readonly paths: string[][];
  readonly launches: Array<{ host: string; ids: string[]; env: Record<string, string> }>;
  readonly mails: Array<{ key: string; from: string; to: string }>;
  readonly pregateStarts: Array<[number, string]>;
  readonly readied: number[];
  readonly boardSets: Array<[string, string, string]>;
  readonly brains: Record<string, string>;
  readonly goalStatus: Record<string, string>;
  readonly pregateState: Record<string, string>;
  readonly events: string[];
}

/** Runs ticks 0–7 of the conductor against the fake world and returns what it did. */
export async function runConductorScene(root: string): Promise<ConductorSceneResult> {
  const dir = join(root, 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const t0 = Date.parse('2026-12-04T00:00:00.000Z');
  // another conductor run holds the lock (5 min old)
  writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'other', at: new Date(t0 - 5 * 60_000).toISOString() }));
  const board: BoardItem[] = [
    { id: A, title: 'Graph kind usage KPI', status: 'yellow', priority: 'P0', doneCriterion: '', contract: simCellContract(A) },
    { id: B, title: 'Hand loop detect', status: 'yellow', priority: 'P0', doneCriterion: 'A looping hand is stopped', contract: simCellContract(B) },
    { id: C, title: 'Judge butler stall', status: 'yellow', priority: 'P0', doneCriterion: 'Stall is noticed within ten minutes', contract: simCellContract(C) },
    { id: D, title: 'Organ live start', status: 'yellow', priority: 'P0', doneCriterion: '', contract: simCellContract(D) },
    { id: E, title: 'Pick the RFC for the inbox', status: 'yellow', priority: 'P1', doneCriterion: '', contract: simCellContract(E) },
    { id: 'BACKLOG-REFRESH', title: 'Docs', status: 'yellow', priority: 'P0', doneCriterion: '', contract: simCellContract('BACKLOG-REFRESH') },
    // 0387b651c0: a command alone is only a plan; this fixture represents a completed proof.
    { id: 'MEMORY-COHERENCE-DIRECTORY', title: 'Memory', status: 'yellow', priority: 'P0', doneCriterion: '완료 증거 명령: eln sim run memory/MEMORY-COHERENCE-DIRECTORY --cell MEMORY-COHERENCE-DIRECTORY (sim 장면 PR #123 · 착지 뒤 유효)', contract: simCellContract('MEMORY-COHERENCE-DIRECTORY') },
    { id: 'GREEN-ONE', title: 'Already green', status: 'green', priority: 'P0', doneCriterion: '' },
  ];
  // harvest runs before place (CONDUCTOR-HARVEST-BEFORE-PLACE): a batch is first read on the tick after it was placed
  const batchReplies: Array<Array<string | null>> = [
    [batchOut(0, [A, B, C].map(id => ({ id, state: 'refused', summary: 'no slots on this host' })))],
    [batchOut(3, [
      { id: A, state: 'done', summary: `scene green\nCHILD_RESULT ${A} pr=50001 head=aaaaaaaaaaaa expect=green evidence=eln sim run graph/${A} --cell ${A} ok` },
      { id: B, state: 'failed', summary: 'CHILD_HARNESS_END blocked · tool budget exhausted at turn 1' },
      { id: C, state: 'done', summary: `CHILD_RESULT ${C} pr=50002 head=111111111111 expect=green evidence=eln sim run judge/${C} --cell ${C} ok` },
    ])],
    [batchOut(2, [{ id: B, state: 'done', summary: `CHILD_RESULT ${B} pr=50003 head=333333333333 expect=red evidence=eln sim run hands/${B} --cell ${B} red` }])],
  ];
  const pollReplies: Record<number, Array<{ rc: number; lastLine: string }>> = {
    50001: [{ rc: 0, lastLine: pass(HEAD_A) }],
    50002: [{ rc: 124, lastLine: 'changed-tsc timed out' }, { rc: 0, lastLine: pass(HEAD_C1) }, { rc: 0, lastLine: pass(HEAD_C2) }],
    50003: [{ rc: 1, lastLine: red(HEAD_B) }],
  };
  const views: Record<number, { state: string; isDraft: boolean; head: string }> = {
    50001: { state: 'OPEN', isDraft: true, head: HEAD_A },
    50002: { state: 'OPEN', isDraft: false, head: HEAD_C2 },
    50003: { state: 'OPEN', isDraft: true, head: HEAD_B },
  };
  const launches: ConductorSceneResult['launches'] = [];
  const batchIds: string[] = [];
  const mails: ConductorSceneResult['mails'] = [];
  const mailKeys = new Set<string>();
  const pregateStarts: Array<[number, string]> = [];
  const readied: number[] = [];
  const boardSets: Array<[string, string, string]> = [];
  const ports: ConductorPorts = {
    boards: () => ['0.4.5'],
    throughput: () => ({ lands: null, target: null }),
    boardList: () => board.map(x => ({ ...x })),
    boardSet: (cell, version, done) => { boardSets.push([cell, version, done]); const it = board.find(x => x.id === cell); if (it) (it as { doneCriterion?: string }).doneCriterion = done; return true; },
    brain: async (prompt) => (prompt.includes(B) ? null : 'Make the change real and observable.\nIt is done when the scene passes.'),
    hosts: (purpose) => (purpose === 'ta-launch' ? ['hand-a', 'hand-b'] : purpose === 'pregate' ? ['gate-a', 'gate-b'] : []),
    accountPin: () => ({ account: 'acct-b', why: 'sim pick' }),
    launch: (host: string, batchId: string, goals: readonly BatchGoalRow[], env) => { launches.push({ host, ids: goals.map(g => g.id), env: { ...env } }); batchIds.push(batchId); return { ok: true, detail: 'launched' }; },
    // A batch output is a file: repeated reads during the same tick do not consume it.
    readBatch: (_host, batchId) => batchReplies[batchIds.indexOf(batchId)]?.[0] ?? null,
    pregateStart: (pr, host) => { pregateStarts.push([pr, host]); return { ok: true, detail: 'started' }; },
    pregatePoll: (pr) => { const q = pollReplies[pr]; return q && q.length ? q.shift()! : null; },
    prView: (pr) => views[pr] ?? null,
    prReady: (pr) => { readied.push(pr); return true; },
    mail: (key, from, to) => { if (mailKeys.has(key)) return false; mailKeys.add(key); mails.push({ key, from, to }); return true; },
  };
  const policy = loadFleetConductorPolicy();
  const paths: string[][] = [];
  for (let tick = 0; tick <= 7; tick++) {
    const now = new Date(t0 + (tick === 0 ? 0 : 20 + tick * 10) * 60_000);
    const d: ConductorDeps = { now, dir, runId: `run-${tick}`, policy, ports };
    const w = await walkConductorGraph(d);
    paths.push([...w.path, w.terminal]);
  }
  const l = readLedger({ dir });
  const brains: Record<string, string> = {};
  const goalStatus: Record<string, string> = {};
  for (const g of Object.values(l.goals)) { goalStatus[g.id] = g.status; if (g.brain) brains[g.id] = g.brain; }
  const pregateState: Record<string, string> = {};
  for (const r of Object.values(l.pregates)) pregateState[String(r.pr)] = r.state;
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => {
    const e = JSON.parse(x) as { kind: string; organ?: string; cell?: string; from?: string; pr?: number };
    return [e.kind, e.organ ?? e.from ?? e.pr ?? '', e.cell ?? ''].filter(v => v !== '').join(':');
  });
  return { paths, launches, mails, pregateStarts, readied, boardSets, brains, goalStatus, pregateState, events };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CONDUCTOR-AS-ELAN',
  title: 'The fleet conductor graph routes, places, retries, pregates and readies PRs from the board without a human conductor',
  async run(ctx) {
    ctx.recorder.step('conductor-ticks');
    const r = await runConductorScene(ctx.universeRoot);
    const tail = ['cards', 'pregate', 'pass'];
    const checks = [
      { ok: eq(r.paths[0], ['read', 'done']) && r.events.includes('lock-takeover:other'), reason: 'a held conductor lock did not make the second run busy' },
      { ok: eq(r.paths[1], ['read', 'route', 'write', 'verify', 'harvest', 'pr-book', 'execution', 'place', ...tail, 'report', 'done']), reason: 'tick 1 did not walk read → route → write → verify → harvest → pr-book → execution → place' },
      { ok: eq(r.launches.map(x => x.ids), [[A, B, C], [A, B, C], [B]]), reason: 'goals were launched for cells other than the small ones' },
      { ok: eq(r.launches.map(x => x.host), ['hand-a', 'hand-b', 'hand-b']), reason: 'the refused batch was not placed again on the next host' },
      { ok: eq(r.launches[0]?.env, { ELANOUS_CODEX_ACCOUNT: 'acct-b', ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1' }), reason: 'the account pin from the llm-accounts route was not put on the placement' },
      { ok: eq(r.mails.filter(m => m.to === 'OP' && m.key.startsWith('fleet-card:')).map(m => m.key), [`fleet-card:${D}:0`, `fleet-card:${E}:0`]), reason: 'the organ cell or the design cell did not become a card' },
      // FLEET-HOLD-SCOPED-RAIL (#49194): once the board is drained the idle fleet places nothing for longer than idle_min — one WATCH to OP, not one per tick.
      { ok: r.mails.filter(m => m.to === 'OP' && m.key.startsWith('fleet-place-stall:')).length === 1, reason: 'an idle fleet with nothing to place did not raise exactly one stall watch' },
      { ok: r.events.includes(`organ-evidence:CHILD-HARNESS-TOOLCAP-AS-INTERIM:${B}`) && r.goalStatus[B] === 'done', reason: 'the tool-budget envelope was not classified and retried' },
      { ok: eq(r.pregateStarts.filter(([pr]) => pr === 50002).map(([, h]) => h), ['gate-b', 'gate-a', 'gate-a']), reason: 'the timed-out pregate did not move to another gate host' },
      { ok: eq(r.readied, [50001]), reason: 'ready was not limited to a draft PR at the passing head' },
      { ok: eq(r.boardSets, [
        [A, '0.4.5', `완료 증거 명령: eln sim run fleet/${A} --cell ${A} (sim 장면 PR #50001 · 착지 뒤 유효)`],
        [C, '0.4.5', `Stall is noticed within ten minutes · 완료 증거 명령: eln sim run fleet/${C} --cell ${C} (sim 장면 PR #50002 · 착지 뒤 유효)`],
      ]), reason: 'the evidence command was not written onto the board after PASS' },
      { ok: r.events.includes('head-moved:50002') && eq(r.pregateState, { 50001: 'handled', 50002: 'handled', 50003: 'red' }), reason: 'a PASS at a moved head was not pregated again' },
      { ok: eq(r.mails.filter(m => m.to === 'TRAIN-MANAGER').map(m => m.key), ['fleet-ready:50001:aaaaaaaaaaaa', 'fleet-ready:50002:222222222222']), reason: 'the landing lane was not told once per readied PR' },
      { ok: eq(r.brains, { [A]: 'llm', [B]: 'template', [C]: 'llm' }), reason: 'the goal writer did not fall back to the template when the brain was away' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 600)}`, reason: failed.reason } : { ok: true };
  },
}];
