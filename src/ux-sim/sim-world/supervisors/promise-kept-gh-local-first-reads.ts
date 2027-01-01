// PROMISE-KEPT-GH-LOCAL-FIRST-READS: preserve the cell regression and prove exact REST page accounting.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { governGhRun, ghGovernorPolicyPath, ledgerPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { simWorldScenarios as existing } from './gh-local-first-reads.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GH-LOCAL-FIRST-READS',
  title: 'Count every paginated PR-files request',
  async run(ctx) {
    const result = await existing[0]!.run(ctx);
    if (!result.ok) return result;
    try {
      const root = join(ctx.universeRoot, 'state'), now = Date.now();
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const governed = { stateRoot: root, now: () => now, seat: 'OP', caller: 'three-pages', policy };
      governGhRun(governed, ['api', 'repos/acme/widget/pulls/49272/files?per_page=100', '--paginate', '--slurp'], () => ({
        status: 0,
        stdout: Buffer.from(JSON.stringify([
          [{ filename: 'one' }], [{ filename: 'two' }], [{ filename: 'three' }],
        ])),
        stderr: Buffer.alloc(0),
      }));
      const rows = readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { caller?: string; rt?: string; n?: number; nu?: number });
      const row = rows.find(candidate => candidate.caller === 'three-pages');
      assert.deepEqual({ route: row?.rt, caller: row?.caller, requests: row?.n, unknown: row?.nu }, {
        route: 'pulls/:n/files', caller: 'three-pages', requests: 3, unknown: undefined,
      });
      ctx.recorder.event('paginated-files', { route: row?.rt, caller: row?.caller, requests: row?.n, unknown: row?.nu });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'paginated files', diff: String(error).replaceAll('\n', ' ') }; }
  },
}];
