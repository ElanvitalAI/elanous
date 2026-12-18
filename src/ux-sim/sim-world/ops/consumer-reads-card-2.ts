import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, landHome, readLedger, readLedgerIndex, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONSUMER-READS-CARD-2',
  title: 'One land tick agrees with the legacy ledger across indexed reads',
  async run(ctx) {
    const prs: PrInfo[] = [41, 42].map(number => ({
      number, head: (number === 41 ? 'a' : 'b').repeat(40), state: 'OPEN', draft: false,
      base: 'main', title: 'fixture', author: 'TC', files: [`src/f${number}.ts`],
    }));
    async function runTick(source: 'legacy' | 'index') {
      const stateRoot = join(ctx.universeRoot, source);
      const file = join(landHome(stateRoot), 'ledger.jsonl');
      const prior = { at: '2026-12-17T11:00:00Z', mode: 'live', pr: 41, head: 'a'.repeat(40) } as const;
      appendLedger(stateRoot, { ...prior, event: 'landed' });
      appendLedger(stateRoot, { ...prior, event: 'noticed' });
      appendFileSync(file, 'invalid line\n');
      if (source === 'index') equal(readLedgerIndex(stateRoot).kind, 'full');
      appendLedger(stateRoot, { ...prior, pr: 42, head: 'b'.repeat(40), event: 'landed', synthetic: true });
      const deps: LandDeps = {
        stateRoot, mode: 'live', slots: 1, now: () => new Date('2026-12-17T12:00:00Z'),
        decideStepClock: null, clock: () => 0,
        listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
        receipt: (_, head) => ({ head, dir: '/r/fixture', host: 'test', rawDir: '', focused: ['fixture.test.ts'] }),
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => ({ rc: 0, text: 'merged' }), post: () => {}, record: () => {},
      };
      if (source === 'legacy') deps.ledgerRows = (root, synthetic) => readLedger(root).filter(r => !!r.synthetic === synthetic);
      const result = await tickLand(deps);
      const rows = readLedger(stateRoot);
      if (source === 'index') {
        const index = readLedgerIndex(stateRoot);
        equal(index.kind, 'append');
        deepStrictEqual(index.rows(), rows);
        deepStrictEqual(index.rows(true).map(r => r.pr), [42]);
        deepStrictEqual([...index.landedHeads()], [[41, 'a'.repeat(40)], [42, 'b'.repeat(40)]]);
        equal(index.lastDecisions().get(42)?.action, 'land');
        const warm = readLedgerIndex(stateRoot);
        equal(warm.kind, 'same');
        ok(warm.bytesRead < statSync(file).size);
        ctx.recorder.event('ledger.read', { warmBytes: warm.bytesRead, fullBytes: statSync(file).size });
        writeFileSync(file, '{"event":"decision","pr":9}');
        deepStrictEqual(readLedgerIndex(stateRoot).rows(), [{ event: 'decision', pr: 9 }]);
      }
      return { decisions: result.decisions, landed: result.landed, error: result.error, rows };
    }
    try {
      const legacy = await runTick('legacy');
      const indexed = await runTick('index');
      deepStrictEqual(indexed, legacy);
      equal(indexed.error, undefined);
      deepStrictEqual(indexed.landed, [42]);
      deepStrictEqual(indexed.decisions.map(d => [d.pr, d.action]), [[42, 'land']]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
