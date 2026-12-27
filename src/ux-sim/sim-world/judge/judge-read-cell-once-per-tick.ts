import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { tickChecklist } from '../../../kit/judge-queue/checklist.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { refusalDecision } from '../../../kit/judge-refusal-cache/index.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { judgeCellInput, type Checklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-READ-CELL-ONCE-PER-TICK',
  title: 'One judge checklist parse, guarded writes and refusal invalidation',
  async run(ctx) {
    const root = ctx.universeRoot;
    const path = join(root, 'board.json');
    const version = '0.4.18';
    const facts = new Map<number, PrFacts>();
    const board: Checklist = { version, released: '', dev: version, history: [], items: [] };
    for (let i = 0; i < 700; i++) {
      const pr = 47000 + i;
      const id = `QUEUE-${pr}`;
      const head = pr.toString(16).padStart(40, 'a');
      const testProof = { kind: 'test', ref: 'src/f.test.ts', status: 'exists' } as const;
      const eventProof = { kind: 'synthetic', ref: 'bun test src/f.test.ts', status: 'exists' } as const;
      board.items.push({ id, title: id, owner: 'SIM-H-01', status: 'yellow', evidence: `#${pr} merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/f.test.ts · rc 0`,
        contract: { contract: 'goal-contract@1',
          core: [{ id: 'C1', claim: `The focused test for ${pr} passes`, security4: 'none', proof: testProof }],
          edges: [{ id: 'E1', case: `The focused test for ${pr} fails`, expect: 'pinned', proof: testProof }],
          universe: [{ id: 'U1', universe: 'test', event: `The focused test for ${pr} runs`, proof: eventProof }] },
        doneCriterion: i === 0 ? 'eln sim run judge/JUDGE-READ-CELL-ONCE-PER-TICK' : 'focused tests pass on the landed head',
        updatedBy: 'SIM-H-01', updatedAt: '2026-12-16T00:00:00Z' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/f.ts', 'src/f.test.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head, dir: `PREGATE-GREEN/${pr}-aaaaaaaaaaaa-host`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: i === 0 ? ['src/f.ts'] : ['src/f.test.ts'] } });
    }
    writeFileSync(path, JSON.stringify(board));
    let parses = 0;
    let carried = false;
    let baseline = false;
    const memory = fileMemory(root);
    const policies = { refusal_cache_max_age_min: 60, tick_wall_budget_sec: 1440, tick_tail_reserve_sec: 300, tick_sign_min_sec: 600 };
    const io: JudgeButlerTickIo = {
      nowMs: Date.now, processStartMs: Date.now, early: () => policies,
      compiled: () => ({ policies, kpis: [] }) as never,
      lock: () => ({ held: false, release() {} }) as never,
      liveContext(now) {
        const checklist = tickChecklist(version, () => {
          parses++;
          return JSON.parse(readFileSync(path, 'utf8')) as Checklist;
        }, (_v, id, patch, by, expected) => {
          const item = board.items.find(i => i.id === id)!;
          if (item.status !== expected.status || item.evidence !== expected.evidence) throw new Error('snapshot moved');
          Object.assign(item, patch, { updatedBy: by });
          writeFileSync(path, JSON.stringify(board));
          return board;
        });
        const prFacts = new Map(facts);
        if (carried) prFacts.set(47000, { ...facts.get(47000)!, carried: true });
        const ports: ButlerPorts = {
          memory, merged: new Set(facts.keys()), sign: checklist.sign,
          readCell: checklist.reader(item => judgeCellInput(item)),
          freshFacts(cell) {
            const pr = Number(cell.id.slice(6));
            // All 700 queue for signing. Only two still have a receipt at the fresh check.
            return pr > 47001 ? new Map() : new Map([[pr, facts.get(pr)!]]);
          },
          simSummaries: () => baseline ? [{ runId: 'main-bbbbbbbbbbbb-s1-X', summary: { scenarios: [] } }] : [],
          decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
          judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
            id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'fixture' })) }),
          expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        };
        const view = { now, version, cells: checklist.items.map(i => judgeCellInput(i)), prFacts, holds: [], blocks: [], hands: [] };
        return { view, ports, checklist, stateRoot: root, close() {} } as never;
      },
      cards: () => undefined as never, voiceLlm: () => null, phaseBegin: () => null, recovery: () => null,
      smart: async () => null, inboxPass: async () => null as never, beat() {}, liveWaitCells: async () => null,
      journalRollup: async () => {}, l0: () => 'OP',
    };
    const tick = async () => {
      parses = 0;
      await judgeButlerTickWith(io)({ stateRoot: root });
      const report = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8'));
      const seconds = report.budget.phases['port.readCell'];
      const hits = report.budget.readCellIndexHits;
      ctx.recorder.event('judge.tick', { parses, seconds, hits, cache: report.refusalCache, signed: report.signed });
      if (parses !== 1 || !(seconds >= 0 && seconds < 10)) throw new Error(`parses=${parses} readCell=${seconds}s`);
      return report;
    };
    const first = await tick();
    if (first.refusalCache.fresh !== 700 || !(first.budget.readCellIndexHits >= 700) || first.signed[0] !== 'QUEUE-47001' || first.refusalCache.written !== 1)
      return { ok: false, diff: JSON.stringify([first.budget, first.signed, first.refusalCache, first.signRefused.slice(0, 2)]) };
    board.items = board.items.slice(0, 1);
    writeFileSync(path, JSON.stringify(board));
    const unchanged = await tick();
    carried = true;
    const stale = await tick();
    const again = await tick();
    carried = false;
    await tick();
    baseline = true;
    const main = await tick();
    const invalid = refusalDecision({ cell: 'A', key: 'K', why: 'missing', at: 'invalid', parts: { head: '', receipt: '', scene: '', contract: '' } }, 'K', 1000, 60000);
    if (unchanged.refusalCache.carried !== 1 || unchanged.kpi.refusalCarried !== 1 || stale.refusalCache.changed !== 1 ||
        again.refusalCache.changed !== 1 || main.refusalCache.changedBy.scene !== 1 || invalid !== 'aged')
      return { ok: false, diff: JSON.stringify([unchanged.refusalCache, stale.refusalCache, again.refusalCache, main.refusalCache, invalid]) };
    return { ok: true };
  },
}];
