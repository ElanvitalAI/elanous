// An OP order whose door has no exit code was read as rc 0: the tick passed, the order was gone, and the retry went to an owner that
// has no door. Three ways an order is lost, one checker: the post is cut, the cell that replaces it is cut, the door refuses it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, verifyTick, type Door } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const isPost = (argv: readonly string[]) => argv[0] === 'msg' && argv[1] === 'post';
const isCell = (argv: readonly string[]) => argv[0] === 'release' && argv[2] === 'add';
const noDoor = { rc: 2, out: 'msg: no-act-door: TRAIN-MANAGER acts only through doors' };
const cut = { rc: null, out: 'tick budget spent' };
/** the first tick's door, and what the next tick must send to deliver it */
const LOST: Readonly<Record<string, { first: Door; then: Door; delivered: (argv: readonly string[]) => boolean }>> = {
  'post cut': { first: () => cut, then: a => isPost(a) ? noDoor : { rc: 0, out: 'added' }, delivered: isCell },
  'cell cut': { first: a => isPost(a) ? noDoor : cut, then: a => isPost(a) ? noDoor : { rc: 0, out: 'added' }, delivered: isCell },
  'door refused': { first: () => ({ rc: 1, out: 'msg: store busy' }), then: () => ({ rc: 0, out: '#7 posted' }), delivered: isPost },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CEO-ORDER-RC-NULL-IS-FAILURE',
  title: 'An order nobody received is a failure, stays on the row and is sent again the same way',
  async run({ universeRoot }) {
    const mandate = loadMandate();
    for (const [name, lost] of Object.entries(LOST)) {
      const root = join(universeRoot, name.replace(' ', '-'));
      for (const f of [...Object.values(mandate.inputs.elan_reports!.elans!).map(x => join('loop-agents', x)), ...mandate.inputs.guardian_diagnosis!.files!]) {
        mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), '{}');
      }
      const calls: (readonly string[])[] = [];
      const tick = (nowMs: number, door: Door) => { calls.length = 0; return runCeoTick({ root, mandate, version: '0.4.25', nowMs,
        door: argv => { calls.push(argv); return door(argv); }, ports: { fedKpi: () => ({ landedPerHour: 0 }), loadPerCpu: () => 0 } }); };
      const now = Date.now();
      const first = await tick(now, lost.first);
      if (first.heal?.door !== 'order' || first.unsent?.length !== 1 || verifyTick(root, mandate, now, 30).outcome !== 'fail')
        return simWorldFailure(`${name}: a lost order must fail the tick and stay on its row ${JSON.stringify({ heal: first.heal, unsent: first.unsent, rc: first.rc })}`);
      const second = await tick(now + 15 * 60_000, lost.then);
      if (second.resent?.length !== 1 || second.unsent || calls.filter(lost.delivered).length !== 1 || verifyTick(root, mandate, now + 15 * 60_000, 30).outcome !== 'ok')
        return simWorldFailure(`${name}: the next tick must deliver it once ${JSON.stringify({ resent: second.resent, unsent: second.unsent, calls })}`);
      const third = await tick(now + 30 * 60_000, () => ({ rc: 0, out: '#8 posted' }));
      if (third.resent || third.unsent) return simWorldFailure(`${name}: delivered means done ${JSON.stringify(third)}`);
    }
    return { ok: true };
  },
}];
