// REPAIR-KEEPS-THE-GOAL-LINES — whoever repairs a review finding reads the completion rows of the cell word for word, beside every finding.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadRepairCellPolicy, planRepairCells } from '../../../land-graph/repair-cell.js';
import { loadRepairOwnerPolicy, repairOwnerHandlers, type CoreRepair, type OwnerOutcome, type RepairCardRow, type RepairOwnerPorts } from '../../../land-graph/review-reject-owner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROW = 'no record: only that cell waits';
// 12-23, #53116: one finding asks for the opposite of the row, the other uses the same words and names a real crash.
const FINDINGS = ['core: a cell with no record is still signed', 'core: missing record must not be signed; fix the handler crash'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-KEEPS-THE-GOAL-LINES',
  title: 'A repair starts with the rows of its cell word for word, and with every finding',
  async run(ctx) {
    const policy = loadRepairOwnerPolicy();
    const info: PrInfo = { number: 53116, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'fix(judge): wait on no record (NO-RECORD-WAITS)', author: 'sim', files: ['src/judge-butler/done-when.ts'], headRef: 'fleet/implement-no-record-waits' };
    const repair: CoreRepair = { pr: info.number, head: info.head, failAt: '2026-12-23T00:00:00Z', reasons: ['Core defects (2: core 2) block the landing', ...FINDINGS], info };
    // the door that starts a body: once with the rows, once with a cell that cannot be read
    const start = async (goalRows: RepairOwnerPorts['goalRows']) => {
      const goals: string[] = [], cards: RepairCardRow[] = [], owners: OwnerOutcome[] = [];
      const handlers = repairOwnerHandlers({ stateRoot: mkdtempSync(join(ctx.universeRoot, 'repair-goal-')), now: () => new Date('2026-12-23T01:00:00Z'), repairs: () => [repair], owners, ports: {
        policy: () => policy, cellsOf: () => ['NO-RECORD-WAITS'], cellStatus: () => 'yellow', goalRows, liveHolder: () => null,
        repairCard: () => { const last = cards.at(-1); return { stage: last ? { s: last.status, owner: last.owner, batch: last.batch } : null, rounds: 0 }; },
        recordCard: row => { cards.push(row); return { id: `card-${cards.length}` }; },
        prNow: async () => ({ ...info, mergeableNow: true }), close: async () => true,
        launch: (_argv, goalsFile, logFile) => { writeFileSync(logFile, 'started\n'); goals.push(readFileSync(goalsFile, 'utf8')); return { ok: true, pid: 1 }; },
      } });
      const step = {} as Parameters<(typeof handlers)[string]>[0];
      await handlers['review-reject-owner-plan']!(step);
      await handlers['review-reject-owner-act']!(step);
      return goals.length === 1 ? (JSON.parse(goals[0]!) as Array<{ goal: string }>)[0]!.goal : `started ${goals.length} times: ${JSON.stringify(owners)}`;
    };
    const known = await start(() => [ROW]);
    const unknown = await start(() => { throw new Error('board not readable'); });
    // the door that puts a repair cell on the board
    const cell = planRepairCells([{ pr: info, cls: 'review-must-fix', why: 'review fail', finisher: null, mustFix: FINDINGS, goalRows: [ROW] }], [], new Set(), loadRepairCellPolicy())[0];
    const body = cell?.kind === 'add' ? cell.input.body ?? '' : JSON.stringify(cell);
    const misses = [
      ...[`- ${ROW}`, ...FINDINGS].flatMap(text => [...(known.includes(text) ? [] : [`goal lacks «${text}»: ${known.slice(0, 300)}`]), ...(body.includes(text) ? [] : [`repair cell lacks «${text}»`])]),
      ...['not known', ...FINDINGS].filter(text => !unknown.includes(text)).map(text => `goal of an unread cell lacks «${text}»`),
    ];
    ctx.recorder.event('repair-keeps-the-goal-lines', { misses });
    return misses.length ? simWorldFailure(misses.join(' · ')) : { ok: true };
  },
}];
