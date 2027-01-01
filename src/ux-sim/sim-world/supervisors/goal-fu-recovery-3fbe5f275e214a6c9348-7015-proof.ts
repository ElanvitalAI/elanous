import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { heldWaitsWhy, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { FlowRow } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LAND_HOLD = 'land hold on #55990: its check waits in its place';
const policy = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-3FBE5F275E214A6C9348-7015-PROOF',
  title: 'Keep land hold on #55990 visible while its check waits',
  async run(ctx) {
    const now = new Date('2026-12-23T12:00:00Z');
    const eventFile = join(ctx.universeRoot, 'gate-verdict-events.json');
    const synthetic = {
      job: {
        schema: 1, key: 'held-55990', kind: 'pregate-light', by: 'land-graph-rehome',
        params: { pr: '55990' }, status: 'queued', attempt: 1,
        submittedAt: '2026-12-23T11:00:00Z', queuedAt: '2026-12-23T11:00:00Z', updatedAt: '2026-12-23T11:00:00Z',
      } satisfies Job,
      landHold: { pr: 55990 },
    };
    writeFileSync(eventFile, JSON.stringify(synthetic));
    const event = JSON.parse(readFileSync(eventFile, 'utf8')) as typeof synthetic;
    const why = heldWaitsWhy(event.job, loadJobKinds(), new Set([event.landHold.pr]));
    if (why !== LAND_HOLD) return simWorldFailure(String(why), `expected literal ${LAND_HOLD}`);

    const jobs = [event.job];
    const dispatch = { waiting: [{ key: event.job.key, kind: event.job.kind, why }] };
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const observed: Array<{ held: unknown; steps: unknown }> = [];
    let row: FlowRow | null = null;
    for (let i = 0; i < 4; i++) {
      const seen = lookAtVerdicts(jobs, dispatch, lanes, row, policy, new Date(+now + i * 60 * 60_000));
      observed.push({ held: seen.row.held, steps: seen.steps });
      if (JSON.stringify(seen.row.held) !== JSON.stringify({ [LAND_HOLD]: 1 }) || seen.steps.length !== 0)
        return simWorldFailure(JSON.stringify(seen), 'the land hold must stay held with no repair step');
      row = seen.row;
    }

    const concurrent = await Promise.all([
      Promise.resolve(lookAtVerdicts(jobs, dispatch, lanes, null, policy, now)),
      Promise.resolve(lookAtVerdicts(jobs, dispatch, lanes, null, policy, now)),
    ]);
    if (concurrent.some(seen => JSON.stringify(seen.row.held) !== JSON.stringify({ [LAND_HOLD]: 1 }) || seen.steps.length !== 0))
      return simWorldFailure(JSON.stringify(concurrent), 'concurrent reads changed the held verdict');

    const capacity: Job = { ...event.job, key: 'capacity', params: { pr: '55991' } };
    const mixed = lookAtVerdicts([...jobs, capacity], { waiting: [...dispatch.waiting, { key: capacity.key, kind: capacity.kind, why: 'lane cap' }] }, lanes, row, policy, now);
    const unread = lookAtVerdicts(jobs, { waiting: [] }, lanes, row, policy, now);
    const unknown = lookAtVerdicts(jobs, { waiting: [{ ...dispatch.waiting[0]!, why: 'land hold on #55990: unexpected error' }] }, lanes, null, policy, now);
    if (mixed.steps.length !== 1 || mixed.steps[0]?.way !== 'gate-room-request' || unread.row.held !== null || unread.steps.length !== 0 || unknown.steps[0]?.way !== 'repair')
      return simWorldFailure(JSON.stringify({ mixed: mixed.steps, unread: unread.row.held, unknown: unknown.steps }), 'empty, capacity and unknown paths changed');

    const source = readFileSync(resolve('src/kit/gate-desk/verdict-wait.ts'), 'utf8');
    const fixed = "code => /^land hold on #\\d+: its check waits in its place$/.test(code) ? null";
    const disabled = "code => /^land hold on #\\d+: its check waits in its place$/.test(code) ? ['repair']";
    if (source.split(fixed).length !== 2) return simWorldFailure('the landed land-hold branch was not found exactly once', 'mutation setup');
    const testBody = (module: string) => `import { expect, test } from 'bun:test';\nimport { lookAtVerdicts } from ${JSON.stringify(module)};\ntest('land hold remains waiting', () => {\n  const jobs = [{ key: 'held-55990', kind: 'pregate-light', status: 'queued', submittedAt: '2026-12-23T11:00:00Z', params: { pr: '55990' } }];\n  const dispatch = { waiting: [{ key: 'held-55990', kind: 'pregate-light', why: ${JSON.stringify(LAND_HOLD)} }] };\n  const p = ${JSON.stringify(policy)};\n  expect(lookAtVerdicts(jobs, dispatch, [], null, p, new Date('2026-12-23T12:00:00Z')).steps).toEqual([]);\n});\n`;
    const runVariant = (name: string, body: string) => {
      const module = join(ctx.universeRoot, `${name}.ts`);
      const test = join(ctx.universeRoot, `${name}.test.ts`);
      writeFileSync(module, body);
      writeFileSync(test, testBody(module));
      const result = spawnSync(process.execPath, ['test', test], { encoding: 'utf8', timeout: 30_000 });
      return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
    };
    const rebased = source.replace("'./index.js'", JSON.stringify(resolve('src/kit/gate-desk/index.ts')))
      .replace("'../flow-step/index.js'", JSON.stringify(resolve('src/kit/flow-step/index.ts')));
    const repaired = runVariant('repaired-land-hold', rebased);
    const removed = runVariant('disabled-land-hold', rebased.replace(fixed, disabled));
    if (repaired.status !== 0 || !/1 pass/.test(repaired.output) || removed.status !== 1 || !/1 fail/.test(removed.output))
      return simWorldFailure(JSON.stringify({ repaired, removed }), 'the disabling mutation did not turn the literal expectation red');

    ctx.recorder.event('land-hold-verdict', { literal: LAND_HOLD, repeated: observed, concurrent: concurrent.map(seen => seen.steps), mutation: { repaired: repaired.status, disabled: removed.status } });
    ctx.recorder.event('other-paths', { capacity: mixed.steps, unread: unread.row.held, unknown: unknown.steps });
    return { ok: true };
  },
}];