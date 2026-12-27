import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentCard } from '../../loop-agent/card.js';
import { createBody as createDspBody, isReady, type Cell, type Hand, type Hint, type DspDeps } from '../../loop-agent/bodies/hand-steward.js';
import { runSupplyRefill } from '../../kit/supply-refill/live.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { loadPullPolicy } from '../../kit/work-pull/policy.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { MIN_MS, type Binder, type Recorder } from './binder.js';

export function bindDsp(card: AgentCard, stateRoot: string, facts: Readonly<Record<string, unknown>>, rec: Recorder, board?: Cell[]): Binder {
  if (!Array.isArray(facts.hands) || !Array.isArray(facts.cells)) throw new Error('DSP world requires hands and cells arrays');
  const hands = facts.hands as Hand[];
  const cells: (Cell & { owner?: string })[] = board ?? (facts.cells as Cell[]).map(c => ({ ...c }));
  if (hands.some(h => !h || typeof h.seat !== 'string' || !['idle', 'working', 'no-pane'].includes(h.state)) ||
      cells.some(c => !c || typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.status !== 'string' || !Array.isArray(c.paths))) {
    throw new Error('DSP world has invalid hands or cells');
  }
  const mainPaths = facts.mainPaths ?? [];
  if (!Array.isArray(mainPaths) || mainPaths.some(path => typeof path !== 'string')) {
    throw new Error('DSP world requires mainPaths to be an array of paths');
  }
  const hints = new Map<string, Hint>();
  const leaseMin = loadPullPolicy().writerLeaseMin;
  const pipeline = loadPipelineCheckPolicy();
  const conductorDir = pipeline.sources.paths.conductor_dir?.replace('{stateRoot}', stateRoot);
  if (!conductorDir) throw new Error('Pipeline policy has no conductor directory');
  mkdirSync(conductorDir, { recursive: true });
  writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {} }));
  let now = new Date(0);
  const deps: DspDeps = {
    readHands: at => { now = at; return hands; },
    readCells: () => ({ version: 'simulation', cells }),
    readHints: at => {
      for (const [cell, hint] of hints) if (Date.parse(hint.until) <= at.getTime()) hints.delete(cell);
      return Object.fromEntries(hints);
    },
    hint: (cell, seat, _by, at) => {
      hints.set(cell, { seat, until: new Date(at.getTime() + leaseMin * MIN_MS).toISOString() });
    },
    unhint: cell => hints.delete(cell),
    claimFor: seat => {
      const hinted = [...hints].find(([, hint]) => hint.seat === seat);
      const cell = cells.find(c => c.id === hinted?.[0] && !c.owner);
      if (!cell) return { ok: false, line: 'No claimable cell' };
      cell.owner = seat;
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'claim-for', detail: `${cell.id}@${seat}` });
      return { ok: true, cell: cell.id, line: 'Claimed' };
    },
    unclaim: (id, seat) => {
      const cell = cells.find(c => c.id === id && c.owner === seat);
      if (!cell) return false;
      delete cell.owner;
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'unclaim', detail: `${id}@${seat}` });
      return true;
    },
    modelFor: () => ({ line: 'synthetic directive', tier: 'synthetic' }),
    post: (_key, to, detail) => {
      rec.events.push({ tick: rec.tick, kind: 'mail', to, detail });
      return rec.events.length;
    },
    wake: (seat, cell) => {
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'wake', detail: `${cell}@${seat}` });
      return 'Synthetic wake';
    },
  };
  return {
    body: createDspBody({ stateRoot, card }, deps),
    expectationFacts: () => {
      const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
      return {
        idle_hands: hands.filter(h => h.state === 'idle').length,
        ready_cells: cells.filter(c => !hints.has(c.id) && isReady(c, closed)).length,
      };
    },
    worldKpi: () => null,
    nodeRunners: {
      'dsp.supply-refill': async () => {
        const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
        const ready = cells.filter(c => !hints.has(c.id) && isReady(c, closed));
        const candidates = ready.filter(c => !c.dispatchKind || c.dispatchKind === 'code');
        const items = [...candidates, ...cells.filter(c => closed.has(c.id))].map((c): ChecklistItem => ({
          id: c.id, title: c.title, owner: c.owner,
          status: c.status === 'green' || c.status === 'done' ? c.status : 'yellow',
          predecessors: c.predecessors ? [...c.predecessors] : undefined,
          priority: c.priority === 'P0' || c.priority === 'P1' || c.priority === 'P2' ? c.priority : undefined,
          body: c.paths.length ? `Target paths: ${c.paths.join(' · ')}` : '',
          doneCriterion: `Verify ${c.id}`, updatedAt: now.toISOString(), updatedBy: 'DSP',
        }));
        const { result } = await runSupplyRefill(stateRoot, {
          now: () => now,
          boards: () => [{ version: 'simulation', items }],
          openPrs: () => [],
          git: ([command]) => command === 'ls-tree' ? mainPaths.join('\n') : '',
          setCellBody: (_version, id, body) => {
            const item = items.find(c => c.id === id);
            if (item) item.body = body;
          },
          hotFiles: () => [],
        });
        rec.events.push({ tick: rec.tick, kind: 'acted', row: 'supply-refill', detail: `ready=${ready.length}; ${result.status}` });
        for (const id of result.injected) rec.events.push({ tick: rec.tick, kind: 'acted', row: 'refill-injected', detail: id });
        return 'ok';
      },
    },
  };
}
