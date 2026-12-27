// WORK-NEXT-EMPTY-WITH-READY-CELLS (0.4.22 P0). An empty `eln work next` names, per nearest unclaimed yellow cell,
// the filter that excluded it. BRD's supply tick turns excluded-but-fixable contractless cells into needs-contract
// candidates. A safety hold or a decision/umbrella cell is named and never auto-released. A board with no unclaimed
// yellow cells still answers empty plainly. Synthetic boards only — no live ledger, mail or hand is touched.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { FleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-16T03:50:00.000Z');

const cell = (id: string, extra: Partial<BoardCell> = {}): BoardCell => ({
  id, title: id, status: 'yellow', priority: 'P1', updatedAt: '2026-12-16T03:00:00.000Z', ...extra,
});

export interface EmptyReadyRun {
  readonly fails: string[];
  readonly dir: string;
  readonly policy: FleetConductorPolicy;
  readonly ports: ConductorPorts;
}

export function runEmptyReadyScene(root: string): EmptyReadyRun {
  const fails: string[] = [];
  const reserved = Array.from({ length: 20 }, (_, i) => cell(`TC-RESERVED-${i}`, {
    owner: 'TC', writer: { seat: 'TC', at: '2026-12-16T02:00:00.000Z' }, doneCriterion: undefined,
  }));
  const waiting = cell('WAITING-PRED', { predecessors: ['EXTERNAL-OPEN'] });
  const held = cell('SAFETY-HOLD', { disposition: 'block', doneCriterion: 'stays held' });
  const decide = cell('DECIDE-CELL', { dispatchKind: 'decision', doneCriterion: 'a person decides' });
  const nextBoard = [...reserved, waiting, held, decide];

  const deps: WorkNextDeps = {
    now: () => NOW, version: '0.4.22', cells: () => nextBoard,
    scopeOf: (s) => (s.startsWith('TC') ? 'TC' : 'OP'),
    isCoordinator: (s) => s === 'TC' || s === 'OP',
    isJudge: () => false, lastActiveMs: () => undefined,
    crossVersionStatus: () => new Map([['EXTERNAL-OPEN', 'yellow']]),
    record: () => undefined,
    swap: () => ({ ok: false as const, outcome: 'lost' as const }),
    setWriter: () => ({ ok: false as const, outcome: 'lost' as const }),
  };
  const empty = workNext('HAND-1', deps, { handPull: true });
  if (empty.code !== 3) fails.push(`C1 · expected an empty answer, got code ${empty.code}`);
  else {
    const line = empty.breakdown ?? '';
    if (!line.includes('TC-RESERVED-0: coordinator-owned, needs-spec (if released)')) fails.push('C1 · nearest reserved cell is not named with both filters');
    if (!line.includes('WAITING-PRED: unmet-predecessors')) fails.push('C1 · predecessor exclusion is not named on its own cell');
    if (!line.includes('SAFETY-HOLD: blocked')) fails.push('E1 · the safety hold is not named');
    if (!line.includes('DECIDE-CELL: decision')) fails.push('E1 · the decision cell is not named');
  }

  // Exact IDs must survive each actual filter, not be parsed back from the formatted log.
  const pullPolicy = loadPullPolicy();
  if (!pullPolicy.stimulus) throw Error('stimulus policy missing');
  const stimulus = pullPolicy.stimulus;
  const exact = workNext('HAND-1', {
    ...deps,
    cells: () => [cell('A', { doneCriterion: 'ready' }), cell('A-1', { doneCriterion: 'ready' })],
    blockOf: c => c.id === 'A-1' ? 'blocked' : undefined,
    policy: () => ({ ...pullPolicy, stimulus: { ...stimulus, enabled: true, threshold: { ...stimulus.threshold, base: 1000, homeArea: 1000, generalArea: 1000 } } }),
  }, { handPull: true });
  if (exact.code !== 3) fails.push(`exact-id · expected empty, got ${exact.code}`);
  else {
    const line = exact.breakdown ?? '';
    if (!line.includes('A: below-threshold')) fails.push(`exact-id · A must be below threshold: ${line}`);
    if (!line.includes('A-1: blocked')) fails.push(`exact-id · A-1 must be blocked: ${line}`);
    if (line.includes('A: blocked') || line.includes('A-1: below-threshold')) fails.push(`exact-id · exclusions crossed IDs: ${line}`);
  }

  const plain = workNext('HAND-1', { ...deps, cells: () => [cell('DONE-ONLY', { status: 'green', doneCriterion: 'done' })] }, { handPull: true });
  if (plain.code !== 3) fails.push(`E1 · a board with no unclaimed yellow cells must still answer empty (code ${plain.code})`);
  else if ((plain.breakdown ?? '').includes('excluded ')) fails.push('E1 · a board with no unclaimed yellow cells named an exclusion');
  if (fails.length && empty.code !== 3) {
    return { fails, dir: '', policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts };
  }

  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: { 'WAITING-GOAL': { id: 'WAITING-GOAL', version: '0.4.22', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'routed', at: '2026-12-16T03:00:00.000Z', triedHosts: [] } },
    batches: {}, pregates: {},
  }));
  const boards = { '0.4.22': nextBoard.map(x => ({ ...x })) };
  const ports = {
    boards: () => ['0.4.22'], throughput: () => ({ lands: 9, target: 30 }),
    boardList: (v: string) => (boards[v as '0.4.22'] ?? []).map(x => ({ ...x })), boardSet: () => true,
    brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }),
    launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }),
    pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  } as unknown as ConductorPorts;
  return { fails, dir, policy, ports };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF',
  title: 'WORK-NEXT-EMPTY-WITH-READY-CELLS — empty work next names each exclusion; BRD candidates the fixable ones; holds stay held',
  async run(ctx) {
    const { fails, dir, policy, ports } = runEmptyReadyScene(ctx.universeRoot);
    if (!dir) return { ok: false, diff: fails.join('\n') };
    await nodeRead({ dir, now: new Date(NOW), policy, ports, runId: 'empty-ready' });
    const candidates = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { 'needs-contract'?: string[] };
    const named = candidates['needs-contract'] ?? [];
    if (!named.includes('TC-RESERVED-0@0.4.22')) fails.push('C2 · a fixable contractless reservation did not become a BRD candidate');
    if (named.some(id => id.startsWith('SAFETY-HOLD@') || id.startsWith('DECIDE-CELL@'))) fails.push(`E1 · a safety hold or decision cell was auto-released: ${named.join(',')}`);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind?: string; cells?: { id: string }[] });
    const excluded = events.filter(r => r.kind === 'excluded-contract-candidates').flatMap(r => r.cells ?? []).map(c => c.id);
    for (const id of ['SAFETY-HOLD@0.4.22', 'DECIDE-CELL@0.4.22', 'TC-RESERVED-0@0.4.22']) {
      if (!excluded.includes(id)) fails.push(`C2 · ${id} was not reported among the excluded contract candidates`);
    }
    ctx.recorder.event('work-next.empty-ready', { candidates: named.length, excluded: excluded.length });
    return fails.length ? { ok: false, diff: fails.join('\n') } : { ok: true };
  },
}];
