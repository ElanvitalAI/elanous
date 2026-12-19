import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { filterByActivePool, llmActivePool, loadLlmPack } from '../../../kit/resource-facts/llm-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-LLM-PACK-0C4C16',
  title: 'LLM pack preserves active pool limits and hand selection after the split',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'pack');
    mkdirSync(dir, { recursive: true });
    for (const file of ['accounts', 'uses']) writeFileSync(join(dir, file + '.yaml'), 'version: 1\n');
    const hands = join(dir, 'hands.yaml');
    writeFileSync(hands, 'version: 1\nactive_pool: { size: 1, models: { alpha: 1 } }\n');
    const pool = llmActivePool(dir);
    if (!pool || pool.size !== 1 || pool.others !== 'no-new-cell') return simWorldFailure('Unexpected active pool defaults');
    const seats = [
      { seat: 'A', state: 'idle', model: 'ALPHA', since: 2 },
      { seat: 'B', state: 'idle', model: 'alpha', since: 1 },
    ] as const;
    const { eligible, excluded } = filterByActivePool(seats, {}, pool);
    ctx.recorder.event('pool.selection', { eligible, excluded });
    if (eligible.length !== 1 || eligible[0]?.seat !== 'B' || excluded.length !== 1 ||
        excluded[0]?.seat !== 'A' || excluded[0].reason !== 'active_pool: alpha cap reached (1/1 · total 1/1)') {
      return simWorldFailure('Oldest idle seat must win the single slot');
    }
    writeFileSync(hands, 'version: 1\nactive_pool: { size: 2, models: { alpha: 1 } }\n');
    const invalid = llmActivePool(dir);
    if (invalid !== null || filterByActivePool(seats, {}, invalid).eligible.length !== 2) {
      return simWorldFailure('Invalid caps must disable filtering after a file edit');
    }
    writeFileSync(hands, 'version: 2\n');
    if (loadLlmPack(dir).errors[0] !== hands + ': version must be 1') return simWorldFailure('Missing pack version diagnostic');

    // Every internal edge, including lazy require calls, must point to an earlier module.
    const order = ['llm-catalog', 'llm-pack-reader', 'llm-active-pool', 'llm-roles', 'llm-pack'];
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    for (const [index, name] of order.entries()) {
      const source = readFileSync(join(import.meta.dir, '../../../kit/resource-facts', name + '.ts'), 'utf8');
      const lines = source.split('\n').length - 1;
      const deps = scanner.scanImports(source).map(i => i.path);
      ctx.recorder.event('pack.module', { name, lines, deps });
      if (order.slice(index).some(target => deps.includes('./' + target + '.js'))) {
        return simWorldFailure('Unexpected dependency order in ' + name);
      }
      if (name === 'llm-pack' && (lines >= 548 || !deps.includes('./llm-pack-reader.js') || !deps.includes('./llm-active-pool.js'))) {
        return simWorldFailure('Expected a smaller pack delegating reading and active pool selection');
      }
    }
    return { ok: true };
  },
}];
