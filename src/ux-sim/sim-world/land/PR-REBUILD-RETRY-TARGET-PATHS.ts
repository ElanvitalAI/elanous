import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { queuePrRebuild, rebuildRetryPolicy } from '../../../autopilot/runner.js';
import { harnessQueueOutcome, harnessQueuePath, harnessQueueReceiptPath, listHarnessQueue, type QueueItem } from '../../../harness/harness-queue.js';
import { writeHarnessQueueReceipt } from '../../../harness/harness-queue-child.js';
import { appendRepairRow, loadRepairPolicy, POLICY_PATH } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseAskTargetPathHintsResult } from '../../../self-dev/launch-preflight-text.js';
import type { SimWorldScenario } from '../types.js';

/**
 * PR-REBUILD-SAY-TARGET-PATHS: an exhausted PR's rebuild say names its own files (the launch preflight reads ≥ 1 target path),
 * a refused launch is submitted again on the policy backoff, a pending goal is never doubled, and the policy cap stops it.
 * 12-12 live: 109 of 112 rebuild goals refused «대상 경로 0» and never retried — 89 PRs stuck needs-rebuild.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-REBUILD-RETRY-TARGET-PATHS',
  title: 'Rebuild say names PR-own target paths · a refused goal retries on backoff up to the cap · no duplicate',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const policy = loadRepairPolicy();
    if (!policy) throw new Error('repair policy unavailable');
    const raw = parse(readFileSync(POLICY_PATH, 'utf8'))?.repair_lane?.rebuild as Record<string, unknown> | undefined;
    const { maxTargetPaths, retry: { maxAttempts, backoffMinutes } } = rebuildRetryPolicy(raw);
    if (maxAttempts < 2) throw new Error('the scene needs at least one retry (repair_lane.rebuild.retry_max_attempts ≥ 2)');
    const rebuildPolicy = { base: String(raw?.base), seat: String(raw?.seat), maxTargetPaths };
    const t0 = Date.parse('2026-12-14T00:00:00Z');
    const pr: PrInfo = { number: 4, head: '4'.repeat(40), state: 'OPEN', base: rebuildPolicy.base, draft: false, title: 'REBUILD-CELL',
      body: '칸: REBUILD-CELL', author: 'fixture', files: ['src/autopilot/runner.ts', 'src/land-graph/repair-run.ts', 'src/ux-sim/new-only.ts'] };
    appendRepairRow(stateRoot, { at: new Date(t0).toISOString(), pr: pr.number, head: pr.head, synthetic: true, result: 'needs-rebuild', why: 'repair budget exhausted' });
    const onBase = (paths: readonly string[]) => paths.filter(p => p !== 'src/ux-sim/new-only.ts');
    const tick = (minutes: number) => repairRun({
      stateRoot, now: new Date(t0 + minutes * 60_000), prs: [pr], policy, synthetic: true, incident: null, behind: () => null,
      repair: () => { throw new Error('exhausted heads must not be repaired'); }, post: () => {},
      rebuild: {
        base: rebuildPolicy.base, landed: () => [], knownCells: () => [], close: () => false,
        launch: p => queuePrRebuild(p, { repo: 'fixture/rebuild', cwd: stateRoot }, rebuildPolicy, stateRoot, { onBase }),
        outcome: id => harnessQueueOutcome(id, { root: stateRoot }),
        retry: { maxAttempts, backoffMinutes },
      },
    });
    let launches = 0;
    const refuse = () => { // the launch preflight refused it: the queue child exits non-zero
      const rows = JSON.parse(readFileSync(harnessQueuePath(stateRoot), 'utf8')) as QueueItem[];
      const launchId = `hq-00000000-0000-4000-8000-${String(++launches).padStart(12, '0')}`;
      const last = rows.at(-1)!;
      writeFileSync(harnessQueuePath(stateRoot), JSON.stringify(rows.map(r => r.id === last.id ? { ...r, status: 'finished', launchId } : r)));
      writeHarnessQueueReceipt(harnessQueueReceiptPath(stateRoot, launchId), 'finished', 1);
    };
    const trace: { minute: number; actions: string[] }[] = [];
    const step = async (minute: number) => { const r = await tick(minute); trace.push({ minute, actions: r.rebuildActions.map(a => a.action) }); return r.rebuildActions; };
    const expected: { minute: number; actions: string[] }[] = [];
    // attempt 1 · then each refused attempt waits backoff × 2^(n−1): one tick before (nothing) · one at (requeued) · one more (pending → nothing)
    const tickAt = async (minute: number, actions: string[]) => { expected.push({ minute, actions }); await step(minute); };
    await tickAt(0, ['queued']);
    let at = 0;
    for (let n = 1; n < maxAttempts; n++) {
      refuse();
      const wait = backoffMinutes * 2 ** (n - 1);
      await tickAt(at + wait - 1, []);
      await tickAt(at + wait, ['requeued']);
      await tickAt(at + wait + 1, []);
      at += wait;
    }
    refuse();
    await tickAt(at + backoffMinutes * 2 ** maxAttempts * 10, []); // the cap: no more attempts, however late
    const rows = listHarnessQueue({ root: stateRoot });
    const says = rows.map(r => r.input);
    const firstLine = says[0]?.split('\n')[0] ?? '';
    const parsed = says.map(s => parseAskTargetPathHintsResult(s).paths.length);
    const ok = JSON.stringify(trace) === JSON.stringify(expected)
      && rows.length === maxAttempts && new Set(rows.map(r => r.id)).size === maxAttempts
      && rows.every(r => r.idempotencyKey === 'pr-rebuild:fixture/rebuild#4')
      && rows.every(r => r.launchArgs?.[1] === 'ask' && r.launchArgs.includes('--substrate')
        && r.launchArgs[r.launchArgs.indexOf('--substrate') + 1] === 'fleet'
        && readFileSync(r.launchArgs[2]!, 'utf8').includes(r.input))
      && firstLine === '대상 경로: src/autopilot/runner.ts · src/land-graph/repair-run.ts'
      && says.every(s => s.includes('신설: src/ux-sim/new-only.ts')) && parsed.every(n => n >= 1);
    const evidence = { trace, rows: rows.length, firstLine, parsed };
    ctx.recorder.event('repair-lane.rebuild-retry', evidence);
    return ok ? { ok: true } : { ok: false, reason: 'expected target paths ≥ 1 · requeue on backoff · cap · no duplicate', diff: JSON.stringify({ evidence, expected }) };
  },
}];
