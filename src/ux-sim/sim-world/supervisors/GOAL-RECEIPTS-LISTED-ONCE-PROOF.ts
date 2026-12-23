import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveSameHeadGreen } from '../../../kit/gate-desk/live.js';
import { indexPregateReceiptDirs, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';
import { replay } from './goal-pregate-dispatch-idle-room-proof.js';

const WAITING = 390, FIRST = 51_000;
const head = (n: number): string => n.toString(16).padStart(40, 'a');

/** 12-23 08:07 to 08:16: 390 checks waited and each one listed the whole receipt folder, so a pass took over a minute on the loaded
 * machine, the tick hit its time limit, and its report was never written. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RECEIPTS-LISTED-ONCE-PROOF',
  title: 'A pass over 390 waiting checks lists the receipt folder once, and the tick report is on disk before the dispatch',
  async run(ctx) {
    const seatState = join(ctx.universeRoot, 'seat-state'), lane = pregateLaneDir('PREGATE-GREEN', seatState);
    mkdirSync(lane, { recursive: true });
    const green = (pr: number): void => {
      const row = { pr, head: head(pr), host: 'desk-sim', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }] };
      writePregateReceipt(join(lane, `${pr}-${head(pr).slice(0, 12)}-light`), row, row);
    };
    green(FIRST);
    let lists = 0;
    const find = liveSameHeadGreen({ seatState, list: (...args) => { lists++; return indexPregateReceiptDirs(...args); } });
    const answered = Array.from({ length: WAITING }, (_, i) => FIRST + i).filter(pr => find(pr, head(pr)));
    const onePass = lists;
    // Edge: a new head of a PR that has a GREEN is not answered by the old one.
    const otherHead = find(FIRST, head(1));
    // Edge: a GREEN that arrives in the middle of a pass is still seen.
    const before = find(FIRST + 1, head(FIRST + 1));
    green(FIRST + 1);
    const after = find(FIRST + 1, head(FIRST + 1));

    // Through the desk tick: ten waiting checks list the receipt folder once, and the report is on disk before the dispatch asks for room, so a pass
    // that is cut off cannot take it along.
    const root = join(ctx.universeRoot, 'desk');
    const read = (): Record<string, unknown> | null => {
      try { return JSON.parse(readFileSync(join(agentHome(root, 'gate-desk'), 'last-tick.json'), 'utf8')); } catch { return null; }
    };
    const seen: Array<Record<string, unknown> | null> = [];
    let deskLists = 0, asked = 0;
    await replay(root, 21, null, {
      onRoom: () => { seen.push(read()); },
      // The real finder over the real folder. Only the listing is counted.
      sameHead: () => {
        const real = liveSameHeadGreen({ seatState, list: (...args) => { deskLists++; return indexPregateReceiptDirs(...args); } });
        return (pr, sha) => { asked++; return real(pr, sha); };
      },
    });
    const early = seen.at(-1), done = read();

    const got = {
      answered, onePass, lists, otherHead: otherHead !== null, before: before !== null, after: after !== null,
      asked, deskLists, earlyKpi: !!early?.kpi, earlyDispatch: !!early?.dispatch, finalDispatch: !!done?.dispatch,
    };
    ctx.recorder.event('desk.receipts-listed-once', got);
    const want = {
      answered: [FIRST], onePass: 1, lists: 2, otherHead: false, before: false, after: true,
      asked: 10, deskLists: 1, earlyKpi: true, earlyDispatch: false, finalDispatch: true,
    };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
      : { ok: false, reason: 'receipt folder listing or tick report order is wrong', diff: JSON.stringify({ got, want }) };
  },
}];
