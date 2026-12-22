import { Command } from 'commander';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, tickCalls, ticksPath, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// 12-20 14:2x the op-ceo-tick judge failed `door order rc 2`. The tick row is not on this host.
// The class that produces that exact why is an order door whose mail gate returns rc 2. #48993
// keeps a no-act-door refusal on the row (verify ok). This scene runs that real gate, then the
// same result through the live tick with the repair on (GREEN) and off (RED: door order rc 2).
// A different rc 2 stays RED with the repair on — it is not a successful handoff.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-CEO-TICK-DOOR-ORDER-RC2',
  title: 'CEO order no-act-door rc 2 verifies; the pre-repair path still fails door order rc 2',
  async run({ universeRoot }) {
    const mandate = loadMandate();
    const nowMs = Date.now();
    function seed(dir: string) {
      const reports = Object.values(mandate.inputs.elan_reports!.elans!).map(f => join('loop-agents', f));
      for (const f of [...reports, ...mandate.inputs.guardian_diagnosis!.files!]) {
        const path = join(dir, f);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
      }
    }
    const planRoot = join(universeRoot, 'plan');
    seed(planRoot);
    // Plan from the persisted repaired history: a dry-run history has different escalation evidence.
    const onRoot = join(universeRoot, 'repair-on');
    if (existsSync(ticksPath(onRoot, mandate))) {
      mkdirSync(dirname(ticksPath(planRoot, mandate)), { recursive: true });
      copyFileSync(ticksPath(onRoot, mandate), ticksPath(planRoot, mandate));
    }
    const input = { mandate, version: '0.4.23', nowMs, ports: { fedKpi: () => ({ landedPerHour: 0 }), loadPerCpu: () => mandate.hq_overload.load_per_cpu + 1,
      hqCauses: () => [{ cause: 'tests-gates', value: 450 }] } };
    const plan = await runCeoTick({ ...input, root: planRoot, door: null });
    if (plan.heal?.door !== 'order' || !plan.heal.owner || plan.heal.argv.length === 0) return simWorldFailure(JSON.stringify(plan.heal));
    const owner = plan.heal.owner;
    const cli = new Command();
    const errors: string[] = [];
    let status = 0;
    registerMsgCommands(cli, {
      openStore: () => new MsgStore(join(planRoot, 'messages.db')), callerSeat: () => mandate.from,
      registerLogSink: async () => {}, readStdin: async () => '', saveAckDigest: async () => {},
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      out: { log: () => {}, error: line => errors.push(line) }, setExitCode: code => { status = code; },
    });
    await cli.parseAsync([...plan.heal.argv], { from: 'user' });
    const stderr = errors.join('\n');
    if (status !== 2 || !stderr.includes(`msg: no-act-door: ${owner} `)) return simWorldFailure(JSON.stringify({ status, stderr, owner }));
    const door = tickCalls({ budgetMs: 1000, minCallMs: 1, clock: () => 0,
      call: () => ({ status, stdout: '', stderr }) }).run;
    seed(onRoot);
    await runCeoTick({ ...input, root: onRoot, door });
    const on = verifyTick(onRoot, mandate, nowMs, mandate.order_due_min);
    const pending = JSON.parse(readFileSync(ticksPath(onRoot, mandate), 'utf8').trim().split('\n').at(-1)!).pendingOrders;
    if (on.outcome !== 'ok' || pending?.[0]?.reason !== 'no-act-door' || pending[0].rc !== 2 || pending[0].owner !== owner)
      return simWorldFailure(JSON.stringify({ on, pending }));
    const offRoot = join(universeRoot, 'repair-off');
    seed(offRoot);
    await runCeoTick({ ...input, root: offRoot, door, rawOrderDoor: true });
    const off = verifyTick(offRoot, mandate, nowMs, mandate.order_due_min);
    if (off.outcome !== 'fail' || off.why !== 'door order rc 2') return simWorldFailure(JSON.stringify(off));
    const otherRoot = join(universeRoot, 'other-rc2');
    seed(otherRoot);
    await runCeoTick({ ...input, root: otherRoot, door: () => ({ rc: 2, out: 'msg: caller identity mismatch' }) });
    const other = verifyTick(otherRoot, mandate, nowMs, mandate.order_due_min);
    if (other.outcome !== 'fail' || other.why !== 'door order rc 2') return simWorldFailure(JSON.stringify(other));
    return { ok: true };
  },
}];
