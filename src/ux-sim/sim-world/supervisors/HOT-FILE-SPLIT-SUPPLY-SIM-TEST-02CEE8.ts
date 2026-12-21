import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { claude, rich, split, sum } from '../../../../test/fixtures/review-mix-supply-sim-fixtures.js';
import { loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { appendHotSplitRow, hotSplitTick, loadSplitReceiptPolicy, readHotSplitRows, splitStructureReceipt, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-SUPPLY-SIM-TEST-02CEE8';
const file = 'src/kit/review-mix/supply.sim.test.ts';
const fixture = 'test/fixtures/review-mix-supply-sim-fixtures.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Review supply keeps adaptive, AGY and identity coverage after the split',
  async run({ universeRoot, recorder }) {
    // #48575 replaced one 191-line suite. Within the split only suite → fixture edges are legal.
    const modules = new Map([
      [file, "describe('REVIEW-SUPPLY-ADAPTIVE"],
      ['src/kit/review-mix/supply-agy.sim.test.ts', "describe('REVIEW-AGY-CLAUDE"],
      ['src/kit/review-mix/supply-identity.sim.test.ts', "test('same logged-in identity across homes"],
      [fixture, 'export const split'],
    ]);
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    for (const [name, marker] of modules) {
      const source = readFileSync(resolve(import.meta.dir, '../../../..', name), 'utf8');
      const lines = source.trimEnd().split('\n').length;
      const refs = scanner.scanImports(source).filter(i => i.path.startsWith('.'))
        .map(i => resolve('/', dirname(name), i.path).slice(1).replace(/\.js$/, '.ts'));
      const internal = refs.filter(ref => modules.has(ref));
      recorder.event('supply.module', { name, lines, refs });
      if (!source.includes(marker) || (name === fixture ? internal.length !== 0 :
        lines >= 191 || !source.includes('test(') || internal.join() !== fixture)) {
        return simWorldFailure(`Unexpected supply suite or reference graph at ${name}`);
      }
    }

    // The done criterion's structure receipt through the shipped door (policy.yaml split_receipt): lines · graph · cycles 0.
    const receipt = splitStructureReceipt([...modules.keys()].map(path => ({ path, text: readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8') })), loadSplitReceiptPolicy());
    recorder.event('supply.structure', { line: receipt.line, edges: receipt.edges, cycles: receipt.cycles });
    if (!receipt.ok || receipt.cycles.length !== 0) return simWorldFailure(`Structure receipt not ok: ${receipt.reason}`);

    const available = split(rich, [claude('default', 0.2, 150)]);
    const rejected = split(rich, [claude('default', 1, 30, 'window rejected — skipped')]);
    const missing = split([], []);
    recorder.event('supply.mix', { available: available.mix, rejected: rejected.mix, missing: missing.mix });
    if (available.mix['claude-acp'] !== 10 || sum(available.mix) !== 100 ||
        rejected.mix['claude-acp'] !== 0 || sum(rejected.mix) !== 100 || sum(missing.mix) !== 0) {
      return simWorldFailure('Rejected or missing supply must not receive a review share');
    }

    // Replay the board completion separately from the follow-up measurement, using an isolated ledger.
    const policy = loadOverlapPolicy().hotFileSplit;
    const at = '2026-12-20T10:10:27.000Z';
    appendHotSplitRow(universeRoot, { kind: 'registered', file, cell, at, owner: 'TC', weight: 8, days: 3, pairs: ['A × B'] });
    const io: HotSplitIo = {
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      readMap: () => ({ nodes: [], edges: [] }),
      cellDone: id => id === cell,
      addCell: () => { throw new Error('Unexpected registration'); },
      log: (event, data) => recorder.event(event, data),
    };
    const tick = (time: string) => hotSplitTick(io, policy, new Date(time));
    appendHotSplitRow(universeRoot, { kind: 'heat', file, at, weight: 8, pairs: ['A × B'] });
    const completion = tick(at);
    appendHotSplitRow(universeRoot, { kind: 'heat', file, at: '2026-12-21T00:00:00Z', weight: 2, pairs: ['A × B'] });
    tick('2026-12-27T10:10:26.999Z');
    if (!completion.some(r => r.event === 'split' && r.cell === cell && r.before === 8) ||
        io.readRows().some(r => r.kind === 'measured')) return simWorldFailure('Expected a split with measurement deferred');
    const measured = tick('2026-12-27T10:10:27.000Z').find(r => r.event === 'measured');
    return measured?.cell === cell && measured.file === file && measured.before === 8 && measured.after === 2 && measured.decreased
      ? { ok: true } : simWorldFailure('Expected overlap to fall from 8 to 2 at the seven-day boundary');
  },
}];
