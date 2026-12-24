import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { runCapacityCouncil } from '../../../kit/stage-capacity/council-node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50156-PROOF',
  title: 'Council identifies recurring groups in its seven-day window',
  async run(ctx) {
    const root = join(ctx.universeRoot, `retro-${ctx.engine}-${ctx.seed}`);
    const home = join(root, 'stage-capacity', 'council');
    mkdirSync(home, { recursive: true });
    const now = Date.parse('2026-12-22T12:00:00Z'), day = 86_400_000;
    const rows = [
      { id: 'a1', signature: 'alpha', ref: 'host-a', line: 'first diagnostic', submitted: now - 2 * day },
      { id: 'a2', signature: 'alpha', ref: 'host-a', line: 'first diagnostic', submitted: now - 3 * day },
      { id: 'b1', signature: 'beta', ref: 'host-b', line: 'second diagnostic', submitted: now - 2 * day },
      { id: 'b2', signature: 'beta', ref: 'host-b', line: 'second diagnostic', submitted: now - 3 * day },
      { id: 'c1', line: 'disk unavailable', submitted: now - 4 * day },
      { id: 'c2', line: 'disk unavailable', submitted: now - 5 * day },
      { id: 'd1', line: 'network timeout', submitted: now - 6 * day },
      { id: 'd2', line: 'network timeout', submitted: now - 7 * day + 1 },
      { id: 'boundary', line: 'network timeout', submitted: now - 7 * day },
      { id: 'old', line: 'outside', submitted: now - 8 * day },
      { id: 'future', line: 'future', submitted: now + 1 },
      { id: 'single', line: 'unrelated', submitted: now - day },
    ].map(r => ({ ...r, kind: 'test', count: 1, status: 'new' }));
    // Exact pre-repair source from a66b1471f30cd38e389b6c01a5bbb82b258b39b3; only the external ops-value reader is faked.
    const historical = readFileSync(new URL('./fixtures/retro-50156-origin-main.ts.txt', import.meta.url), 'utf8');
    assert.equal(createHash('sha256').update(historical).digest('hex'), '35832feae4ef0507ba7ffb32ca70fae3b8f6dea70964f64f53f96cd1eebdc9b4', 'historical source matches origin/main baseline');
    const historicalRoot = join(root, 'historical');
    mkdirSync(join(historicalRoot, 'failure-inbox'), { recursive: true });
    mkdirSync(join(historicalRoot, 'ops-values'), { recursive: true });
    writeFileSync(join(historicalRoot, 'failure-inbox', 'retro.ts'), historical);
    writeFileSync(join(historicalRoot, 'ops-values', 'reader.ts'), 'export const opsNumber = (_key: string, root: string) => Number(root);\n');
    const baseline = await import(pathToFileURL(join(historicalRoot, 'failure-inbox', 'retro.ts')).href);
    const oldSeven = baseline.failureRetro(rows, '7', now).line;
    const oldOne = baseline.failureRetro(rows, '1', now).line;
    assert.deepEqual([oldSeven, oldOne], ['Failure retro (7d) · L4 4 repeated patterns across 9 incidents · L5 Investigate test · 2 open of 2 · eln fail show a1', 'Failure retro (1d) · L4 0 repeated patterns across 0 incidents · L5 No incidents in window'], 'U1: pre-repair code loses same-kind group identities and obeys a one-day setting on synthetic incidents');
    const store = OpsValueStore.open(root)!;
    writeFileSync(join(home, 'agenda.json'), JSON.stringify({ at: new Date(now).toISOString(), table: {
      stages: [], organs: [], requests: [], rates: {}, verdict: { line: 'stable', front: null, state: 'green' },
    } }));
    async function minutes(input: readonly object[], days: number) {
      writeFileSync(join(root, 'failure-inbox.jsonl'), input.map(r => JSON.stringify(r)).join('\n') + (input.length ? '\n' : ''));
      store.set('failure-inbox.yaml#failure_retro_days', days, 'sim', 'legacy setting', null, '2026-01-01T00:00:00Z');
      const result = await runCapacityCouncil({ nodeInput: { operation: 'minutes' }, input: { vars: { stateRoot: root } }, outputs: {} });
      assert.equal(result.outcome, 'ok');
      return String(result.minutes).split('\n').find(s => s.startsWith('Failure retro'));
    }
    const short = await minutes(rows, 1);
    const long = await minutes(rows, 31);
    const expected = 'Failure retro (7d) · L4 4 repeated patterns across 9 incidents · test · target "host-a" signature "alpha" · 2 open of 2 ; test · target "host-b" signature "beta" · 2 open of 2 ; test · diagnostic "disk unavailable" · 2 open of 2 ; test · diagnostic "network timeout" · 2 open of 2 · L5 Investigate test · 2 open of 2 · eln fail show a1';
    assert.deepEqual([short, long], [expected, expected], 'C1: real council retains every group identity and seven-day counts despite shorter or longer operational settings');
    const empty = await minutes([], 7);
    const single = await minutes([rows[11]!], 7);
    assert.deepEqual([empty, single], ['Failure retro (7d) · L4 0 repeated patterns across 0 incidents · L5 No incidents in window', 'Failure retro (7d) · L4 0 repeated patterns across 1 incident · L5 No repeated pattern'], 'E1: empty and singleton retain their established council summaries');
    store.close();
    ctx.recorder.event('retro.minutes', { line: short });
    return { ok: true };
  },
}];