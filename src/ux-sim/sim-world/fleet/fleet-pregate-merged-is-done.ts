// FLEET-PREGATE-MERGED-IS-DONE — PREGATE_PR_NOT_OPEN state=MERGED closes as done, never a requeue.
// #42746 landed, then lane3 requeued the same exit-3 line on four gate hosts. The marker lives in
// pregate.not_open / pregate.done_states (graphs/policies/fleet-conductor.yaml) and pregateVerdict.
// This scene drives the real nodes (nodePregate · nodePass) against that shipped policy.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodePass, nodePregate, readLedger,
  type ConductorDeps, type ConductorPorts, type PregateRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-PREGATE-MERGED-IS-DONE';
const WORLD = 'fleet';
const VERSION = '0.4.15';
const NOW = new Date('2026-12-04T13:00:00.000Z');
const MERGED_PR = 42746;
const CLOSED_PR = 42747;
const HEAD = 'a'.repeat(40);

export interface MergedDoneScene {
  readonly core: {
    readonly states: Record<string, string>;
    readonly requeues: Record<string, number>;
    readonly started: string[];
    readonly readied: number[];
    readonly evidence: string | null;
    readonly pass: { readonly outcome: string; readonly merged: number[] | undefined };
  };
  readonly edge: { readonly line: string; readonly changed: boolean };
}

function row(pr: number, cell: string): PregateRow {
  return {
    pr, cell, world: WORLD, version: VERSION, state: 'running', tried: ['gate-a'], host: 'gate-a',
    head: HEAD, startedAt: new Date(NOW.getTime() - 5 * 60_000).toISOString(), requeues: 0, at: NOW.toISOString(),
  };
}

/** One tick of the real pregate + pass nodes. `poll` is what the gate host's log last line said. */
export async function runMergedDone(root: string): Promise<MergedDoneScene> {
  const policy = loadFleetConductorPolicy();
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const started: string[] = [];
  const readied: number[] = [];
  const sets: Array<[string, string]> = [];
  const lineOf = (pr: number, state: string): string => {
    const marker = policy.pregate.notOpen.source.replace('\\d+', String(pr)).replace('([A-Z]+)', state);
    return marker;
  };
  const ports: ConductorPorts = {
    boards: () => [VERSION],
    throughput: () => ({ lands: 0, target: 0 }),
    boardList: () => [{ id: CELL, title: CELL, status: 'yellow', priority: 'P1', doneCriterion: `${CELL} works`, owner: 'TC', dispatchKind: 'code', contract: simCellContract(CELL) }],
    boardSet: (cell, _version, done) => { sets.push([cell, done]); return true; },
    brain: async () => null,
    hosts: (purpose) => (purpose === policy.pregate.purpose ? ['gate-b', 'gate-c'] : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'unused' }),
    readBatch: () => null,
    pregateStart: (pr) => { started.push(String(pr)); return { ok: true, detail: 'started' }; },
    pregatePoll: (pr) => {
      if (pr === MERGED_PR) return { rc: policy.pregate.requeueExits[policy.pregate.requeueExits.length - 1] ?? 3, lastLine: lineOf(pr, policy.pregate.doneStates[0] ?? 'MERGED') };
      if (pr === CLOSED_PR) return { rc: policy.pregate.requeueExits[policy.pregate.requeueExits.length - 1] ?? 3, lastLine: lineOf(pr, 'CLOSED') };
      return null;
    },
    prView: () => ({ state: 'OPEN', isDraft: true, head: HEAD }),
    prReady: (pr) => { readied.push(pr); return true; },
    mail: () => false,
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: {}, batches: {},
    pregates: { [MERGED_PR]: row(MERGED_PR, CELL), [CLOSED_PR]: row(CLOSED_PR, 'OTHER-CELL') },
  }));
  const d: ConductorDeps = { now: NOW, dir, runId: 'merged-done', policy, ports };
  nodePregate(d);
  const pass = await nodePass(d);
  const ledger = readLedger(d);
  const states: Record<string, string> = {};
  const requeues: Record<string, number> = {};
  for (const r of Object.values(ledger.pregates)) { states[String(r.pr)] = r.state; requeues[String(r.pr)] = r.requeues; }
  const evidence = sets.find(([cell]) => cell === CELL)?.[1] ?? null;

  // E1: an empty ledger (no pregate row for the id) is refused in one line and changes nothing.
  const edgeDir = join(root, 'edge-empty');
  mkdirSync(edgeDir, { recursive: true });
  const before = JSON.stringify({ goals: {}, batches: {}, pregates: {} });
  writeFileSync(join(edgeDir, 'ledger.json'), before);
  const edge: ConductorDeps = { ...d, dir: edgeDir, runId: 'edge-empty', ports: { ...ports, pregatePoll: () => null, hosts: () => [], pregateStart: () => { started.push('edge'); return { ok: false, detail: 'refused' }; } } };
  const edgeOut = nodePregate(edge);
  const after = readLedger(edge);
  const changed = JSON.stringify({ goals: after.goals, batches: after.batches, pregates: after.pregates }) !== before;
  const line = edgeOut.outcome === 'ok' && Object.keys(edgeOut.finished as object).length === 0 && (edgeOut.started as object) && Object.keys(edgeOut.started as object).length === 0 && started.filter(s => s === 'edge').length === 0
    ? 'refused: empty ledger · no pregate row'
    : 'edge moved';
  return {
    core: { states, requeues, started, readied, evidence, pass: { outcome: pass.outcome, merged: pass.merged as number[] | undefined } },
    edge: { line, changed },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A pregate that finds the PR already merged closes as done — evidence written, never requeued',
  async run(ctx) {
    ctx.recorder.step('merged-is-done');
    const r = await runMergedDone(ctx.universeRoot);
    const evidenceOk = r.core.evidence !== null && r.core.evidence.includes(`eln sim run ${WORLD}/${CELL} --cell ${CELL}`) && r.core.evidence.includes(`#${MERGED_PR}`);
    const checks = [
      { ok: r.core.states[String(MERGED_PR)] === 'handled' && r.core.requeues[String(MERGED_PR)] === 0, reason: 'MERGED was not closed as done' },
      { ok: r.core.states[String(CLOSED_PR)] === 'closed' && r.core.requeues[String(CLOSED_PR)] === 0, reason: 'a non-done closed state was not closed' },
      { ok: r.core.started.length === 0 && r.core.readied.length === 0, reason: 'a merged PR was requeued or marked ready' },
      { ok: evidenceOk, reason: 'the merged PR did not write the cell evidence line' },
      { ok: r.core.pass.outcome === 'none' && JSON.stringify(r.core.pass.merged) === JSON.stringify([MERGED_PR]), reason: 'the pass node did not report the merged PR' },
      { ok: r.edge.line === 'refused: empty ledger · no pregate row' && r.edge.changed === false, reason: 'an empty ledger was not refused with zero state change' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 1200)}`, reason: failed.reason } : { ok: true };
  },
}];
