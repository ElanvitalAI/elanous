
import assert from 'node:assert/strict';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-8F4A2879342C59089FFB6DFD-REST-REMAINING',
  title: 'Synthetic pending update events produce measured wait, completion, and failure evidence',
  async run(ctx) {
    const { simWorldScenarios: pendingScenarios } = await import('./ELS-UPDATE-PENDING-NOT-FIRED.js');
    const scene = pendingScenarios.find(item => item.id === 'ELS-UPDATE-PENDING-NOT-FIRED');
    assert.ok(scene, 'real supervisor scene must be present');
    const original = pendingScenarios.find(scene => scene.id === 'ELS-UPDATE-PENDING-NOT-FIRED');
    assert.ok(original, 'real supervisor scene must exist');
    const scenario = original;
    assert.ok(scenario, 'original supervisor scenario must exist');
    const observed = new Map<string, Readonly<Record<string, unknown>>[]>();
    const events: Array<{ kind: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
    const recorder = new Proxy(ctx.recorder, {
      get(target, property) {
        if (property === 'event') return (kind: string, data: Readonly<Record<string, unknown>> = {}) => {
          const rows = observed.get(kind) ?? [];
          rows.push(data);
          observed.set(kind, rows);
          events.push({ kind, data });
          target.event(kind, data);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as SimWorldRecorder;
    const result = await original.run({ ...ctx, recorder });
    assert.deepEqual(result, { ok: true }, 'an empty or failed outcome is not measured success');
    assert.equal(result.ok, true, 'supervisor must return a valid successful result');
    assert.equal(result.ok, true, 'supervisor must return a valid success');
    assert.equal(observed.get('pending.first-tick')?.length, 1);
    const waits = observed.get('pending.wait');
    assert.equal(waits?.length, 1);
    assert.equal(waits[0]?.pending, 'yes');
    assert.equal(waits[0]?.runs, 1);
    assert.match(String(waits[0]?.reason), /^waiting: [^\r\n]*human demo[^\r\n]*$/);
    assert.deepEqual(observed.get('pending.completed'), [{ pending: 'no', desired: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', migrated: ['TR1'], runs: 2 }]);
    const failures = observed.get('pending.failure');
    assert.equal(failures?.length, 1);
    assert.equal(failures[0]?.rc, 1);
    assert.match(String(failures[0]?.mail), /install-failed/);
    assert.match(String(failures[0]?.mail), /2026-12-22T16:13:00\.000Z/);
    assert.equal(typeof failures[0]?.run, 'string');
    assert.notEqual(failures[0]?.run, '');
    const one = (kind: string) => {
      const matches = events.filter(event => event.kind === kind);
      assert.equal(matches.length, 1, `expected exactly one ${kind}`);
      assert.ok(matches[0]!.data, `missing ${kind} data`);
      return matches[0]!.data!;
    };
    const only = (kind: string) => {
      const matches = events.filter(event => event.kind === kind);
      assert.equal(matches.length, 1, `expected one ${kind} observation`);
      assert.ok(matches[0]!.data, `missing ${kind} data`);
      return matches[0]!.data!;
    };
    const wait = only('pending.wait');
    assert.equal(wait.pending, 'yes');
    assert.equal(wait.runs, 1);
    assert.match(String(wait.reason), /^waiting: [^\r\n]*human demo[^\r\n]*$/);
    const waiting = one('pending.wait');
    assert.equal(waiting.pending, 'yes');
    assert.equal(waiting.runs, 1);
    assert.match(String(waiting.reason), /^waiting: [^\r\n]*human demo[^\r\n]*$/);
    const completed = one('pending.completed');
    assert.equal(completed.pending, 'no');
    assert.equal(completed.desired, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    assert.deepEqual(completed.migrated, ['TR1']);
    assert.equal(completed.runs, 2);
    {
    const failure = only('pending.failure');
    assert.equal(failure.rc, 1);
    assert.equal(typeof failure.run, 'string');
    assert.ok(failure.run);
    assert.equal(typeof failure.mail, 'string');
    assert.match(failure.mail as string, /^\[graph-trigger exception\]/);
    assert.match(failure.mail as string, /2026-12-22T16:13:00\.000Z/);
    assert.match(failure.mail as string, /install-failed/);
    }
    const failure = one('pending.failure');
    assert.equal(failure.rc, 1);
    assert.equal(typeof failure.run, 'string');
    assert.ok((failure.run as string).length > 0);
    assert.match(String(failure.mail), /install-failed/);
    assert.match(String(failure.mail), /2026-12-22T16:13:00\.000Z/);
    ctx.recorder.event('remaining.measured', { wait: 1, completed: 1, failure: 1 });
    ctx.recorder.event('remaining.measured', { wait: 'yes', completed: 'no', failureRc: 1 });
    return { ok: true };
  },
}];
