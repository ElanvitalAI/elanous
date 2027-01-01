// CASE-REPAIR-EA86B739-5347-1-REST-W4 — Eligible repair on readable HQ lane with non-release branch and no blocking PR proceeds
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import {
  readRepairRows,
  repairPr,
  selectTargets,
  type RepairPolicy,
} from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger, readLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadFleetConductorPolicy, nodePlace, readLedger as readConductorLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-28T10:00:00.000Z');
const POLICY: RepairPolicy = {
  refusalsMin: 1,
  refusalsMinByClass: { 'merge-conflict': 1 },
  windowH: 2,
  staleBehind: 3,
  perTickMax: 5,
  maxFailures: 3,
  takeMain: [],
  mainDeletionWins: [],
  mainWinsKeys: {},
  generators: [],
  fix: [],
  reworkOwnerFallback: 'DSP',
  parallel: 1,
  focusedRoute: 'test-run',
  landWaitAlarmPerCap: 3,
};

const prScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-EA86B739-5347-1-REST-W4',
    title: 'Eligible repair on readable HQ lane with non-release branch and no blocking PR proceeds',
    async run(ctx) {
      const root = join(ctx.universeRoot, `w4-seed-${ctx.seed}`);
      const stateRoot = join(root, 'state');
      const gitDir = join(root, 'git');
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(stateRoot, 'land-graph', 'train'), { recursive: true });
      mkdirSync(gitDir, { recursive: true });

      const w = new GitWorld({ 'README.md': 'hello\n' }, gitDir);
      try {
        const head101 = w.onBranch(
          'feat/w4-eligible',
          { 'src/w4-feature.ts': 'export const w4Eligible = true;\n' },
          'feat: w4 eligible repair branch',
          'origin/main',
        );
        const head102 = w.onBranch(
          'feat/w4-release-target',
          { 'src/w4-release.ts': 'export const w4Release = true;\n' },
          'feat: w4 release target branch',
          'origin/main',
        );
        // Advance main so PR #101 is behind main and needs a repair merge.
        w.onMain({ 'src/main-a.ts': 'export const mainA = 1;\n' }, 'main: advance 1');
        w.onMain({ 'src/main-b.ts': 'export const mainB = 2;\n' }, 'main: advance 2');
        w.onMain({ 'src/main-c.ts': 'export const mainC = 3;\n' }, 'main: advance 3');
        w.l(['fetch', '-q', 'origin']);

        const queuePath = join(stateRoot, 'land-graph', 'train', 'hq-lane.queue');
        writeFileSync(
          queuePath,
          `101|p1 head=${head101.slice(0, 12)} · parked: repair-lane head=${head101}\n`,
        );

        appendLedger(stateRoot, {
          at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
          pr: 101,
          head: head101,
          event: 'refused',
          cls: 'merge-conflict',
          why: 'needs-merge',
          mode: 'live',
        });
        appendLedger(stateRoot, {
          at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
          pr: 102,
          head: head102,
          event: 'refused',
          cls: 'merge-conflict',
          why: 'needs-merge',
          mode: 'live',
        });

        const prs: PrInfo[] = [
          {
            number: 101,
            head: head101,
            headRef: 'feat/w4-eligible',
            base: 'main',
            state: 'OPEN',
            title: 'W4 eligible PR',
            author: 'alice',
            draft: false,
            crossRepo: false,
            labels: [],
            files: ['src/w4-feature.ts'],
            createdAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
          },
          {
            number: 102,
            head: head102,
            headRef: 'feat/w4-release-target',
            base: 'release/0.4',
            state: 'OPEN',
            title: 'W4 release-branch PR (pinned exclusion)',
            author: 'alice',
            draft: false,
            crossRepo: false,
            labels: [],
            files: ['src/w4-release.ts'],
            createdAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
          },
        ];

        const behind = (h: string) => {
          const r = w.l(['rev-list', '--count', `${h}..origin/main`]);
          return Number.parseInt(r, 10) || 0;
        };

        // 1. Verify selectTargets permits #101 (non-release branch, no blocking PR) and excludes #102 (release branch).
        const sel = selectTargets({
          prs: prs.map((p) => ({
            number: p.number,
            head: p.head,
            branch: p.headRef ?? null,
            draft: p.draft,
            base: p.base,
            crossRepo: p.crossRepo,
            createdAt: p.createdAt,
          })),
          landRows: readLedger(stateRoot),
          triage: [],
          repairRows: [],
          behind,
          policy: POLICY,
          nowMs: NOW.getTime(),
          stateRoot,
        });

        if (sel.targets.map((t) => t.pr).join(',') !== '101') {
          return simWorldFailure(
            'eligible non-release PR #101 not selected exclusively',
            `expected targets=[101], got [${sel.targets.map((t) => t.pr).join(',')}]`,
          );
        }

        // 2. Drive the real repairRun + repairPr path against GitWorld + readable hq-lane.queue.
        const runRes = await repairRun({
          stateRoot,
          now: NOW,
          prs,
          policy: POLICY,
          incident: null,
          behind,
          repair: (t) =>
            repairPr(
              {
                repo: w.land,
                pr: t.pr,
                head: t.head,
                branch: t.branch,
                lockDir: w.lockDir,
                handBusyCheck: () => null,
                stillOpen: () => true,
              },
              POLICY,
              {
                exec: () => ({ ok: true, out: '' }),
                focused: () => ({ ok: true, why: '' }),
              },
            ),
          post: () => {},
        });

        const o101 = runRes.outcomes.find((o) => o.pr === 101);
        const o102 = runRes.outcomes.find((o) => o.pr === 102);
        if (!o101 || o101.result !== 'repaired' || !o101.newHead || o101.newHead === head101) {
          return simWorldFailure(
            'eligible repair on readable HQ lane did not proceed to repaired',
            `outcome=${JSON.stringify(o101 ?? null)}`,
          );
        }
        if (o102) {
          return simWorldFailure(
            'release-branch PR #102 should remain excluded',
            `unexpected outcome=${JSON.stringify(o102)}`,
          );
        }

        const rows = readRepairRows(stateRoot);
        const repairedRow = rows.find((r) => r.pr === 101 && r.result === 'repaired');
        if (!repairedRow || repairedRow.newHead !== o101.newHead) {
          return simWorldFailure(
            'repair ledger missing repaired row for PR #101',
            `rows=${JSON.stringify(rows)}`,
          );
        }

        const queueAfter = readFileSync(queuePath, 'utf8');
        if (!queueAfter.includes(o101.newHead.slice(0, 12)) && !queueAfter.includes('101|')) {
          return simWorldFailure(
            'readable HQ lane queue lost PR #101 after repair',
            `queue=${queueAfter}`,
          );
        }

        ctx.recorder.event('case-repair-w4', {
          selected: sel.targets.map((t) => t.pr),
          outcome101: o101.result,
          newHead: o101.newHead,
          excluded102: !o102,
          queueAfter: queueAfter.trim(),
        });

        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W4',
  title: 'An eligible repair proceeds on a readable HQ lane',
  async run(ctx) {
    const root = ctx.universeRoot;
    // Drive the conductor's actual placement gate with file-backed lane and ledger;
    // only the external PR lookup and mission launch are simulated.
    const policyForPlacement = loadFleetConductorPolicy();
    const head = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
    const now = new Date('2026-12-12T22:54:28Z');
    const makePlacement = (name: string, lane: string | null) => {
      const dir = join(root, name), lanePath = join(dir, 'hq-lane.queue');
      mkdirSync(dir, { recursive: true });
      if (lane !== null) writeFileSync(lanePath, lane);
      const id = 'LAND-REPAIR-45880';
      const goal: GoalRow = { id, title: 'land repair #45880: stale-head', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0',
        route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [],
        goal: policyForPlacement.templates['land-repair']!.split('{{id}}').join(id) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
      const calls: (number | null)[] = [];
      const ports = {
        prView: (pr: number) => pr === 45880 ? { state: 'OPEN', isDraft: false, head, branch: 'fleet/repair', title: 'fleet repair', labels: [] } : null,
        hqLaneText: () => { try { return readFileSync(lanePath, 'utf8'); } catch { return null; } },
        hosts: () => ['fleet-worker'], preemptible: () => false,
        missionAvailable: () => ({ door: 'native', why: 'sim' }), accountPin: () => ({ account: null, why: 'sim' }),
        launchMission: (_host: string, _batch: string, _goal: string, _launch: unknown, pr: number | null) => { calls.push(pr); return { ok: true, id: 'sim-mission' }; },
        readMission: () => ({ status: 'running', id: 'sim-mission' }),
      } as unknown as ConductorPorts;
      const d = { now, dir, policy: { ...policyForPlacement, yield: { ...policyForPlacement.yield, explorationShare: 0 } }, ports, runId: 'sim-run' };
      return { d, calls, lanePath, id };
    };
    const allowed = makePlacement('allowed', '');
    const placed = nodePlace(allowed.d);
    if (placed.outcome !== 'placed' || allowed.calls.length !== 1 || allowed.calls[0] !== 45880 || readConductorLedger(allowed.d).goals[allowed.id]?.status !== 'placed')
      return simWorldFailure('Readable empty HQ lane did not launch eligible repair 45880', JSON.stringify({ placed, calls: allowed.calls }));
    nodePlace(allowed.d);
    if (JSON.stringify(allowed.calls) !== '[45880]') return simWorldFailure('Repeated placement must not launch twice');
    const unread = makePlacement('unread', null);
    nodePlace(unread.d);
    if (unread.calls.length !== 0 || readConductorLedger(unread.d).goals[unread.id]?.status !== 'verified')
      return simWorldFailure('Unreadable HQ lane must hold the repair');
    writeFileSync(unread.lanePath, '');
    nodePlace(unread.d);
    if (JSON.stringify(unread.calls) !== '[45880]') return simWorldFailure('Repair must resume when HQ lane becomes readable');
    const protectedLane = makePlacement('protected', '45880|p0 green-intake head=86e469ff43d6 receipt=45880-86e469ff43d6-spot\n');
    nodePlace(protectedLane.d);
    if (protectedLane.calls.length !== 0 || readConductorLedger(protectedLane.d).goals[protectedLane.id]?.status !== 'carded')
      return simWorldFailure('A current HQ-lane receipt must prevent the repair');
    const oldReceipt = makePlacement('old-receipt', '45880|p0 green-intake head=aaaaaaaaaaaa receipt=old\n');
    nodePlace(oldReceipt.d);
    if (JSON.stringify(oldReceipt.calls) !== '[45880]') return simWorldFailure('An old receipt must not block the new head');
    const path = join(root, 'land-graph/train/hq-lane.queue');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    writeFileSync(path, '');
    const queue = fileQueueStore(path);
    if (queue.read().length !== 0) return simWorldFailure('HQ lane was not readable and empty');
    const policy: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300,
      perTickMax: 3, maxFailures: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [],
      reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
    const calls: number[] = [];
    const result = await repairRun({ stateRoot: root, now: new Date('2026-12-01T01:00:00Z'), policy, incident: null, queue,
      prs: [
        { number: 123, head: 'a'.repeat(40), base: 'main', draft: false, headRef: 'fix/ordinary', state: 'OPEN', title: 'repair', author: 'test', files: ['src/a.ts'] },
        { number: 124, head: 'b'.repeat(40), base: 'release/0.4.31', draft: false, headRef: 'fix/release', state: 'OPEN', title: 'release', author: 'test', files: ['src/b.ts'] },
      ],
      behind: () => 301,
      repair: t => { calls.push(t.pr); return { pr: t.pr, head: t.head, result: 'up-to-date', why: 'device reached' }; },
      post: () => {},
    });
    if (calls.length !== 1 || calls[0] !== 123) return simWorldFailure(`Expected only repair 123 to execute, got ${JSON.stringify(calls)}`);
    if (result.outcomes.length !== 1 || result.outcomes[0]?.result !== 'up-to-date') return simWorldFailure(`Expected execution outcome up-to-date, got ${JSON.stringify(result.outcomes)}`);
    if (result.targets.some(t => t.pr === 124)) return simWorldFailure('Repair onto a release branch must remain excluded');
    ctx.recorder.event('case-repair-w4-placement', { placed: allowed.calls[0], repaired: calls[0] });
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...prScenarios[0]!,
  async run(ctx) {
    const mainResult = await mainScenarios[0]!.run(ctx);
    if (mainResult && !mainResult.ok) return mainResult;
    return prScenarios[0]!.run(ctx);
  },
}];
