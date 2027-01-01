import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { gateRoomRequestLever, hostsRecheckLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61023-PROOF',
  title: 'Capacity waits preserve diagnostics and request room first',
  async run(ctx) {
    const now = new Date('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => +now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, +now - 1200000);
    const report = dispatchOnce(store, kinds, { nowMs: +now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => { throw new Error('no room to launch'); }, room: () => [{ host: 'full-host', free: 0, tags: [] }], registryHosts: () => new Set(['full-host']) });
    const jobs = store.open()!;
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const why = 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
    const reported = { waiting: [{ key: jobs[0]!.key, kind: 'pregate-light', lane: 'pregate', why }] };
    const first = lookAtVerdicts(jobs, reported, lanes, null, p, now);
    assert.equal(first.steps[0]?.way, 'gate-room-request'); // W4: reported composite must fail without the classifier
    assert.equal(first.steps[0]?.code, 'no lane room');
    assert.equal(verdictHolds(jobs, report, lanes)?.[0]?.code, 'no lane room');
    assert.equal(first.steps[0]?.why, 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots) (pregate:overloaded=3)');
    const changed = { waiting: [{ ...reported.waiting[0]!, why: 'new-host busy (2 slots), spot draining, room-0, avoided' }] };
    const later = new Date(+now + 1800000);
    const judged = lookAtVerdicts(jobs, changed, lanes, withAct(first.row, first.steps[0]!), p, later);
    assert.equal(judged.undo.length, 1);
    const second = lookAtVerdicts(jobs, changed, lanes, judged.row, p, later);
    const request = gateRoomRequestLever({ scaleTick: () => ({ requested: [{ lane: 'pregate', slots: 2 }], pending: 1 }) });
    const recheck = hostsRecheckLever({ fire: () => ({ ok: true, line: 'queued' }) });
    const rx = { id: 'verdict:no lane room' } as Parameters<typeof request>[0];
    assert.deepEqual([first.steps[0]?.way, second.steps[0]?.way, request(rx, now), recheck(rx, later)], ['gate-room-request', 'closed-hosts-recheck', { ok: true, why: 'room requested from GUARDIAN: pregate +2 (capacity ledger · pending 1)' }, { ok: true, why: 'host-readiness re-fired: queued' }]);
    assert.equal(second.steps[0]?.code, 'no lane room');
    const land = 'land hold on #55990: its check waits in its place';
    const nonCapacity = (why: string, code?: string) => lookAtVerdicts(jobs, { waiting: [{ ...reported.waiting[0]!, why, ...(code ? { code } : {}) }] }, lanes, null, p, now);
    assert.deepEqual([lookAtVerdicts(jobs, null, lanes, null, p, now).row.held, nonCapacity(land).steps, nonCapacity('unexpected error, room-0').steps[0]?.way, nonCapacity('room-0, avoided', 'placement rejected candidates').steps[0]?.way], [null, [], 'repair', 'repair']);
    // Execute the same focused assertion against an isolated copy of the real classifier, before and after its single-line cut.
    const source = readFileSync(resolve('src/kit/gate-desk/verdict-wait.ts'), 'utf8');
    const fixed = "w.why === 'no room hosts' || capacity ? 'no lane room' : avoided ? 'avoided' : w.why";
    const cut = "w.why === 'no room hosts' ? 'no lane room' : avoided ? 'avoided' : w.why";
    assert.equal(source.split(fixed).length, 2, 'the production fix must occur exactly once');
    const rebased = source.replace("'./index.js'", JSON.stringify(resolve('src/kit/gate-desk/index.ts')))
      .replace("'../flow-step/index.js'", JSON.stringify(resolve('src/kit/flow-step/index.ts')));
    const runVariant = (name: string, body: string) => {
      const module = join(ctx.universeRoot, `${name}.ts`), test = join(ctx.universeRoot, `${name}.test.ts`);
      writeFileSync(module, body);
      writeFileSync(test, `import { expect, test } from 'bun:test';\nimport { lookAtVerdicts } from ${JSON.stringify(module)};\ntest('reported composite requests room', () => {\nconst jobs = [{ key: 'held', kind: 'pregate-light', status: 'queued', submittedAt: '2026-12-23T11:40:00.000Z', params: {} }];\nconst dispatch = { waiting: [{ key: 'held', kind: 'pregate-light', why: 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)' }] };\nconst p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };\nexpect(lookAtVerdicts(jobs, dispatch, [], null, p, new Date('2026-12-23T12:00:00Z')).steps[0]?.way).toBe('gate-room-request');\n});\n`);
      const result = spawnSync(process.execPath, ['test', test], { encoding: 'utf8', timeout: 30000 });
      return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
    };
    const repaired = runVariant('repaired', rebased);
    const removed = runVariant('removed', rebased.replace(fixed, cut));
    assert.deepEqual([repaired.status, /1 pass/.test(repaired.output), removed.status, /1 fail/.test(removed.output), /gate-room-request/.test(removed.output), /repair/.test(removed.output)], [0, true, 1, true, true, true]);
    // The current main already recognizes room-0, but incorrectly accepts unrelated errors.
    const broad = rebased.replace('|| capacity ?', "|| /(?:^|,)\\s*room-0\\s*(?:,|$)/.test(w.why) ?");
    assert.notEqual(broad, rebased);
    const boundaryModule = join(ctx.universeRoot, 'broad.ts'), boundaryTest = join(ctx.universeRoot, 'broad.test.ts');
    writeFileSync(boundaryModule, broad);
    writeFileSync(boundaryTest, `import { expect, test } from 'bun:test';\nimport { lookAtVerdicts } from ${JSON.stringify(boundaryModule)};\ntest('unrelated errors stay repair', () => {\nconst jobs = [{ key: 'held', status: 'queued', submittedAt: '2026-12-23T11:40:00.000Z', params: {} }];\nconst dispatch = { waiting: [{ key: 'held', why: 'unexpected error, room-0' }] };\nconst p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };\nexpect(lookAtVerdicts(jobs, dispatch, [], null, p, new Date('2026-12-23T12:00:00Z')).steps[0]?.way).toBe('repair');\n});\n`);
    const broadResult = spawnSync(process.execPath, ['test', boundaryTest], { encoding: 'utf8', timeout: 30000 });
    assert.equal(broadResult.status, 1);
    assert.match(`${broadResult.stdout ?? ''}${broadResult.stderr ?? ''}`, /1 fail/);
    ctx.recorder.event('capacity-wait', { dispatcher: report.waiting, first: first.steps, second: second.steps, mutation: { repaired: repaired.status, removed: removed.status, broad: broadResult.status } });
    return { ok: true };
  },
}];
