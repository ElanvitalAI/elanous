// CONTROL-PLANE-FENCED-WRITES — Land control plane writes carry HQ lease generation and reject lower generations
// Drives real control-plane write doors (ledger-row, merge, queue-file) against fake devices in ctx.universeRoot:
// Leader A (gen 1) -> handoff -> Leader B (gen 2) with an injected late write from A (gen 1).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readControlPlaneFence } from '../../../hq/fence.js';
import { hqLease, type HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { appendLedger, readLedger } from '../../../land-graph/land-graph.js';
import { enqueueCanonical } from '../../../land-graph/train/queue.js';
import { executeDirectLandGitFirst } from '../../../land-guard/direct-land-git.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const STARTUP_SEC = 5;
const HANDOFF_GAP_SEC = 2;
const PR_NUM = 48101;
const LEADER_A = 'leader-a';
const LEADER_B = 'leader-b';

function setupPrRepo(root: string, pr: number): { repo: string; headSha: string } {
  const remote = join(root, 'remote.git');
  const repo = join(root, 'repo');
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(remote, { recursive: true });
  git(remote, ['init', '--bare']);
  git(root, ['clone', remote, 'repo']);
  git(repo, ['config', 'user.name', 'Sim Fixture']);
  git(repo, ['config', 'user.email', 'sim@example.test']);
  writeFileSync(join(repo, 'README.md'), 'init\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'init']);
  git(repo, ['branch', '-M', 'main']);
  git(repo, ['push', '-u', 'origin', 'main']);
  git(repo, ['checkout', '-b', `pr-${pr}`]);
  writeFileSync(join(repo, `pr-${pr}.txt`), `pr ${pr}\n`);
  git(repo, ['add', `pr-${pr}.txt`]);
  git(repo, ['commit', '-m', `feat: pr ${pr}`]);
  const headSha = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['push', 'origin', `HEAD:refs/pull/${pr}/head`]);
  git(repo, ['checkout', 'main']);
  return { repo, headSha };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONTROL-PLANE-FENCED-WRITES',
    title: 'Land control plane writes carry HQ lease generation and reject lower generations',
    async run(ctx) {
      const root = ctx.universeRoot;
      const stateRoot = join(root, 'state');
      const leasePath = join(root, 'arbiter', 'lease.json');
      let nowSec = 1_700_000_000;
      const store = fileLeaseStore(leasePath, () => nowSec);
      const hostDeps = (host: string): HqDeps => ({
        config: { hostName: host, arbiter: 'arbiter-sim', standby: LEADER_B, ttlSeconds: 1500 },
        store,
        now: () => nowSec,
        hostPath: join(root, `${host}.host`),
        localPath: join(root, `${host}.local.json`),
        seenPath: join(root, `${host}.seen`),
        log: () => {},
      });

      const aDeps = hostDeps(LEADER_A);
      const bDeps = hostDeps(LEADER_B);

      // 1. Leader A acquires lease (generation 1) and writes queue + ledger row.
      const acqA = hqLease('acquire', aDeps);
      if (!acqA.ok || acqA.record?.generation !== 1) {
        return simWorldFailure('lease-setup', `leader A acquire failed: ${JSON.stringify(acqA)}`);
      }
      const queueFile = join(stateRoot, 'land-graph', 'train', 'hq-lane.queue');
      mkdirSync(join(stateRoot, 'land-graph', 'train'), { recursive: true });
      writeFileSync(queueFile, '');
      writeFileSync(`${queueFile}.lk`, '');
      writeFileSync(`${queueFile}.lock`, '');

      const enqA = enqueueCanonical(queueFile, { pr: PR_NUM, note: 'queued-by-A' }, { stateRoot, hqDeps: aDeps });
      if (!enqA.ok) return simWorldFailure('leader-a-queue', `expected A queue write to succeed: ${enqA.reason}`);
      appendLedger(stateRoot, {
        at: '2026-12-25T00:00:00Z',
        pr: PR_NUM,
        head: 'a'.repeat(40),
        mode: 'live',
        event: 'landing',
        why: 'leader A boarding',
      }, { hqDeps: aDeps });

      // 2. Leader A -> Leader B handoff (simulated startup/handoff gap = 2s <= 5s).
      const handoffStart = nowSec;
      const relA = hqLease('release', aDeps, { expectedHolder: LEADER_A, expectedGeneration: 1 });
      if (!relA.ok) return simWorldFailure('handoff-release', `leader A release failed: ${relA.reason}`);
      nowSec += HANDOFF_GAP_SEC;
      const acqB = hqLease('acquire', bDeps);
      if (!acqB.ok || acqB.record?.generation !== 2) {
        return simWorldFailure('handoff-acquire', `leader B acquire failed: ${JSON.stringify(acqB)}`);
      }
      const handoffGapSec = nowSec - handoffStart;

      // 3. Leader B (generation 2) performs queue, merge, and ledger writes.
      const { repo, headSha } = setupPrRepo(root, PR_NUM);
      const ghMergeCalls: string[] = [];
      const gh = (_repo: string, args: readonly string[]) => {
        ghMergeCalls.push(args.join(' '));
        return { ok: true, status: 0, stdout: 'merged\n', stderr: '' };
      };

      const enqB = enqueueCanonical(queueFile, { pr: PR_NUM, note: 'boarded-by-B' }, { stateRoot, hqDeps: bDeps });
      if (!enqB.ok) return simWorldFailure('leader-b-queue', `expected B queue write to succeed: ${enqB.reason}`);

      const mergeB = executeDirectLandGitFirst({
        repo,
        pr: PR_NUM,
        expectedHead: headSha,
        stateRoot,
        snapshotRow: null,
        hqDeps: bDeps,
        gh,
      });
      if (!mergeB.ok || mergeB.generation !== 2) {
        return simWorldFailure('leader-b-merge', `expected B merge at gen 2: ${JSON.stringify(mergeB)}`);
      }

      appendLedger(stateRoot, {
        at: '2026-12-25T00:00:02Z',
        pr: PR_NUM,
        head: headSha,
        mode: 'live',
        event: 'landed',
        why: 'leader B landed',
      }, { hqDeps: bDeps });

      // 4. Inject late write from Leader A (stale generation 1) across control-plane doors.
      let lateRejections = 0;
      const lateMerge = executeDirectLandGitFirst({
        repo,
        pr: PR_NUM,
        expectedHead: headSha,
        stateRoot,
        snapshotRow: null,
        hqDeps: aDeps,
        generation: 1,
        gh,
      });
      if (!lateMerge.ok) lateRejections += 1;

      const lateQueueTextBefore = readFileSync(queueFile, 'utf8');
      const lateQueue = enqueueCanonical(queueFile, { pr: PR_NUM, note: 'late-from-A' }, { stateRoot, generation: 1 });
      const lateQueueTextAfter = readFileSync(queueFile, 'utf8');

      const ledgerCountBeforeLate = readLedger(stateRoot).length;
      let lateLedgerRejected = false;
      try {
        appendLedger(stateRoot, {
          at: '2026-12-25T00:00:03Z',
          pr: PR_NUM,
          head: headSha,
          mode: 'live',
          event: 'landed',
          why: 'late A duplicate landing',
          generation: 1,
        });
      } catch {
        lateLedgerRejected = true;
      }
      const ledgerCountAfterLate = readLedger(stateRoot).length;

      // E1 edge: missing/zero generation rejected with 0 state change.
      const zeroGenQueue = enqueueCanonical(queueFile, { pr: PR_NUM, note: 'zero-gen' }, { stateRoot, generation: 0 });
      const queueAfterZeroGen = readFileSync(queueFile, 'utf8');

      // E1 edges: exercise each shipped write door against an out-of-contract input. Every fixture has all three
      // control-plane files so the assertion catches a partial write, not merely a failed return value.
      const edgeFiles = (edgeRoot: string): string[] => [
        join(edgeRoot, 'land-graph', 'train', 'hq-lane.queue'),
        join(edgeRoot, 'land-graph', 'ledger.jsonl'),
        join(edgeRoot, 'hq', 'control-plane-fence.json'),
      ];
      const edgeSnapshot = (edgeRoot: string): string => edgeFiles(edgeRoot).map(file => {
        if (!existsSync(file)) return `${file}:<missing>`;
        return `${file}:${readFileSync(file, 'utf8')}`;
      }).join('|');
      const makeEdgeRoot = (name: string, fence: string, ledger: string): string => {
        const edge = join(root, `e1-${name}`);
        mkdirSync(join(edge, 'land-graph', 'train'), { recursive: true });
        mkdirSync(join(edge, 'hq'), { recursive: true });
        writeFileSync(join(edge, 'land-graph', 'train', 'hq-lane.queue'), '# hq-lease-generation: 2\n48101|edge-stable\n');
        writeFileSync(join(edge, 'land-graph', 'train', 'hq-lane.queue.lk'), '');
        writeFileSync(join(edge, 'land-graph', 'train', 'hq-lane.queue.lock'), '');
        writeFileSync(join(edge, 'land-graph', 'ledger.jsonl'), ledger);
        writeFileSync(join(edge, 'hq', 'control-plane-fence.json'), fence);
        return edge;
      };
      const edgeFailures: string[] = [];
      const edgeResults: { label: string; reason: string; unchanged: boolean }[] = [];
      const checkEdge = (label: string, edge: string, operation: () => unknown): void => {
        const before = edgeSnapshot(edge);
        let reason = '';
        try {
          const result = operation();
          if (result && typeof result === 'object' && 'reason' in result && typeof result.reason === 'string') reason = result.reason;
          else if (result && typeof result === 'object' && 'ok' in result && result.ok === false) reason = 'operation returned failure without a reason';
          else reason = 'operation returned success without a refusal reason';
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
        const unchanged = before === edgeSnapshot(edge);
        edgeResults.push({ label, reason, unchanged });
        if (!reason.trim() || /[\r\n]/u.test(reason.trim()) || !unchanged) {
          edgeFailures.push(`E1 ${label}: expected non-empty single-line reason and zero diff; observed reason=${JSON.stringify(reason)} stateChanged=${!unchanged}`);
        }
      };
      const stableEdgeLedger = JSON.stringify({ at: '2026-12-25T00:00:00Z', pr: PR_NUM, head: headSha, mode: 'live', event: 'landing', why: 'edge fixture', generation: 2 }) + '\n';
      const emptyLedgerFence = makeEdgeRoot('empty-ledger-fence', '', '');
      checkEdge('empty ledger and empty fence', emptyLedgerFence, () => {
        appendLedger(emptyLedgerFence, {
          at: '2026-12-25T00:00:04Z', pr: PR_NUM, head: headSha, mode: 'live', event: 'landing', why: 'must refuse', generation: 2,
        });
      });
      const invalidPrEdge = makeEdgeRoot('invalid-pr', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      checkEdge('unknown PR id', invalidPrEdge, () => executeDirectLandGitFirst({
        repo, pr: 99999, expectedHead: headSha, stateRoot: invalidPrEdge, snapshotRow: null, hqDeps: bDeps,
        gh: () => ({ ok: true, status: 0, stdout: 'must not run\n', stderr: '' }),
      }));
      const unreadableLeaseEdge = makeEdgeRoot('unreadable-lease', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      const unreadableLeaseDeps: HqDeps = {
        ...bDeps,
        store: { read: () => { throw new Error('lease response unavailable'); }, cas: () => false },
      };
      checkEdge('unreadable lease response', unreadableLeaseEdge, () => enqueueCanonical(
        join(unreadableLeaseEdge, 'land-graph', 'train', 'hq-lane.queue'), { pr: PR_NUM, note: 'must refuse' },
        { stateRoot: unreadableLeaseEdge, hqDeps: unreadableLeaseDeps },
      ));
      const unresponsiveGhEdge = makeEdgeRoot('unresponsive-gh', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      checkEdge('unresponsive gh response', unresponsiveGhEdge, () => executeDirectLandGitFirst({
        repo, pr: PR_NUM, expectedHead: headSha, stateRoot: unresponsiveGhEdge, snapshotRow: null, hqDeps: bDeps,
        gh: () => ({ ok: false, status: null, stdout: '', stderr: '' }),
      }));
      const deniedGhEdge = makeEdgeRoot('denied-gh', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      checkEdge('gh permission denied', deniedGhEdge, () => executeDirectLandGitFirst({
        repo, pr: PR_NUM, expectedHead: headSha, stateRoot: deniedGhEdge, snapshotRow: null, hqDeps: bDeps,
        gh: () => ({ ok: false, status: 403, stdout: '', stderr: 'permission denied' }),
      }));
      const nonHolderEdge = makeEdgeRoot('non-holder', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      checkEdge('non-holder write', nonHolderEdge, () => enqueueCanonical(
        join(nonHolderEdge, 'land-graph', 'train', 'hq-lane.queue'), { pr: PR_NUM, note: 'must refuse' },
        { stateRoot: nonHolderEdge, hqDeps: aDeps },
      ));
      const expiredLeaseEdge = makeEdgeRoot('expired-lease', JSON.stringify({ latestGeneration: 2, holder: LEADER_B }) + '\n', stableEdgeLedger);
      const expiredLeaseDeps: HqDeps = { ...bDeps, store: fileLeaseStore(leasePath, () => nowSec + 2_000) };
      checkEdge('expired lease write', expiredLeaseEdge, () => enqueueCanonical(
        join(expiredLeaseEdge, 'land-graph', 'train', 'hq-lane.queue'), { pr: PR_NUM, note: 'must refuse' },
        { stateRoot: expiredLeaseEdge, hqDeps: expiredLeaseDeps },
      ));

      const fenceState = readControlPlaneFence(join(stateRoot, 'hq', 'control-plane-fence.json'));
      const ledgerRows = readLedger(stateRoot);
      const landedRows = ledgerRows.filter(r => r.event === 'landed' && r.pr === PR_NUM);
      const duplicateLandings = Math.max(0, ghMergeCalls.length - 1) + Math.max(0, landedRows.length - 1);

      ctx.recorder.event('control-plane-fenced-writes', {
        lateRejections,
        duplicateLandings,
        ghMergeCount: ghMergeCalls.length,
        landedLedgerCount: landedRows.length,
        handoffGapSec,
        startupSec: STARTUP_SEC,
        lateQueueOk: lateQueue.ok,
        lateLedgerRejected,
        zeroGenRejected: !zeroGenQueue.ok,
        edgeCount: edgeResults.length,
        edgeReasonsSingleLine: edgeResults.every(edge => edge.reason.trim().length > 0 && !/[\r\n]/u.test(edge.reason)),
        edgeFilesUnchanged: edgeResults.every(edge => edge.unchanged),
        edgeResults,
        latestGeneration: fenceState.ok ? fenceState.state?.latestGeneration : null,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: 1,
        hints: 0,
        calls: ghMergeCalls.length,
        timeMs: handoffGapSec * 1000,
      });

      const diffs: string[] = [];
      if (lateRejections !== 1) diffs.push(`late merge rejections: expected 1, observed ${lateRejections}`);
      if (duplicateLandings !== 0) diffs.push(`duplicate landings: expected 0, observed ${duplicateLandings}`);
      if (ghMergeCalls.length !== 1) diffs.push(`gh merge calls: expected 1, observed ${ghMergeCalls.length}`);
      if (handoffGapSec > STARTUP_SEC) diffs.push(`handoff gap: expected <= ${STARTUP_SEC}s, observed ${handoffGapSec}s`);
      if (lateQueue.ok || lateQueueTextBefore !== lateQueueTextAfter) diffs.push('late queue write from A was not rejected cleanly');
      if (!lateLedgerRejected || ledgerCountBeforeLate !== ledgerCountAfterLate) diffs.push('late ledger write from A was not rejected cleanly');
      if (zeroGenQueue.ok || queueAfterZeroGen !== lateQueueTextAfter) diffs.push('zero-generation queue write was not rejected cleanly');
      diffs.push(...edgeFailures);
      if (!lateQueueTextBefore.startsWith('# hq-lease-generation: 2\n')) diffs.push('queue file did not carry generation 2');
      if (landedRows[0]?.generation !== 2) diffs.push(`landed ledger row generation: expected 2, observed ${String(landedRows[0]?.generation)}`);
      if (!fenceState.ok || fenceState.state?.latestGeneration !== 2) diffs.push(`fence latestGeneration: expected 2, observed ${JSON.stringify(fenceState)}`);
      if (!existsSync(join(stateRoot, 'hq', 'control-plane-fence.json'))) diffs.push('fence state file missing');

      if (diffs.length > 0) {
        return simWorldFailure('control-plane-fenced-writes', diffs.join('\n'));
      }
      return { ok: true };
    },
  },
];
