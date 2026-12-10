import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createBody, type Cell, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { filterAssignCandidates, type AssignCandidateHand } from '../../../nexus/api/assign-candidate-filter.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-ASSIGN-CANDIDATE-SKIP-WIP-LEASE',
  title: 'WIP-holding and lease-mismatch hands get 0 assign/claim-for hints',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `dsp-candidate-filter-s${ctx.seed}-`));
    try {
      const now = new Date(Date.parse('2026-12-09T03:00:00.000Z') + ctx.seed * 60_000);
      const nowMs = now.getTime();
      const wipHand: AssignCandidateHand = {
        seat: `HAND-WIP-${ctx.seed}`,
        state: 'idle',
        host: 'host-alpha',
        leaseHost: 'host-alpha',
        cell: `HELD-CELL-${ctx.seed}`,
        since: nowMs - 600_000,
      };
      const leaseMismatchHand: AssignCandidateHand = {
        seat: `HAND-MISMATCH-${ctx.seed}`,
        state: 'idle',
        host: 'host-alpha',
        leaseHost: 'host-beta',
        since: nowMs - 500_000,
      };
      const cleanHand: AssignCandidateHand = {
        seat: `HAND-CLEAN-${ctx.seed}`,
        state: 'idle',
        host: 'host-alpha',
        leaseHost: 'host-alpha',
        since: nowMs - 300_000,
      };

      const rawPool = [wipHand, leaseMismatchHand, cleanHand];
      const hints: Record<string, Hint> = {};
      const hintTargets: Array<{ cell: string; seat: string }> = [];
      const card = loadCard('dsp');
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };

      const readyCells: Cell[] = [
        { id: `READY-${ctx.seed}-1`, title: 'Ready cell 1', status: 'yellow', priority: 'P0', paths: [] },
        { id: `READY-${ctx.seed}-2`, title: 'Ready cell 2', status: 'yellow', priority: 'P1', paths: [] },
      ];

      let lastFiltered = filterAssignCandidates(rawPool, { hints });
      const body = createBody({ stateRoot: root, card }, {
        readHands: () => {
          lastFiltered = filterAssignCandidates(rawPool, { hints });
          return lastFiltered.candidates as readonly Hand[];
        },
        readCells: () => ({ version: '0.4.12', cells: readyCells }),
        readHints: () => hints,
        hint: (cell, seat, _by, at) => {
          hints[cell] = { seat, until: new Date(at.getTime() + 45 * 60_000).toISOString() };
          hintTargets.push({ cell, seat });
        },
        unhint: (cell) => delete hints[cell],
        modelFor: (_seat, c) => ({ line: `model: easy (${c.id})`, tier: 'easy' }),
        post: () => 700 + hintTargets.length,
        wake: () => 'ok',
        claimFor: () => ({ ok: false, line: 'empty' }),
      });

      await tickAgent(card, body, ports, now);

      ctx.recorder.event('dsp.assign-candidate-filter', {
        seed: ctx.seed,
        candidates: lastFiltered.candidates.map((hand) => hand.seat),
        excluded: lastFiltered.excluded.map((entry) => ({ seat: entry.seat, code: entry.code, reason: entry.reason })),
        hintTargets,
      });

      const excludedCodes = lastFiltered.excluded.map((entry) => [entry.seat, entry.code]);
      const expectedExcluded = [
        [wipHand.seat, 'wip-held'],
        [leaseMismatchHand.seat, 'lease-host-mismatch'],
      ];
      if (
        lastFiltered.candidates.map((hand) => hand.seat).join(',') !== cleanHand.seat ||
        JSON.stringify(excludedCodes) !== JSON.stringify(expectedExcluded) ||
        hintTargets.length !== 1 ||
        hintTargets[0]!.seat !== cleanHand.seat
      ) {
        return {
          ok: false,
          reason: 'Unexpected candidate filtering or hint assignment outcome',
          diff: JSON.stringify({ candidates: lastFiltered.candidates, excluded: lastFiltered.excluded, hintTargets }),
        };
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
