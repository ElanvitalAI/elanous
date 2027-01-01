// GOAL-FAIL-STRUCT-45823ED51296F59574D0-5937-PROOF — Failed remote head-move reports exit code or unavailable rc with reason and output tail
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { offloadOutPaths } from '../../../kit/gate-desk/live.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { history } from '../../../land-graph/smart-merge/head-move.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-45823ED51296F59574D0-5937-PROOF',
    title: 'Failed remote head-move reports exit code or unavailable rc with reason and output tail',
    async run(ctx) {
      const root = join(ctx.universeRoot, `head-move-rc-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      let clock = 1_700_000_000_000 + ctx.seed * 100_000;
      const mkPr = (n: number): PrInfo => ({
        number: n, title: `PR ${n}`, state: 'OPEN', draft: false, base: 'main',
        head: String(n).padStart(40, 'c'), headRef: `feat-${n}`, crossRepo: false,
        headMove: 'CONFLICTING',
      } as PrInfo);
      const deps = {
        stateRoot: root,
        now: () => new Date(clock),
        prNow: async (n: number) => mkPr(n),
      } as unknown as Parameters<typeof finishHeadMoveJob>[0];
      const mkJob = (n: number, result?: Job['result']): Job => ({
        schema: 1, key: `job-${ctx.seed}-${n}`, kind: 'offload-run', by: 'land-graph-head-move',
        params: { observed: String(clock), candidates: JSON.stringify([{ kind: 'head-move', pr: mkPr(n) }]) },
        status: 'done', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '',
        ...(result !== undefined ? { result } : {}),
      });

      const catchMessage = async (fn: () => Promise<void>): Promise<string> => {
        try {
          await fn();
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
        throw new Error('expected finishHeadMoveJob to reject');
      };

      try {
        // C1 / E1: 3x done with nonzero rc and no output -> retry rows & failure inbox identify exit code, never 'Error: remote job done'
        for (let i = 1; i <= 3; i++) {
          clock += 1000;
          const msg = await catchMessage(() => finishHeadMoveJob(deps, mkJob(i, { rc: 17, outTail: '' }), { seat: 'land-graph-finisher' }));
          assert.equal(msg, 'remote job done (rc 17)', `expected exit code in error; got: ${msg}`);
        }
        const retries = history(root).filter(r => r.event === 'retry');
        assert.equal(retries.length, 3, `expected 3 retry rows; got ${retries.length}`);
        for (const r of retries) {
          assert.equal(r.why, 'Error: remote job done (rc 17)', `retry row must record rc 17; got ${r.why}`);
        }
        const inbox = failures(root);
        const repeated = inbox.find(f => f.line.startsWith('Smart merge refused 3× in a row:'));
        assert.ok(repeated, 'expected repeated-refusal signal in failure inbox');
        assert.equal(
          repeated.line,
          'Smart merge refused 3× in a row: Error: remote job done (rc 17)',
          `inbox line must identify rc 17; got: ${repeated.line}`,
        );
        ctx.recorder.event('nonzero-rc-3x', { line: repeated.line });

        // Missing rc -> explicitly reports rc unavailable
        clock += 1000;
        const missingMsg = await catchMessage(() => finishHeadMoveJob(deps, mkJob(4, { rc: null, outTail: '' }), { seat: 'land-graph-finisher' }));
        assert.equal(missingMsg, 'remote job done (rc unavailable)', `expected rc unavailable; got: ${missingMsg}`);
        ctx.recorder.event('missing-rc', { msg: missingMsg });

        // Available remote reason and output tail -> preserves status, rc, reason, and tail
        clock += 1000;
        const diagMsg = await catchMessage(() => finishHeadMoveJob(deps, mkJob(5, { rc: 255, why: 'ssh exited 255', outTail: 'first\nfatal: connection reset' }), { seat: 'land-graph-finisher' }));
        assert.equal(diagMsg, 'remote job done (rc 255): ssh exited 255: fatal: connection reset', `expected full diagnostics; got: ${diagMsg}`);
        ctx.recorder.event('reason-and-tail', { msg: diagMsg });

        // Unreadable stdout file must not hide status and rc
        clock += 1000;
        mkdirSync(offloadOutPaths(root, `job-${ctx.seed}-6`).stdout, { recursive: true });
        const unreadableMsg = await catchMessage(() => finishHeadMoveJob(deps, mkJob(6, { rc: 2, outTail: '' }), { seat: 'land-graph-finisher' }));
        assert.equal(unreadableMsg, 'remote job done (rc 2)', `unreadable output must not hide rc; got: ${unreadableMsg}`);
        ctx.recorder.event('unreadable-output', { msg: unreadableMsg });

        return { ok: true };
      } catch (e) {
        const diff = e instanceof Error ? e.message : String(e);
        return simWorldFailure(diff, diff);
      }
    },
  },
];
