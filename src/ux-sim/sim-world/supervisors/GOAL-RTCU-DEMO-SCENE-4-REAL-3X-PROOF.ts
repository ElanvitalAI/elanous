import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConsecutiveScenario } from '../../../land-graph/win-scenario-consecutive.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-DEMO-SCENE-4-REAL-3X-PROOF',
  title: 'Three consecutive live-runner receipts; interrupted streaks stop',
  async run(ctx) {
    const head = 'a'.repeat(40);
    const frame = Buffer.from(`synthetic screen ${ctx.seed}`);
    const hash = createHash('sha256').update(frame).digest('hex');
    const host = { host: `sim-${ctx.seed}`, tags: ['os:windows', 'role:win-test'],
      roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const };
    for (const mode of ['pass', 'fail', 'handoff'] as const) {
      const root = join(ctx.universeRoot, mode);
      const store = winStore(root, () => head);
      let runs = 0;
      const input = { root, store, head, pr: ctx.seed, scenario: 'first-run-no-wsl', hosts: [host],
        transport(_host: string, dir: string) {
          return {
            async deploy() {},
            async *run() {
              runs++;
              if (mode === 'handoff') {
                yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
                return;
              }
              for (const id of ['install', 'first-window', 'no-wsl', 'doctor', 'atelier']) {
                const failed = mode === 'fail' && runs === 2 && id === 'no-wsl';
                yield JSON.stringify({ id, result: failed ? 'fail' : 'pass', ms: 1, sha256: hash,
                  ...(id === 'doctor' ? { rc: 0 } : {}),
                  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}) });
                if (failed) return;
              }
            },
            async stop() { return true; },
            async fetch(files: string[]) { for (const file of files) writeFileSync(join(dir, file), frame); },
          };
        },
      };
      const result = await runConsecutiveScenario(input);
      assert.equal(result.required, 3); // Cell done criterion: three consecutive receipts.
      assert.equal(result.result, mode === 'pass' ? 'pass' : 'fail');
      assert.equal(result.consecutive, mode === 'pass' ? 3 : mode === 'fail' ? 1 : 0);
      assert.equal(runs, mode === 'pass' ? 3 : mode === 'fail' ? 2 : 1);
      assert.deepEqual(store.show(ctx.seed).map(row => row.result),
        mode === 'pass' ? ['pass', 'pass', 'pass'] : mode === 'fail' ? ['pass', 'fail'] : []);
      assert.equal(new Set(result.attempts.map(attempt => attempt.log).filter(Boolean)).size,
        mode === 'handoff' ? 0 : runs);
      assert(result.attempts.every(attempt => !attempt.receipt || attempt.receipt.head === head));
      const before = runs;
      await assert.rejects(() => runConsecutiveScenario({ ...input, dryRun: true }), /complete live/);
      await assert.rejects(() => runConsecutiveScenario({ ...input, skip: ['doctor=unsupported'] }), /complete live/);
      assert.equal(runs, before);
      ctx.recorder.event('rtcu.demo.scene4.consecutive', { mode, result: result.result,
        consecutive: result.consecutive, runs, receipts: store.show(ctx.seed).length });
    }
    // proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd:
    // n/a: orchestration awaits the existing runner; no process lifecycle is changed.
    return { ok: true };
  },
}];
