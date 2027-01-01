// 칸: FU-RECOVERY-CE21BFBFFE31FA03E14F-5939 · SCENE-AUTHOR-7187B110A6A98E30DA9D5B26
// The recorded dispatch event goes through the real verdict entry; a separate desk tick tests the no-repair action.
import { join } from 'node:path';
import { dispatchOnce, submit, pregateKpiRow } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-CE21BFBFFE31FA03E14F-5939-PROOF',
  title: 'A held capacity verdict does not create a repair',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const root = join(ctx.universeRoot, 'event');
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start).job;
    const why = 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231850-928b91e4 busy (2 slots)';
    const dispatch = { waiting: [{ key: job.key, kind: 'pregate-light', lane: 'pregate', why }] };
    // source: src/kit/gate-desk/verdict-wait.test.ts (verdict policy fixture)
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const at = (minutes: number) => new Date(start + minutes * 60000);
    const first = lookAtVerdicts([job], dispatch, lanes, null, policy, at(20));
    const afterFirst = first.steps[0] && lookAtVerdicts([job], dispatch, lanes, withAct(first.row, first.steps[0]), policy, at(50));
    const second = afterFirst && lookAtVerdicts([job], dispatch, lanes, afterFirst.row, policy, at(50));
    const afterSecond = second?.steps[0] && lookAtVerdicts([job], dispatch, lanes, withAct(second.row, second.steps[0]), policy, at(80));
    const third = afterSecond && lookAtVerdicts([job], dispatch, lanes, afterSecond.row, policy, at(80));
    const notice = third && serverWait(third.row, third.steps, at(80));

    // Exercise the current dispatcher with the same physical state, rather than inventing its current wording.
    const physical = liveDeskStore(join(ctx.universeRoot, 'physical'));
    const cheap = submit(physical, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '3', head: 'c'.repeat(40), main: 'd'.repeat(40) } }, start).job;
    physical.write({ ...cheap, status: 'running', host: 'cheap', startedAt: new Date(start).toISOString(), runner: { host: 'sim', pid: null } });
    const held = submit(physical, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '4', head: 'e'.repeat(40), main: 'f'.repeat(40), avoid_hosts: 'avoid', head_move_not_measured: '1' } }, start).job;
    const realDispatch = dispatchOnce(physical, kinds, {
      nowMs: +at(20), runnerHost: 'hq', alive: () => true, kill: () => {},
      launch: () => { throw new Error('held check must not launch'); },
      room: () => [
        { host: 'avoid', free: 2, slotCap: 2 }, { host: 'cheap', free: 2, slotCap: 2 },
        { host: 'draining', free: 2, slotCap: 2 }, { host: 'spot-gcp-12231850-928b91e4', free: 0, slotCap: 2 },
      ],
      spotSignal: host => host === 'draining' ? 'interrupt' : undefined, registryHosts: () => new Set(['avoid', 'cheap', 'draining', 'spot-gcp-12231850-928b91e4']),
    });
    const physicalWaiting = realDispatch.waiting?.find(w => w.key === held.key);
    const physicalVerdict = lookAtVerdicts(physical.open(), realDispatch, lanes, null, policy, at(20));

    const tickRoot = join(ctx.universeRoot, 'tick');
    const tickStore = liveDeskStore(tickRoot);
    submit(tickStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40) } }, start);
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = tickRoot;
    process.env.RESOURCE_FACTS_LEDGER = join(tickRoot, 'resources.jsonl');
    try {
      const said: string[] = [];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), tellServers: body => { said.push(body); return true; }, pregateKpi: () => pregateKpiRow([], [], start), boundary: { room: () => [], laneCap: () => 0, launch: () => { throw new Error('no room'); } } });
      const run = async (minutes: number) => (await tick({ stateRoot: tickRoot, nowMs: +at(minutes) })).summary as any;
      const tickFirst = await run(20), tickSecond = await run(50), tickThird = await run(80), repeat = await run(81);
      const recorded = failures(tickRoot);
      const checks = [
        ['recorded event is a capacity wait', first.steps[0]?.code === 'no lane room' && first.steps[0]?.way === 'gate-room-request' && first.steps[0]?.why === 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231850-928b91e4 busy (2 slots) (pregate:overloaded=3)'],
        ['real dispatch observes the same host state', physicalWaiting?.why === 'avoid: avoided, cheap: cheap check running, draining: spot draining, spot-gcp-12231850-928b91e4: room-0 (available 0, need 1)' && physicalWaiting.code === 'no lane room' && physicalVerdict.steps[0]?.code === 'no lane room' && physicalVerdict.steps[0]?.way === 'gate-room-request' && physical.read(held.key)?.status === 'queued'],
        ['recheck precedes repair', second?.steps[0]?.code === 'no lane room' && second.steps[0]?.way === 'closed-hosts-recheck' && third?.steps[0]?.code === 'no lane room' && third.steps[0]?.way === 'repair'],
        ['capacity wait produces one server notification', notice?.line === '1 checks wait for a server since 2026-12-23T12:00Z (80 min): avoided, room-0, cheap check running, spot draining, spot-gcp-12231850-928b91e4 busy (2 slots) (pregate:overloaded=3)'],
        ['real desk records no failure and says the wait only once', tickThird.verdict.results[0]?.way === 'repair' && tickThird.verdict.results[0]?.ok === true && said.length === 1 && recorded.length === 0 && repeat.verdict.results.length === 0],
      ] as const;
      ctx.recorder.event('held-verdict', { checks, physicalWaiting, physicalVerdict, first: first.steps, second: second?.steps, third: third?.steps, notice, tick: [tickFirst.verdict, tickSecond.verdict, tickThird.verdict, repeat.verdict], said, failures: recorded });
      const failed = checks.find(([, ok]) => !ok);
      return failed ? simWorldFailure(failed[0], JSON.stringify({ physicalWaiting, physicalVerdict, first, second, third, notice, tickFirst: tickFirst.verdict, tickSecond: tickSecond.verdict, tickThird: tickThird.verdict, repeat: repeat.verdict, said, recorded })) : { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
