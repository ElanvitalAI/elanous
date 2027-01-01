import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy } from '../../../loops/host-schedule-migrate.js';
import { listLaunches, loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export async function verifyHostScheduleFailure(dir: string, observe: (event: string, data: Record<string, unknown>) => void = () => {}): Promise<void> {
  const stateRoot = join(dir, 'state');
  const policy = loadHostSchedulePolicy();
  const [row] = classifyCrontab('0 0 * * * echo simulated >&2; exit 3', policy).rows;
  assert(row?.graphId, 'expected a generated graph id');
  const graphId = row.graphId;
  const file = join(dir, `${graphId}.yaml`);
  const current = candidateTriggerYaml(row, policy);
  const legacy = current.replace('fail: failed', 'fail: done');
  assert.notEqual(legacy, current);
  writeFileSync(file, legacy);
  writeFileSync(join(dir, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);

  let clock = Date.parse('2026-12-01T03:07:00Z');
  const now = () => new Date(clock);
  const cards: { owner: string; body: string }[] = [];
  const deps: TriggerTickDeps = {
    now, vars: { stateRoot, seatState: join(dir, 'seat') },
    launcher: {
      root: dir, timeouts: loadRunTimeoutPolicy(),
      start: async () => ({ pid: 1, pidStartedAt: now().toISOString() }),
      alive: () => false, stop: () => { throw new Error('unexpected stop'); },
    },
    runGraph: async () => { throw new Error('expected detached launch path'); },
    postCard: async (owner, body) => { cards.push({ owner, body }); return 'card-1'; },
    scheduleAction: async () => {},
  };
  const db = openTriggerRegistry(stateRoot);
  try {
    registerTrigger(db, { ...readTriggerDecl(file, dir), maxAttempts: 2, backoffSec: [30] }, { now: now() });
    const requested = requestFire(db, graphId, now());
    assert(requested, 'expected an admitted fire window');
    const { window } = requested;
    const why = 'failed: run: exit 3: simulated; ended at failed';
    for (const attempt of [1, 2]) {
      assert((await tickTriggers(db, deps)).some(e => e.event === 'launched'), 'expected a launch');
      const launch = listLaunches(db).find(l => l.attempt === attempt);
      assert(launch, `attempt ${attempt} has no launch row`);
      assert.deepEqual(await runLaunchChild(db, launch.runId, stateRoot, undefined, now), { status: 'failed', error: why });
      const result = listLaunches(db).find(l => l.runId === launch.runId);
      assert(result, 'expected the completed launch row');
      assert.equal(result.status, 'failed');
      assert.equal(result.error, why);
      await tickTriggers(db, deps);
      const fire = listFires(db, graphId).find(f => f.window === window);
      assert(fire, 'expected the fire window in the ledger');
      assert.equal(fire.status, attempt === 1 ? 'retry-wait' : 'exception');
      assert.equal(fire.error, `graph run failed: ${why}`);
      observe('host-schedule.failure', { attempt, launch: result.status, fire: fire.status, reason: fire.error });
      if (attempt === 1) assert.equal(cards.length, 0);
      clock += 30_000;
    }
    await tickTriggers(db, deps);
    const exceptions = cards.filter(card => card.body.startsWith('[graph-trigger exception]'));
    assert.equal(exceptions.length, 1);
    // The supervisor cannot be its own escalation target, and OP takes no GRAPH-TRIGGER mail (op-inbound-budget → loop-exception owner).
    assert(cards.every(card => card.owner === 'TC'), `every card goes to the loop-exception owner: ${cards.map(c => c.owner).join(',')}`);
    const [exception] = exceptions;
    assert(exception, 'expected the escalation card');
    assert.equal(exception.owner, 'TC');
    assert(exception.body.includes(`failed 2/2 attempts: graph run failed: ${why}`));
    const card = listFires(db, graphId)[0]?.card;
    assert.equal(card, 'card-1');
    observe('host-schedule.exception', { owner: exception.owner, card });
    assert.equal(existsSync(join(stateRoot, 'loops', 'host-schedule', `${graphId}.stamp`)), false);
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-SCHEDULE-FAIL-VISIBLE',
  title: 'A deployed host schedule fails, retries, and escalates once',
  async run({ universeRoot, recorder }) {
    try {
      await verifyHostScheduleFailure(universeRoot, (event, data) => recorder.event(event, data));
      return { ok: true };
    } catch (error) {
      const diff = error instanceof Error ? error.message : String(error);
      recorder.event('host-schedule.regression', { diff });
      return { ok: false, diff };
    }
  },
}];
