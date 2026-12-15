import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GATE-DESK-DISPATCH-CADENCE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Gate Desk dispatch deadline, bounded restart and incident owner come from policy',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const policy = parse(readFileSync(join(repo, 'graphs/release/gate-desk-dispatch-cadence.yaml'), 'utf8'));
    const decl = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
    if (typeof policy.stallMinutes !== 'number' || policy.maxRestarts !== 1 || !policy.owner?.trim()
      || decl.goalDeadlineMin !== policy.stallMinutes || decl.maxAttempts !== 1 + policy.maxRestarts || decl.owner !== policy.owner)
      return { ok: false, diff: JSON.stringify({ policy: { stallMinutes: policy.stallMinutes, maxRestarts: policy.maxRestarts, owner: policy.owner }, decl: { goalDeadlineMin: decl.goalDeadlineMin, maxAttempts: decl.maxAttempts, owner: decl.owner } }), reason: 'Gate Desk declaration did not adopt the YAML policy' };
    let clock = Date.UTC(2026, 11, 12);
    const advance = (ms: number) => { clock += ms; };
    const deadlineMs = policy.stallMinutes * 60_000;
    for (const mode of ['stalled', 'healthy', 'recovered'] as const) {
      const stateRoot = join(ctx.universeRoot, mode);
      const db = openTriggerRegistry(stateRoot);
      try {
        // Drive only the requested window. Ordinary condition-based fires use independent windows.
        const { condition: _condition, ...manual } = decl;
        const row = registerTrigger(db, manual, { now: new Date(clock), packageRoot: repo }).row;
        const goalPath = decl.goal.path.replace('{stateRoot}', stateRoot);
        mkdirSync(dirname(goalPath), { recursive: true });
        writeFileSync(goalPath, '{}');
        utimesSync(goalPath, new Date(clock - 60_000), new Date(clock - 60_000));
        const cards: Array<{ owner: string; body: string }> = [];
        let runs = 0;
        let launched = 0;
        const room = [{ host: 'cadence-sim', free: 1 }];
        if (mode === 'recovered') {
          const queued = submit(liveDeskStore(stateRoot), loadJobKinds(), {
            kind: 'land-run', by: 'SIM', params: { pr: '1', head: 'a'.repeat(40), n: '1', retry: '0' },
          }, clock);
          ctx.recorder.event('gate-desk.queued-with-room', { queued, room, launched });
        }
        const tick = () => tickTriggers(db, {
          now: () => new Date(clock), vars: { stateRoot, seatState: stateRoot },
          runGraph: async (_row, _input, runId) => {
            runs++;
            // r1 core: the desk's own dispatch pass writes last-dispatch.json · only room, launch and the clock are simulated.
            if (mode === 'healthy' || (mode === 'recovered' && runs === 2)) {
              const report = liveDispatch(stateRoot, clock, { room: () => room, launch: () => process.pid });
              launched += report.launched.length;
            }
            return { status: 'done', runId };
          },
          postCard: async (owner, body) => { cards.push({ owner, body }); return 'incident'; },
          scheduleAction: async () => {},
        }, { only: row.graphId });
        requestFire(db, row.graphId, new Date(clock));
        await tick();
        advance(deadlineMs - 1);
        const before = await tick();
        advance(1);
        const expectedIncident = `goal not met by deadline ${new Date(clock).toISOString()} (owner ${policy.owner})`;
        const expired = await tick();
        const retried = expired.some(event => event.event === 'retry-scheduled' && event.detail?.includes(expectedIncident));
        advance(row.backoffSec[0]! * 1000);
        await tick();
        advance(deadlineMs);
        const final = await tick();
        const last = await tick();
        const retries = [...before, ...expired, ...final, ...last].filter(event => event.event === 'retry-scheduled').length;
        // The stamp the test seeded is `{}` · a dispatch report in its place means the handler, not the test, refreshed it.
        const stamp = JSON.parse(readFileSync(goalPath, 'utf8')) as { launched?: unknown };
        const stamped = Array.isArray(stamp.launched);
        ctx.recorder.event('gate-desk.cadence', { mode, runs, launched, retries, stamped, before, expired, final, cards });
        const passed = mode === 'healthy'
          ? runs === 1 && stamped && retries === 0 && cards.length === 0 && before.some(event => event.event === 'done')
          : mode === 'recovered'
            ? retried && retries === 1 && stamped && runs === 2 && launched === 1 && cards.length === 0
            : before.some(event => event.event === 'goal-pending')
            && retried && !stamped
            && runs === 2 && cards.length === 1 && cards[0]?.owner === policy.owner
            && cards[0].body.includes('goal not met by deadline');
        if (row.stage !== 'live' || !passed) return { ok: false, diff: JSON.stringify({ mode, stage: row.stage, runs, launched, retried, retries, stamped, cards: cards.map(card => card.owner) }), reason: `Unexpected Gate Desk cadence in ${mode} case` };
      } finally {
        db.close();
      }
    }
    return { ok: true };
  },
}];
