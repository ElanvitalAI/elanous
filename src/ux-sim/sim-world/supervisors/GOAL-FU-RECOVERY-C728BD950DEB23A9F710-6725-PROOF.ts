import { join } from 'node:path';
import { fileDeskStore, pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C728BD950DEB23A9F710-6725-PROOF',
  title: 'Busy draining servers are capacity waits, not broken verdicts',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(ctx.universeRoot, 'input'), () => start);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start).job;
    // source: src/kit/gate-desk/verdict-wait.test.ts
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const why = 'room-0, spot draining, spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
    const now = new Date(start + 3600000);
    const inspect = (reason: string) => lookAtVerdicts([job], { waiting: [{ key: job.key, kind: job.kind, why: reason }] }, [], null, policy, now);
    const seen = inspect(why), broken = inspect('room-0, database corrupted');
    const unread = lookAtVerdicts([job], null, [], null, policy, now);
    ctx.recorder.event('reported-hold', { why, verdict: seen, broken, unread });
    if (seen.row.held?.['no lane room'] !== 1 || seen.steps[0]?.code !== 'no lane room' || seen.steps[0]?.way !== 'gate-room-request' || seen.steps[0]?.why !== why || broken.steps[0]?.code !== 'room-0, database corrupted' || broken.steps[0]?.way !== 'repair' || unread.row.held !== null || unread.steps.length !== 0)
      return { ok: false, reason: 'reported capacity hold or unread/broken classification mismatch', diff: JSON.stringify({ seen, broken, unread }) };

    // source: src/kit/gate-desk/verdict-wait.test.ts — observe each settled recovery step.
    const dispatch = { waiting: [{ key: job.key, kind: job.kind, why }] };
    const at90 = new Date(start + 90 * 60000), at120 = new Date(start + 120 * 60000);
    const settledFirst = lookAtVerdicts([job], dispatch, [], withAct(seen.row, seen.steps[0]!), policy, at90);
    const recheck = lookAtVerdicts([job], dispatch, [], settledFirst.row, policy, at90);
    const settledSecond = lookAtVerdicts([job], dispatch, [], withAct(recheck.row, recheck.steps[0]!), policy, at120);
    const last = lookAtVerdicts([job], dispatch, [], settledSecond.row, policy, at120);
    const notice = serverWait(last.row, last.steps, at120);
    const repeated = serverWait(withAct(last.row, last.steps[0]!), last.steps, at120);
    ctx.recorder.event('reported-recovery', { settledFirst, recheck, settledSecond, last, notice, repeated });
    if (settledFirst.undo.length !== 1 || recheck.steps[0]?.way !== 'closed-hosts-recheck' || recheck.steps[0]?.code !== 'no lane room' || recheck.steps[0]?.why !== why || settledSecond.undo.length !== 1 || last.steps[0]?.way !== 'repair' || last.steps[0]?.code !== 'no lane room' || notice?.key !== 'checks-wait-for-a-server:2026-12-23T12:00' || notice?.line !== `1 checks wait for a server since 2026-12-23T12:00Z (120 min): ${why}` || repeated !== null)
      return { ok: false, reason: 'reported recovery sequence or notification mismatch', diff: JSON.stringify({ settledFirst, recheck, settledSecond, last, notice, repeated }) };

    const root = join(ctx.universeRoot, 'desk');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      submit(liveDeskStore(root), kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40) } }, start);
      const messages: string[] = [];
      let available = false;
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: (line, key) => { if (!available) return false; messages.push(`${key} | ${line}`); return true; }, boundary: { room: () => [], laneCap: () => null, launch: () => { throw new Error('no server can launch'); } } });
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60000 })).summary as any;
      await run(0);
      const first = await run(20), second = await run(50), failed = await run(80);
      available = true;
      const retry = await run(81), repeat = await run(802);
      const recorded = failures(root);
      ctx.recorder.event('desk-recovery', { first: first.verdict, second: second.verdict, failed: failed.verdict, retry: retry.verdict, repeat: repeat.verdict, messages, recorded });
      if (first.verdict.steps[0]?.code !== 'no lane room' || first.verdict.results[0]?.way !== 'gate-room-request' || second.verdict.results[0]?.way !== 'closed-hosts-recheck' || failed.verdict.results[0]?.ok !== false || retry.verdict.results[0]?.way !== 'repair' || retry.verdict.results[0]?.ok !== true || messages.length !== 1 || !messages[0]?.includes('1 checks wait for a server since 2026-12-23T12:00Z (81 min)') || recorded.length !== 0)
        return { ok: false, reason: 'capacity wait notification, retry or failure inbox mismatch', diff: JSON.stringify({ first: first.verdict, second: second.verdict, failed: failed.verdict, retry: retry.verdict, repeat: repeat.verdict, messages, recorded }) };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];