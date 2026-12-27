import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const ASKED_CELLS = 60; // not-policy: contract universe U1
const SLOW_STEP_MS = 5 * 60_000; // not-policy: E1 mail/facts door delay from the measured headquarters incident
const WALL_MS = 10 * 60_000; // not-policy: scene wall used only to prove the slow step still leaves a report
const cell = (i: number): CellIn => ({ id: `JRE-${i}`, title: `JRE-${i}`, status: 'yellow', owner: 'SIM', evidence: `#${60_000 + i} merged`, doneCriterion: 'facts arrive' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-ROUND-ENDS-ITSELF', title: 'A slow post-sign door is timed, reported, and carried before the wall',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-round-ends-itself-'));
    try {
      let clock = 0; let calls = 0;
      const cells = Array.from({ length: ASKED_CELLS }, (_, i) => cell(i + 1));
      const facts = new Set(cells.flatMap(c => [...(c.evidence?.matchAll(/#(\d+)/gu) ?? [])].map(m => Number(m[1]))));
      const ports: ButlerPorts = {
        memory: fileMemory(root), merged: facts, clockMs: () => clock,
        sign: () => { throw new Error('no cell is ready to be signed in this scene'); },
        readCell: id => cells.find(c => c.id === id) ?? null,
        freshFacts: () => new Map(),
        enqueueFacts: wanted => { calls++; clock += SLOW_STEP_MS; return { wanted: wanted.size, handedOff: true }; },
        pendingFacts: () => true,
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const view: ButlerView = {
        now: new Date(0), version: 'sim', cells: [], factsWaiting: cells, prFacts: new Map(), holds: [], blocks: [], hands: [],
        signDeadlineMs: 60_000, workDeadlineMs: WALL_MS, reportDeadlineMs: WALL_MS,
        progress: () => {},
      };
      const first = await runTick(view, ports, { measureWaits: true });
      const state = ports.memory.readState();
      const timing = first.budget?.afterSign?.timings?.['facts.submit'];
      const reportBeforeWall = clock < WALL_MS && state.lastTickAt !== null;
      const named = !!timing && timing.seconds >= SLOW_STEP_MS / 1000 && timing.carried === false;
      ctx.recorder.event('judge.round.ends-itself', { asked: ASKED_CELLS, calls, clockMs: clock, reportBeforeWall, timing, carried: first.budget?.afterSign?.carried ?? [] });
      if (!reportBeforeWall || !named || calls !== 1) return { ok: false, diff: JSON.stringify({ reportBeforeWall, named, calls, timing, state }) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
