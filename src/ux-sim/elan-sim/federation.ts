import { parseTarget, type Cell, type Hand } from '../../loop-agent/bodies/hand-steward.js';
import { simulateTrainManagerWorld, type TrainManagerWorldPr } from '../train-manager-world.js';
import { elanSimSteps } from './run.js';
import { parseElanSimScene, type SceneMail, type SceneCell } from './scene.js';

interface Mail extends SceneMail { to: string }

export interface FederationInput {
  universeRoot: string;
  start: string;
  ticks: number;
  tickMin: number;
  hands: Hand[];
  next: (Cell & SceneCell)[];
  priorLandings: number[];
  dspLintFault?: { from: string; to: string };
  openPrs?: TrainManagerWorldPr[];
}

/** One clock. Board moves and FIFO mail become visible at the next tick boundary.
 * Fake hands submit a clean PR only on receipt of their own assignment. */
export async function runFederation(input: FederationInput) {
  const { universeRoot, start, ticks, tickMin } = input;
  const board: (Cell & SceneCell)[] = [];
  const next = new Map(input.next.map(c => [c.id, c]));
  const pending = new Map<string, string>();
  const claims: number[] = [];
  const queue = new Map(input.openPrs?.map(pr => [pr.number, pr]));
  const landings = [...input.priorLandings];
  const mailbox: Mail[] = [];
  let sequence = 0;
  let prNumber = Math.max(0, ...queue.keys());
  let now = Date.parse(start);
  const perHour = (times: number[]) => times.filter(at => at > now - 3_600_000 && at <= now).length;
  function agent(name: 'brd' | 'dsp') {
    const parsed = parseElanSimScene(JSON.stringify({
      schema: 'elan-sim-scene@1', id: 'FEDERATION', agent: name, start, tick_min: tickMin,
      world: name === 'dsp' ? { hands: input.hands, cells: [] } : undefined,
      overlay: name === 'dsp' && input.dspLintFault ? { replace: [input.dspLintFault] } : undefined,
      ticks: Array.from({ length: ticks }, () => ({ brain: null })),
      expect: [{ kind: 'tick-stop', none: !(name === 'dsp' && input.dspLintFault) }],
    }));
    if (!parsed.scene) throw new Error(parsed.errors.join(', '));
    return parsed.scene;
  }
  async function* drive(...args: Parameters<typeof elanSimSteps>) {
    const receipt = yield* elanSimSteps(...args);
    if (receipt.verdict !== 'pass') throw new Error(receipt.reason ?? JSON.stringify(receipt.expect));
  }
  const brd = drive(agent('brd'), { universeRoot }, { board, facts: () => ({
    measures: { readyToClaimPerH: perHour(claims), readyCells: board.length },
    boards: { current: '0.4.13', next: '0.4.14', ready: { '0.4.13': board, '0.4.14': [...next.values()] } },
  }) });
  let delivered: Mail[] = [];
  const dsp = drive(agent('dsp'), { universeRoot }, { board, facts: () => ({
    mail: delivered.filter(m => m.to === 'DSP'),
  }) });
  const history = [];
  try {
    for (let tick = 1; tick <= ticks; tick++) {
      now = Date.parse(start) + (tick - 1) * tickMin * 60_000;
      delivered = mailbox.splice(0);
      for (const mail of delivered) {
        const id = pending.get(mail.to);
        if (mail.from !== 'DSP' || !id || !mail.body.includes(id)) continue;
        pending.delete(mail.to);
        claims.push(now);
        prNumber++;
        queue.set(prNumber, { number: prNumber, head: prNumber.toString(16).padStart(40, '0'),
          state: 'open', baseRef: 'main', owner: mail.to, gate: 'passed', files: [`src/${id}.ts`] });
      }
      const b = await brd.next();
      const d = await dsp.next();
      if (b.done || d.done) throw new Error(JSON.stringify([b.value, d.value]));
      const { row, moves } = b.value;
      const dispatch = d.value.row;
      for (const [from, result] of [['BRD', row], ['DSP', dispatch]] as const) {
        for (const e of result.events) if (e.kind === 'mail' && e.to) {
          mailbox.push({ id: ++sequence, from, to: e.to, body: e.detail });
        }
      }
      const assignments = dispatch.events.filter(e => e.row === 'assign').map(e => e.detail);
      for (const assignment of assignments) {
        const pair = parseTarget(assignment.slice('assign:'.length));
        const index = board.findIndex(c => c.id === pair?.cell);
        if (!pair || index < 0 || pending.has(pair.seat)) throw new Error(`Invalid assignment ${assignment}`);
        pending.set(pair.seat, board.splice(index, 1)[0]!.id);
      }
      for (const id of moves) {
        const cell = next.get(id);
        if (!cell) throw new Error(`Unexpected board move ${id}`);
        board.push(cell);
        next.delete(id);
      }
      const train = await simulateTrainManagerWorld({ now: row.at, base: 'a'.repeat(40), prs: [...queue.values()] });
      const landed = train.landing.receipts.filter(r => r.verdict === 'pass').map(r => r.number);
      for (const number of landed) {
        queue.delete(number);
        landings.push(now);
      }
      history.push({ tick, moves, assignments, delivered, landed, train: train.orderedPrs,
        brd: row.woke, stopped: dispatch.events.some(e => e.kind === 'tick-stop'),
        landsPerHour: perHour(landings) });
    }
    for (const runner of [brd, dsp]) {
      const end = await runner.next();
      if (!end.done) throw new Error('Unexpected extra tick');
    }
    return history;
  } finally {
    await brd.return();
    await dsp.return();
  }
}
