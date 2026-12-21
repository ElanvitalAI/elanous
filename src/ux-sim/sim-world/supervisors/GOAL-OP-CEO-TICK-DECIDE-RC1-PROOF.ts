import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, tickCalls, ticksPath, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-CEO-TICK-DECIDE-RC1-PROOF',
  title: 'OP records a refused order and verifies the tick',
  async run({ universeRoot }) {
    const root = join(universeRoot, 'land');
    const mandate = loadMandate();
    function seed(dir: string) {
      const reports = Object.values(mandate.inputs.elan_reports!.elans!).map(f => join('loop-agents', f));
      for (const f of [...reports, ...mandate.inputs.guardian_diagnosis!.files!]) {
        const path = join(dir, f);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
      }
    }
    seed(root);
    const input = { root, mandate, version: '0.4.23', nowMs: Date.now(),
      ports: { fedKpi: () => ({ landedPerHour: 0 }), loadPerCpu: () => 0 } };
    // Execute the generated argv with the real CLI and gate, then replay that result at the synchronous spawn boundary.
    const plan = await runCeoTick({ ...input, door: null });
    if (plan.heal?.owner !== 'TRAIN-MANAGER' || plan.heal.door !== 'order') return simWorldFailure(JSON.stringify(plan.heal));
    const cli = new Command();
    const errors: string[] = [];
    let status = 0;
    registerMsgCommands(cli, {
      openStore: () => new MsgStore(join(root, 'messages.db')), callerSeat: () => mandate.from,
      registerLogSink: async () => {}, readStdin: async () => '', saveAckDigest: async () => {},
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      out: { log: () => {}, error: line => errors.push(line) }, setExitCode: code => { status = code; },
    });
    await cli.parseAsync([...plan.heal.argv], { from: 'user' });
    const stderr = errors.join('\n');
    if (status !== 2 || !stderr.includes('msg: no-act-door: TRAIN-MANAGER ')) return simWorldFailure(JSON.stringify({ status, stderr }));
    const calls: string[][] = [];
    const door = tickCalls({ budgetMs: 1000, minCallMs: 1, clock: () => 0,
      call: argv => { calls.push([...argv]); return { status, stdout: '', stderr }; } }).run;
    await runCeoTick({ ...input, door });
    const verify = verifyTick(root, mandate, input.nowMs, mandate.order_due_min);
    const lines = readFileSync(ticksPath(root, mandate), 'utf8').trim().split('\n');
    const pending = JSON.parse(lines[0]!).pendingOrders;
    if (verify.outcome !== 'ok' || lines.length !== 1 || JSON.stringify(calls) !== JSON.stringify([plan.heal.argv])
        || pending?.length !== 1 || pending[0].owner !== 'TRAIN-MANAGER' || pending[0].reason !== 'no-act-door'
        || pending[0].rc !== 2 || pending[0].body !== plan.heal.argv.at(-1))
      return simWorldFailure(JSON.stringify({ verify, pending, calls }));
    // An overload can issue several orders. A pending order must neither claim a receipt nor hide a sibling failure.
    for (const siblingRc of [0, 2]) {
      const dir = join(universeRoot, 'overload-' + siblingRc);
      seed(dir);
      const row = await runCeoTick({ ...input, root: dir,
        ports: { ...input.ports, loadPerCpu: () => 10,
          hqCauses: () => [{ cause: 'file-watch', value: 5 }, { cause: 'tests-gates', value: 3 }] },
        door: argv => argv.includes('RUN-DOCTOR')
          ? { rc: 2, out: 'msg: no-act-door: RUN-DOCTOR acts only through doors' }
          : { rc: siblingRc, out: siblingRc ? 'msg: caller identity mismatch' : '#42 posted' },
      });
      const checked = verifyTick(dir, mandate, input.nowMs, mandate.order_due_min);
      const orders = row.heal?.orders;
      if (checked.outcome !== (siblingRc ? 'fail' : 'ok') || row.pendingOrders?.length !== 1
          || row.pendingOrders[0]?.owner !== 'RUN-DOCTOR' || orders?.[0]?.failed !== 'rc 2'
          || orders[0].msgId !== undefined || (!siblingRc && orders[1]?.msgId !== 42))
        return simWorldFailure(JSON.stringify({ checked, orders, pending: row.pendingOrders }));
    }
    return { ok: true };
  },
}];
