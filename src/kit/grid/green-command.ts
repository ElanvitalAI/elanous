import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { collectChunk, type CollectPorts, type DoorPolicy, type EndedChunk } from './green-collect.js';
import { advanceStep } from './green-step-book.js';
import { mayStart, widthStep, type StartFacts, type StepHistory, type StepPolicy } from './green-steps.js';
import { chunkCells, type ChunkPort, type State } from './green-state.js';
import type { Branch, ChunkOutcome, Step } from './green-command-types.js';

export interface GreenCommandRequest {
  readonly root: string; readonly now: () => number; readonly state: () => State | Promise<State>;
  readonly ended: () => readonly EndedChunk[] | Promise<readonly EndedChunk[]>;
  readonly doors: CollectPorts; readonly doorPolicy: DoorPolicy;
  readonly history: StepHistory; readonly policy: StepPolicy; readonly steps: readonly Step[]; readonly width: number;
  readonly taken?: ChunkPort; readonly startFacts?: (branch: Branch) => StartFacts;
}
export interface GreenPlan { readonly at: number; readonly main: string; readonly step: number; readonly job?: string; readonly chunks: readonly { readonly organ: string; readonly branch: Branch; readonly cells: readonly string[] }[]; readonly why: string;
  /** for `eln green status`: why the step is what it is, and the board as this round read it · absent = the board could not be read */ readonly stepWhy?: string; /** why the cells that wait do so, the most common first */ held?: readonly { why: string; cells: number }[]; readonly seen?: { readonly yellow: number; readonly parts: number; readonly proven: number; readonly branches: Readonly<Partial<Record<Branch, number>>> } }

/** One round. Its ports are supplied by the host and its books survive a restart. */
export async function runGreenCommand(request: GreenCommandRequest): Promise<{ step: ReturnType<typeof advanceStep>; plan: GreenPlan; pending: readonly string[]; /** cell → its organ */ organs: readonly (readonly [string, string])[] }> {
  let state: State; let outcomes: ChunkOutcome[] = []; const pending: string[] = [];
  let decision: ReturnType<typeof advanceStep>; let chosen: Step | null; let why = ''; let plan: GreenPlan;
  const step = (name: string, run: () => void | Promise<void>): InProcessHandler => async () => {
    try { await run(); return { ok: true, outcome: 'ok', result: {}, evidence: { node: name } }; }
    catch (error) { why = `${name}: ${String(error instanceof Error ? error.message : error)}`; return { ok: true, outcome: 'failed', result: {}, evidence: { why } }; }
  };
  const handlers: InProcessHandlerRegistry = {
    // A board that cannot be read lends nothing. What ended is still collected, a false cell still lowers the step, and the plan of the last round is not left standing.
    'green-read': step('read', async () => {
      try { state = await request.state(); } catch (error) { state = { at: request.now(), main: '', yellow: 0, cells: [], tookMs: 0, unavailable: [String(error instanceof Error ? error.message : error).slice(0, 160)] }; }
      if (state.unavailable.length) why = `cannot read: ${state.unavailable.join(', ')}`;
    }),
    'green-collect': step('collect', async () => { for (const chunk of await request.ended()) { const out = collectChunk(chunk, request.doors, request.doorPolicy); if (out) outcomes.push(out); else pending.push(chunk.batch); } }),
    'green-step': step('step', () => { decision = advanceStep(request.root, { ...request.history, outcomes: [...request.history.outcomes, ...outcomes] }, request.now(), request.policy); chosen = widthStep(request.steps, request.width, decision.step); }),
    'green-start': step('start', () => { if (!chosen) why ||= 'width stops new chunks'; else if (!request.startFacts || !request.taken) why ||= 'start facts are unavailable'; }),
    'green-plan': step('plan', () => {
      const { chunks: eligible, left } = chosen && request.taken && request.startFacts ? chunkCells(state, chosen, request.taken) : { chunks: [], left: [] }, held = new Map<string, number>(); for (const l of left) held.set(l.why, (held.get(l.why) ?? 0) + 1);
      const chunks = eligible.filter(c => { const no = mayStart(request.startFacts!(c.branch)); if (no) why ||= no; return !no; });
      plan = { at: request.now(), main: state.main, step: chosen?.step ?? 0, chunks, why: why || (chunks.length ? decision.why : `no cell is ready to be lent${left.length ? `; ${left.length} wait, most often: ${[...held].sort((a, b) => b[1] - a[1])[0]![0]}` : ''}`), stepWhy: decision.why, held: [...held].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([said, cells]) => ({ why: said, cells })) };
      if (!state.unavailable.length) { const branches: Partial<Record<Branch, number>> = {}; let parts = 0, proven = 0; for (const c of state.cells) { branches[c.branch] = (branches[c.branch] ?? 0) + 1; parts += c.parts; proven += c.proven; } plan = { ...plan, seen: { yellow: state.yellow, parts, proven, branches } }; }
      const dir = join(request.root, 'loop-agents', 'grid'); mkdirSync(dir, { recursive: true });
      const file = join(dir, 'green-command-plan.json'), temp = `${file}.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify(plan)); renameSync(temp, file);
    }),
    'green-say': step('say', () => {}),
  };
  const graph = join(defaultGraphsDir(), 'units/grid/green-command.yaml');
  const run = await runGraph(graph, { quiet: true, deps: { root: request.root, inProcessHandlers: handlers } });
  if (run.status !== 'done' || !plan! || !decision!) throw Error(why || `green-command: ${run.status}`);
  return { step: decision, plan, pending, organs: state!.cells.map(c => [c.cell, c.organ] as const) };
}
