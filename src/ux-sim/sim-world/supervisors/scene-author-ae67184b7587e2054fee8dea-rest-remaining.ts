// SCENE-AUTHOR-AE67184B7587E2054FEE8DEA-REST-REMAINING — Ledger writes make zero row copies while preserving shared and concurrent rows.
import { deepStrictEqual } from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decideWorldEvents,
  readResourceLedger,
  readResourceLedgerShared,
  recordWorldEvents,
  recordWorldEventsWith,
  resetResourceLedgerCache,
} from '../../../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldScenarios as ledgerScenarios } from './LEDGER-DECIDES-WITHOUT-A-COPY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const row = (host: string, by = 'scene-author'): WorldLedgerEvent => ({
  event: 'world-actor',
  at: '2026-12-28T00:00:00.000Z',
  by,
  actor: { id: `vm:${host}`, kind: 'vm', mode: 'owner', host, meta: {} },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-AE67184B7587E2054FEE8DEA-REST-REMAINING',
  title: 'Ledger writes make zero row copies while preserving shared and concurrent rows',
  async run(ctx) {
    const observed: Array<{ name: string; data: unknown }> = [];
    const result = await ledgerScenarios[0]!.run({
      ...ctx,
      recorder: { ...ctx.recorder, event: (name, data) => { observed.push({ name, data }); ctx.recorder.event(name, data); } },
    });
    if (result?.ok !== true) return simWorldFailure('ledger entry point did not pass', 'LEDGER-DECIDES-WITHOUT-A-COPY returned a failure');

    const shared = observed.find(event => event.name === 'shared-rows')?.data;
    deepStrictEqual(shared, { same: [true, true] });
    const cut = observed.find(event => event.name === 'cut-line')?.data;
    deepStrictEqual(cut, { refused: true, unchanged: true });
    const concurrent = observed.find(event => event.name === 'concurrent-writes')?.data as {
      ended?: unknown; lines?: unknown; hosts?: unknown; switches?: unknown;
    } | undefined;
    deepStrictEqual(concurrent?.ended, [{ code: 0, error: '' }, { code: 0, error: '' }]);
    deepStrictEqual(concurrent?.lines, 40);
    deepStrictEqual(concurrent?.hosts, Array.from({ length: 40 }, (_, index) => `n-${index}`));
    if (typeof concurrent?.switches !== 'number' || concurrent.switches <= 1) throw new Error('concurrent writers did not preserve interleaved rows');

    const path = join(ctx.universeRoot, 'instrumented-write-paths.jsonl');
    writeFileSync(path, `${JSON.stringify(row('seed'))}\n`);
    resetResourceLedgerCache();
    const initial = readResourceLedgerShared(path);
    recordWorldEvents([row('record')], path);
    const recordPreserved = readResourceLedgerShared(path)[0] === initial[0];
    const withChecks: boolean[] = [];
    recordWorldEventsWith(path, events => { withChecks.push(events[0] === initial[0]); return [row('with')]; });
    const decideChecks: boolean[] = [];
    decideWorldEvents(path, events => { decideChecks.push(events[0] === initial[0]); return [row('decide')]; });
    const copyChecks = [recordPreserved, ...withChecks, ...decideChecks];
    ctx.recorder.event('zero-copies', {
      writePaths: ['recordWorldEvents', 'recordWorldEventsWith', 'decideWorldEvents'],
      copyChecks,
      copies: copyChecks.filter(check => !check).length,
    });
    deepStrictEqual(copyChecks, [true, true, true]);
    deepStrictEqual(readResourceLedger(path).map(event => event.event === 'world-actor' ? event.actor.host : 'unexpected'), ['seed', 'record', 'with', 'decide']);
    return { ok: true };
  },
}];
