import assert from 'node:assert/strict';
import { gatePost } from '../../../msg/post-gate.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pickCandidates, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { loadCellDoorPolicy } from '../../../kit/cell-door/index.js';
import { draftCellContract } from '../../../kit/contract-intake/draft.js';
import { sendOrder, type OrderDoor } from '../../../msg/order-routes.js';
import type { SimWorldScenario } from '../types.js';

export type Edge = 'refused' | 'cell-open' | 'cell-door-down' | 'question';
/** The orders the mail door refused on 12-20 to 12-22, by the owner OP named and the symptom. */
const REFUSED = [
  { to: 'RUN-DOCTOR', symptom: 'file-watch', cell: 'GUARDIAN-FILE-WATCH-RESTART' },
  { to: 'RUN-DOCTOR', symptom: 'unobserved', cell: 'HQ-OVERLOAD-CAUSE-UNKNOWN' },
  { to: 'GATE-DESK', symptom: 'tests-gates', act: 'tests-gates-offload', owner: 'GATE-DESK' },
  { to: 'GUARDIAN', symptom: 'breach:RUN-DOCTOR', cell: 'NO-DOOR-GUARDIAN-BREACH-RUN-DOCTOR' },
  { to: 'BRD', symptom: 'breach:DSP', cell: 'NO-DOOR-BRD-BREACH-DSP' },
  { to: 'RUN-DOCTOR', symptom: 'hand-tuis', act: 'stuck-hand-reap', owner: 'RUN-DOCTOR' },
  // The owner the ladder climbed to has no part in it: the act decides who gets the order.
  { to: 'GUARDIAN', symptom: 'hand-tuis', act: 'stuck-hand-reap', owner: 'RUN-DOCTOR' },
] as const;

/** The real post gate behind the argv door, and a release board that keeps cells. */
export function orderScene(edge: Edge) {
  const mail: { to: string; refs: readonly string[] }[] = [], cells = new Map<string, { body: string; item: BoardItem; version?: string }>();
  let adds = 0;
  const gate = (to: string, kind: string, body: string, refs: string[]) => gatePost({ envelope: { from: 'OP', to, kind, body, refs }, entrance: 'cli' },
    { divertedRoot: '/dev/null', isOrgan: () => true, pendingPassive: () => 0, turnsLastHour: () => 0, append: () => undefined, log: () => undefined } as unknown as Parameters<typeof gatePost>[1]);
  const door: OrderDoor = argv => {
    if (argv[0] === 'release') {
      adds++;
      if (edge === 'cell-door-down') return { rc: 143, out: '' };
      if (cells.has(argv[3]!)) return { rc: 1, out: `❌ 이미 있는 칸: ${argv[3]}` };
      const of = (flag: string) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1]! : undefined;
      const item = { id: argv[3]!, title: argv[4]!, status: 'yellow', priority: of('--priority'),
        owner: of('--owner'), dispatchKind: of('--kind'), doneCriterion: of('--done') } as BoardItem;
      // the real cell door: a code cell without a target path is refused
      const contract = draftCellContract({ ...item, body: of('--body'), refs: argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []) } as Parameters<typeof draftCellContract>[0], loadCellDoorPolicy());
      if (contract.outcome === 'needs-contract') return { rc: 1, out: `needs-contract: ${contract.reason}` };
      cells.set(argv[3]!, { body: of('--body')!, version: of('--version'), item });
      return { rc: 0, out: 'added' };
    }
    const at = (flag: string) => argv[argv.indexOf(flag) + 1]!, refs = argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []);
    const r = gate(at('--to'), at('--kind'), at('--body'), refs);
    if (r.action === 'refuse') return { rc: 2, out: `msg: ${r.error}` };
    mail.push({ to: at('--to'), refs });
    return { rc: 0, out: 'posted #1' };
  };
  const order = (to: string) => ['msg', 'post', '--from', 'OP', '--to', to, '--kind', 'request', '--body', 'HQ load/cpu 4 · busiest checks 6.1, fseventsd 1.2'];

  if (edge === 'question') {
    // 12-22 16:27: a request to TRAIN-MANAGER for a landing audit was refused. Asking to be told something needs no act.
    assert.equal(gate('TRAIN-MANAGER', 'request', 'Audit the landings', []).action, 'refuse');
    assert.equal(gate('TRAIN-MANAGER', 'question', 'Audit the landings', []).action, 'post');
    return;
  }
  if (edge === 'cell-door-down') {
    const r = sendOrder(door, order('RUN-DOCTOR'), 'file-watch');
    assert.deepEqual([r.rc, r.routed], [143, undefined], 'an order that reached nobody is never reported as sent');
    return;
  }
  for (const x of REFUSED) {
    assert.equal(door(order(x.to)).rc, 2, `${x.to} refuses ${x.symptom} as OP wrote it`);
    const r = sendOrder(door, order(x.to), x.symptom, { version: '9.9.9' });
    assert.equal(r.rc, 0, `${x.symptom}: ${r.out}`);
    if ('act' in x) {
      assert.deepEqual([r.routed?.to, r.routed?.act], [x.owner, x.act]);
      assert.deepEqual(mail.at(-1), { to: x.owner, refs: [`act:${x.act}`] });
    } else {
      assert.equal(r.routed?.cell, x.cell);
      const c = cells.get(x.cell)!;
      assert.match(c.body, /busiest/, 'the cell says what was running');
      assert.deepEqual([c.item.priority, c.item.owner, c.version], ['P0', x.symptom === 'file-watch' ? 'GUARDIAN' : 'TC', '9.9.9'], 'someone answers for it, on the release being built');
    }
  }
  // The fleet's own pick: an order's cell goes before the ordinary work of the same board, and its owner does not hide it.
  const ordinary = ['A', 'B'].map(id => ({ id, title: id, status: 'yellow', priority: 'P1', dispatchKind: 'code' }) as BoardItem);
  const opened = [...cells.values()].map(c => c.item);
  assert.deepEqual(pickCandidates('9.9.9', [...ordinary, ...opened], new Set(), loadFleetConductorPolicy(), opened.length).map(c => c.id).sort(), opened.map(c => c.id).sort());
  if (edge === 'cell-open') {
    const before = adds;
    assert.equal(sendOrder(door, order('RUN-DOCTOR'), 'file-watch').rc, 0, 'the same cell from an earlier order is the same outcome');
    assert.equal(sendOrder(door, order('RUN-DOCTOR'), 'file-watch', { openCells: new Set(['GUARDIAN-FILE-WATCH-RESTART']) }).rc, 0);
    assert.equal(adds, before + 1, 'a cell this tick already knows costs no call');
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['refused', 'cell-open', 'cell-door-down', 'question'] as const).map(edge => ({
  id: edge === 'refused' ? 'GOAL-ORDER-REACHES-WHO-CAN-PROOF' : `ORDER-REACHES-WHO-CAN-${edge.toUpperCase()}`,
  title: `An order reaches someone who can act: ${edge}`,
  async run() { orderScene(edge); return { ok: true }; },
}));
