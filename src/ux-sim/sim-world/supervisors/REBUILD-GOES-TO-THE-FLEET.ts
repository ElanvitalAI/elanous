import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { queuePrRebuild } from '../../../autopilot/runner.js';
import { harnessQueuePath, harnessQueueReceiptPath, listHarnessQueue, tickHarnessQueue, type QueueItem } from '../../../harness/harness-queue.js';
import { writeHarnessQueueReceipt } from '../../../harness/harness-queue-child.js';
import { appendRepairRow, loadRepairPolicy, readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { principlesDoor } from '../../../kit/principles-lint/live.js';
import { launchRequestId } from '../../../execution-loop/launch-gate.js';
import { goalIntakeRefusal } from '../../../self-implement/goal-contract-fields.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-GOES-TO-THE-FLEET',
  title: 'Rebuild admission, retry and refusal',
  async run(ctx) {
    const root = ctx.universeRoot;
    const target = { repo: 'fixture/rebuild', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const pr = { number: 4, head: 'fixture-head', files: ['src/autopilot/runner.ts'], title: 'Rebuild fixture' };
    const enqueue = () => queuePrRebuild(pr, target, policy, root, { onBase: paths => paths });
    const first = await enqueue();
    const firstRow = listHarnessQueue({ root }).find(r => r.id === first.id)!;
    const same = await enqueue();
    const configPath = `${root}/queue-config.json`;
    writeFileSync(configPath, '{}');
    let args: string[] = [];
    await tickHarnessQueue({ root, configPath, prodFreezeRoot: root, processes: () => [], podRuns: () => new Set(), authorShadow: () => {},
      pool: () => ({ running: 0, pending: 0, reserved: 0, limit: 1 }), cap: () => 1, releaseGateActive: () => false,
      resourceHostLoad: () => null, launch: async (_row, argv) => { args = argv; return process.pid; } }, first.id);
    const goal = args[2] && existsSync(args[2]) ? readFileSync(args[2], 'utf8') : firstRow.input;
    let lint = '';
    try { principlesDoor('goal', { subject: 'goal', id: 'fixture', evidenceTags: [], goalText: goal, contract: contractFromDocument(goal) }, { warn: () => {} }); }
    catch (error) { lint = String(error); }
    const launchId = listHarnessQueue({ root }).find(r => r.id === first.id)?.launchId;
    if (!launchId) return simWorldFailure('recorded launcher was not invoked', 'fleet rebuild is incomplete');
    const running = await enqueue();
    const activeRows = JSON.parse(readFileSync(harnessQueuePath(root), 'utf8')) as QueueItem[];
    writeFileSync(harnessQueuePath(root), JSON.stringify(activeRows.map(r => r.id === first.id ? { ...r, status: 'finished', launchId } : r)));
    writeHarnessQueueReceipt(harnessQueueReceiptPath(root, launchId), 'finished', 1);
    const second = await enqueue();
    const secondRow = listHarnessQueue({ root }).find(r => r.id === second.id)!;
    const retryPath = secondRow.launchArgs?.[2];
    const retryGoal = retryPath && existsSync(retryPath) ? readFileSync(retryPath, 'utf8') : secondRow.input;

    const lanePolicy = loadRepairPolicy();
    if (!lanePolicy) throw new Error('repair policy unavailable');
    const tickPr: PrInfo = { ...pr, base: 'main', state: 'OPEN', draft: false, author: 'fixture', body: '', headRef: 'fixture' };
    const now = new Date('2026-12-26T00:00:00Z');
    appendRepairRow(root, { at: now.toISOString(), pr: pr.number, head: pr.head, result: 'needs-rebuild', why: 'fixture exhausted', synthetic: true });
    let attempts = 0;
    const tick = () => repairRun({ stateRoot: root, now, prs: [tickPr], policy: lanePolicy, synthetic: true, incident: null,
      behind: () => null, repair: () => { throw new Error('unexpected repair'); }, post: () => {},
      rebuild: { base: 'main', landed: () => [], close: () => false, launch: async () => { attempts++; throw new Error('fleet refused fixture'); } } });
    const refused = await tick();
    await tick();
    const checks = {
      fleetDoor: args[0] === 'harness' && args[1] === 'ask' && args.includes('--substrate') && args[args.indexOf('--substrate') + 1] === 'fleet',
      contract: goal.includes('## CONTRACT') && !lint,
      acceptedByTheDoor: goalIntakeRefusal(goal) === null && goalIntakeRefusal(retryGoal) === null,
      retryIdentity: first.id !== second.id && launchRequestId(goal) !== launchRequestId(retryGoal),
      noDuplicate: same.id === first.id && same.existing && running.id === first.id && running.existing,
      refusalReported: refused.rebuildActions.some(a => a.action === 'deferred' && a.evidence.includes('fleet refused fixture')),
      refusalRecordedOnce: readRepairRows(root).filter(r => r.why.includes('fleet refused fixture')).length === 1, // not-policy: two ticks, one reason
      refusalRetried: attempts === 2,
    };
    ctx.recorder.event('rebuild.fleet', { checks, lint });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure(JSON.stringify(checks), 'fleet rebuild is incomplete');
  },
}];
