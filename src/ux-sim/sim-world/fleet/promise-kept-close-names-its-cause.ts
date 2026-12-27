// PROMISE-KEPT-CLOSE-NAMES-ITS-CAUSE — The code does what CLOSE-NAMES-ITS-CAUSE promised.
import { UNNAMED_RETRY_CAUSE, loadFleetConductorPolicy, nodeAutopsy, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as closeNamesScenarios } from './close-names-its-cause.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CLOSE-NAMES-ITS-CAUSE',
  title: 'The code does what CLOSE-NAMES-ITS-CAUSE promised',
  async run(ctx) {
    // E1: Everything that fleet/CLOSE-NAMES-ITS-CAUSE checks today still holds.
    const baseline = await closeNamesScenarios[0]!.run(ctx);
    if (!baseline.ok) return baseline;

    const policy = loadFleetConductorPolicy();
    const predefined = new Set([
      ...policy.autopsy.classes.map(c => c.cls),
      'cause-unnamed',
      'no-other-server',
      'infra',
      'infra-persistent',
      'worktree',
      'needs-contract',
      'clock-continuation-spent',
      'hq-ship',
      'environment',
    ]);

    for (const mode of ['two', 'one'] as const) {
      const unnamed = {
        ...goal('G', 'autopsy', 'first'),
        files: undefined,
        summary: 'first body stopped\nfirst last line\n[last-answer] git status: must be run in a work tree',
      };
      const unrelated = {
        ...goal('NEXT', 'autopsy', 'first-next'),
        files: undefined,
        summary: 'no tool ran',
      };
      const failClosed = {
        ...goal('FAIL_CLOSED', 'autopsy', 'first-fail'),
        files: undefined,
        summary: 'repair target #123 is MERGED',
      };
      const w = world(ctx.universeRoot, `promise-${mode}`, {
        goals: [unnamed, unrelated, failClosed],
        batches: [],
        hosts: mode === 'one' ? ['h1'] : ['h1', 'h2'],
      });
      const base = w.d('seed');
      const ports = {
        ...base.ports,
        mail: () => true,
        resourceRoom: (_host: string, inflight: number) => ({ cap: 1, slots: 1, left: Math.max(0, 1 - inflight) }),
        readBatch: (_host: string, id: string) => w.seen.ended.includes(id)
          ? JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: [{
              id: 'G',
              state: 'failed',
              summary: 'second body stopped\nits own last line\n[last-answer] git status: must be run in a work tree',
            }],
          })
          : null,
      } as unknown as ConductorPorts;

      const fail = (what: string, expected: unknown, observed: unknown) =>
        simWorldFailure(`${mode}: ${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);

      nodeAutopsy({ ...w.d(`${mode}-initial`), ports });
      if (w.goals().G?.status !== 'autopsy' || w.goals().G?.wait?.code !== 'cause-unnamed' || w.goals().G?.cls !== 'unclassified') {
        return fail('quoted historical error must not classify and must refuse to close while unclassified', ['autopsy', 'cause-unnamed', 'unclassified'], w.goals().G);
      }
      if (w.goals().FAIL_CLOSED?.status !== 'failed' || w.goals().FAIL_CLOSED?.cls !== 'repair-target-gone') {
        return fail('failed-closure path must close with predefined cause word repair-target-gone', ['failed', 'repair-target-gone'], w.goals().FAIL_CLOSED);
      }
      if (w.goals().NEXT?.status === 'autopsy') {
        return fail('silent doctor must not block unrelated goal in the same round', 'not autopsy', w.goals().NEXT?.status);
      }

      // Negative case: before doctor retry due time, a conductor round must refuse to close an unclassified goal.
      await walkConductorGraph({ ...w.d(`${mode}-before-due`, 60), ports });
      if (w.goals().G?.status !== 'autopsy' || w.goals().G?.cls !== 'unclassified') {
        return fail('conductor round must refuse to close unclassified goal before retry due', ['autopsy', 'unclassified'], w.goals().G);
      }

      for (let n = 1; n <= 4; n++) {
        await walkConductorGraph({ ...w.d(`${mode}-${n}`, n * 420), ports });
        const row = w.goals().G!;
        if (mode === 'two' && row.status === 'placed' && row.host === 'h2' && row.batch && !w.seen.ended.includes(row.batch)) {
          w.seen.ended.push(row.batch);
        }
      }

      const closed = w.goals().G!;
      if (mode === 'two') {
        if (closed.status !== 'carded' || closed.cls !== 'cause-unnamed' || closed.why !== 'its own last line' || closed.wait) {
          return fail('second unnamed failure on another host closes with predefined cause word cause-unnamed', ['carded', 'cause-unnamed', 'its own last line', undefined], { status: closed.status, cls: closed.cls, why: closed.why, wait: closed.wait });
        }
      } else {
        if (closed.status !== 'carded' || closed.cls !== 'no-other-server' || closed.why !== 'no other server: first last line' || closed.wait) {
          return fail('single-host unnamed failure closes with predefined cause word no-other-server', ['carded', 'no-other-server', 'no other server: first last line', undefined], { status: closed.status, cls: closed.cls, why: closed.why, wait: closed.wait });
        }
      }

      const closedRows = Object.values(w.goals()).filter(row => row.status === 'carded' || row.status === 'failed');
      if (!closedRows.some(r => r.status === 'carded') || !closedRows.some(r => r.status === 'failed')) {
        return fail('both carded and failed closure paths must be exercised', ['carded', 'failed'], closedRows.map(r => [r.id, r.status]));
      }
      for (const row of closedRows) {
        if (!row.cls || row.cls === 'unclassified' || !predefined.has(row.cls)) {
          return fail('closed goal must have a predefined cause word and never unclassified', 'predefined cause word', { id: row.id, status: row.status, cls: row.cls });
        }
      }
      ctx.recorder.event('fleet.promise_kept_close_names_its_cause', { mode, status: closed.status, cls: closed.cls, why: closed.why });
    }

    const retryCauses = new Set([...policy.autopsy.classes.map(c => c.cls), UNNAMED_RETRY_CAUSE]);
    // The same goal, not an unrelated closure, must make the other-host retry.
    for (const [label, summary, expectedStatus] of [
      ['carded', 'second failure without a known cause', 'carded'],
      ['failed', 'repair target #123 is MERGED', 'failed'],
      ['empty', '', 'carded'],
    ] as const) {
      const w = world(ctx.universeRoot, `retry-${label}`, {
        goals: [{ ...goal('G', 'autopsy', 'first'), files: undefined, summary: 'first failure without a known cause' }],
        batches: [], hosts: ['h1', 'h2'],
      });
      const ports = {
        ...w.d('seed').ports,
        mail: () => true,
        readBatch: (_host: string, id: string) => w.seen.ended.includes(id)
          ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'failed', summary }] }) : null,
      } as unknown as ConductorPorts;
      const fail = (what: string, expected: unknown, observed: unknown) =>
        simWorldFailure(`${label}: ${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      nodeAutopsy({ ...w.d(`${label}-initial`), ports });
      const initial = w.goals().G!;
      if (initial.status !== 'autopsy' || initial.cls !== 'unclassified' || initial.wait?.code !== 'cause-unnamed')
        return fail('first failure awaits an unnamed retry', ['autopsy', 'unclassified', 'cause-unnamed'], initial);
      let retryBatch: string | undefined;
      for (let n = 1; n <= 4; n++) {
        await walkConductorGraph({ ...w.d(`${label}-${n}`, n * 420), ports });
        const row = w.goals().G!;
        if (row.status === 'placed' && row.host === 'h2' && row.batch && row.batch !== 'first') {
          retryBatch = row.batch;
          if (!w.seen.ended.includes(row.batch)) w.seen.ended.push(row.batch);
        }
      }
      const closed = w.goals().G!;
      if (!retryBatch || closed.batch !== retryBatch || closed.host !== 'h2' || closed.unnamedRetry?.batch !== 'first' || closed.unnamedRetry?.host !== 'h1')
        return fail('retry must fail on the other host in a new batch', { host: 'h2', original: ['h1', 'first'], retryBatch: 'new batch' }, { retryBatch, row: closed });
      if (closed.status !== expectedStatus || !closed.cls || closed.cls === 'unclassified' || !retryCauses.has(closed.cls))
        return fail('retried goal closes with a predefined cause, never unclassified', { status: expectedStatus, cls: 'predefined non-unclassified cause' }, { status: closed.status, cls: closed.cls });
      ctx.recorder.event('fleet.unnamed_retry_closure', { label, status: closed.status, cls: closed.cls });
    }

    return { ok: true };
  },
}];
