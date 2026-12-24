import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_GOAL } from '../../../judge-butler/cards.js';
import type { ButlerPorts, TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { buildCapsuleDoorInvocation } from '../../../kit/loop-scale-out/capsule-executor.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { judgeQueueItems } from '../../../loop-agent/v3/scale-dispatch.js';
import type { SimWorldScenario } from '../types.js';

const id = 'JUDGE-SIGN-ROW-EVIDENCE-GATE';
const nowMs = Date.parse('2026-12-14T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Gate judge sign rows on evidence commands',
  async run(ctx) {
    const synthetic = (cell: string): CellIn => ({
      id: cell, status: 'yellow', owner: 'BRD', title: 'Verify a board repair',
      doneCriterion: 'A synthetic event verifies the repair',
      evidence: `E4 sim 층 — repair · 칸 ${cell} · runId fixture-${ctx.seed} · rc 0`,
    });
    const blocked = synthetic('LAND-REPAIR-42823-1');
    const withCommand: CellIn = {
      ...synthetic('REPAIR-WITH-COMMAND'),
      title: '완료 경계 증거 명령: bun test src/loop-agent/v3/scale-dispatch.test.ts',
    };
    const bound: CellIn = { id: 'PR-REPAIR', status: 'yellow', title: 'Repair via a merged PR', evidence: '#42823' };
    const facts = new Map<number, PrFacts>([[42823, {
      pr: 42823, merged: true, landedHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      files: ['src/repair.ts'], securityFindings: [],
      receipt: { head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', dir: 'PREGATE-GREEN/fixture', focusedFiles: 1, focused: { exit: 0 } },
      binding: { declared: ['PR-REPAIR'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    }]]);
    async function tick(name: string, cells: CellIn[], prFacts = new Map<number, PrFacts>()) {
      const stateRoot = join(ctx.universeRoot, name);
      const mail: Array<[string, string, string | undefined]> = [];
      const ports: ButlerPorts = {
        memory: fileMemory(stateRoot), merged: new Set(prFacts.keys()), freshFacts: () => prFacts,
        readCell: cell => cells.find(row => row.id === cell) ?? null,
        sign: () => { throw new Error('Expected signing to defer to preserve the sign queue'); },
        expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
        post(key, to, _body, kind) { return mail.push([key, to, kind]); },
      };
      const io: JudgeButlerTickIo = {
        nowMs: () => nowMs, processStartMs: () => nowMs,
        // End the sign window at tick start while keeping time for the queue report.
        early: () => ({ tick_wall_budget_sec: 60, tick_tail_reserve_sec: 60 }),
        compiled: () => null, lock: () => ({ held: false, release() {} }),
        liveContext: now => ({
          stateRoot, ports, close() {}, inbox: null!, store: null!,
          view: { now, version: '0.4.16', cells, prFacts, holds: [], blocks: [], hands: [] },
        }),
        cards: () => ({ goal: DEFAULT_GOAL, goalText: '', soulText: '' }), voiceLlm: () => null, phaseBegin: () => null, recovery: () => null,
        smart: async () => null,
        inboxPass: async () => { throw new Error('Inbox is outside the fixture clock window'); },
        beat: () => {}, liveWaitCells: async () => null, journalRollup: async () => {}, l0: () => 'OP',
      };
      await judgeButlerTickWith(io)({ stateRoot });
      const report = JSON.parse(readFileSync(join(butlerHome(stateRoot), 'last-tick.json'), 'utf8')) as TickReport;
      return { report, items: judgeQueueItems(report, nowMs, 60_000), mail };
    }

    const missing = await tick('missing-command', [blocked]);
    const otherOwner = await tick('other-owner', [{ ...blocked, owner: 'UX' }]);
    const ready = await tick('eligible', [withCommand, bound], facts);
    const routes = ready.items.map(item => {
      const door = buildCapsuleDoorInvocation({
        capsuleId: 'fixture', workerId: 'worker', paneId: 'pane', shardKey: 'shard', generation: 1,
        host: 'sim-worker', item, startedAtMs: nowMs, leaseExpiresAtMs: nowMs + 60_000,
      });
      return [item.cell, item.kind, item.pr ?? null, item.pr ? item.head : null,
        door.ok ? [door.invocation.command, door.invocation.args] : door.reason];
    });
    const measured = {
      queued: missing.report.queue?.map(row => [row.cell, row.reason]),
      scaleQueue: missing.report.scaleQueue?.length,
      capsuleEvidence: missing.report.capsuleEvidence,
      items: missing.items.length,
      mail: missing.mail,
      otherOwner: otherOwner.mail.map(([, to]) => to),
      eligible: ready.report.scaleQueue?.map(row => [row.cell, row.evidenceCommandPresent ?? null]),
      routes,
    };
    const expected = {
      queued: [['LAND-REPAIR-42823-1', 'signable']],
      scaleQueue: 0,
      capsuleEvidence: { candidates: 1, withCommand: 0, blocked: 1, landed: 0 },
      items: 0,
      mail: [['evidence-command-missing:0.4.16:LAND-REPAIR-42823-1:BRD', 'BRD', 'request']],
      otherOwner: ['BRD', 'UX'],
      eligible: [['REPAIR-WITH-COMMAND', true], ['PR-REPAIR', null]],
      routes: [
        ['REPAIR-WITH-COMMAND', 'judge-candidate', null, null, ['eln', ['release', 'checklist', 'evidence', 'run', 'REPAIR-WITH-COMMAND', '--host', 'sim-worker']]],
        ['PR-REPAIR', 'judge-candidate', 42823, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ['pregate', ['42823', '--light', '--host', 'sim-worker']]],
      ],
    };
    ctx.recorder.event('judge.sign-row-evidence-gate', measured);
    return JSON.stringify(measured) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  },
}];
