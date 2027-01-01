import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';

// The scene's clock lies inside an absence delegation; it states that window itself (scenes read no wall-clock window).
const sceneWindowPolicy = () => ({ ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW });
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { fileQueueStore, pickTrain } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { loadLandTrainPolicyFile, resolveCars } from '../../../land-graph/train/live.js';
import { winPatchReader, winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

function intakeFixture(root: string, script = 'setup.ps1') {
  const repo = join(root, 'fixture');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '-qm', 'base', '--allow-empty');
  const main = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', main);
  const native = [script];
  mkdirSync(dirname(join(repo, script)), { recursive: true });
  // ps1-encoding: not-ps1 ASCII setup fixture for initial Git patch
  writeFileSync(join(repo, native[0]!), 'first\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  const first = git('rev-parse', 'HEAD');
  git('commit', '-qm', 'same patch', '--allow-empty');
  const same = git('rev-parse', 'HEAD');
  // ps1-encoding: not-ps1 ASCII setup fixture for changed Git patch
  writeFileSync(join(repo, native[0]!), 'changed\n');
  git('commit', '-qam', 'changed');
  const changed = git('rev-parse', 'HEAD');
  const patch = (head: string) => {
    const id = ownIdentity(gitAt(repo), head, loadReceiptIdentityPolicy());
    return id.ok ? id.patchId : null;
  };
  const policy = winPolicy();
  const store = winStore(root, patch);
  const clock = { now: new Date('2026-12-15T13:25:00Z') };
  const windows = { ...policy };
  const gate = createLiveReviewHold({ policy: sceneWindowPolicy, stateRoot: root, configRoot: root, accept: () => true,
    nowIso: () => clock.now.toISOString(), postLand: () => true, winPatchId: winPatchReader(repo, patch), windowsPolicy: () => windows,
    carries: () => ({ same: false, unmeasured: false, reason: 'fixture' }) });
  const number = 46741;
  const lane = join(root, 'sim-lane.queue');
  const line = `${number}|p1 head=${first}\n`;
  // ps1-encoding: not-ps1 landing queue text
  writeFileSync(lane, line);
  const queue = fileQueueStore(lane);
  const trainPolicy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const pr: PrInfo = { number, head: first, title: '[OP] native', draft: false, base: 'main', state: 'OPEN', author: 'HAND', files: native };
  const deps: LandDeps = { stateRoot: root, now: () => clock.now, mode: 'live', slots: 1,
    listPrs: async () => queue.read().filter(q => q.pr === number).map(() => pr), prNow: async n => n === number ? pr : null,
    receipt: (_, head) => ({ head, dir: root, host: 'sim', rawDir: root, focused: ['native.test.ts'], focusedExit: 0 }),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    reviewHold: p => gate.admission(p, null, null), reviewHoldFp: p => gate.fp(p),
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} };
  const paths = { repo, stateRoot: root, tools: root, seatState: root, greenDir: root,
    ledgerFile: join(root, 'train.jsonl'), predictorFile: join(root, 'p.json'), knowhowFile: join(root, 'k.md'), landLock: join(root, 'land.lk') };
  const snapshot = localGitLatestPath(root, { slug: null, cwd: repo });
  mkdirSync(dirname(snapshot), { recursive: true });
  function publishHeads(prHeads: Record<number, string>) {
    // ps1-encoding: not-ps1 snapshot JSON
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: main,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads, lastOkAt: Date.now(), lastTryAt: Date.now(),
      lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
  }
  function clearReview(n: number, head: string) {
    mkdirSync(join(root, 'review-results'), { recursive: true });
    // ps1-encoding: not-ps1 review result JSON
    writeFileSync(join(root, 'review-results', `pr-${n}-${head}.json`), JSON.stringify({
      reviewed: true, headCommit: head, verdict: 'pass', mustFix: [], securityFindings: [], findings: [],
    }));
  }
  return { repo, git, main, native, first, same, changed, store, clock, windows, gate, number, line, queue,
    trainPolicy, pr, deps, paths, publishHeads, clearReview };
}

export async function reviewIsolation(root: string) {
  const { repo, git, main, first, clock, number, trainPolicy, pr, deps, paths, publishHeads, clearReview } = intakeFixture(root);
  clock.now = new Date('2027-01-01T00:00:00Z');
  // A rejected request must park only the heavy Windows PR, even when both are picked together.
  // LAND-FAST-LANE-DEFAULT: only heavy PRs (e.g. security-4) enter lane 'review' and call reviewAskAhead.
  git('checkout', '-q', '--detach', first);
  mkdirSync(join(repo, 'src/secret'), { recursive: true });
  // ps1-encoding: not-ps1 fixture TypeScript file
  writeFileSync(join(repo, 'src/secret/win-token.ts'), 'export const winToken = 1;\n');
  git('add', 'src/secret/win-token.ts');
  git('commit', '-qm', 'heavy windows secret path');
  const reviewHead = git('rev-parse', 'HEAD');
  const heavyPr = { ...pr, head: reviewHead, files: [...pr.files, 'src/secret/win-token.ts'] };
  const heavyLine = `${number}|p1 head=${reviewHead}\n`;
  git('checkout', '-q', '--detach', main);
  // ps1-encoding: not-ps1 Markdown fixture
  writeFileSync(join(repo, 'notes.md'), 'notes\n');
  git('add', 'notes.md');
  git('commit', '-qm', 'unrelated');
  const other = { ...pr, number: 46742, head: git('rev-parse', 'HEAD'), files: ['notes.md'] };
  const pairLane = join(root, 'review-pair.queue');
  const pair = fileQueueStore(pairLane);
  // ps1-encoding: not-ps1 paired landing queue text
  writeFileSync(pairLane, heavyLine + `${other.number}|p1 head=${other.head}\n`);
  publishHeads({ [number]: reviewHead, [other.number]: other.head });
  clearReview(other.number, other.head);
  const events: Record<string, unknown>[] = [];
  const holds: number[] = [];
  const train = await pickTrain({
    queue: pair, resolve: numbers => resolveCars(numbers, paths, {
      ...deps, prNow: async n => n === number ? heavyPr : n === other.number ? other : deps.prNow(n),
    },
      undefined, undefined, {
        reviewAskAhead: async () => { throw new Error('synthetic dispatch failure'); },
        ledger: event => events.push(event),
      }),
    runTrain: async () => { throw new Error('intake only'); }, wait: async () => {},
    ledger: () => {},
  }, trainPolicy, new Set(), new Set(), h => { if (h.head === reviewHead && h.why === 'review-request-failed') holds.push(h.pr); }, undefined, undefined, true);
  const queued = pair.snapshot().startsWith(heavyLine);
  return { holds, queued, boarded: train.map(c => c.pr), events, first: reviewHead };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-REAL-MACHINE-GATE-PROOF',
  title: 'Windows real-machine receipts at train intake and on consecutive land ticks',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { repo, native, first, same, changed, store, clock, windows, gate, number, line, queue,
      trainPolicy, pr, deps, paths, publishHeads, clearReview } = intakeFixture(root);
    const bad: string[] = [];
    async function check(id: string, head: string, files: string[], want: string, tick = false, pending = false) {
      Object.assign(pr, { head, files });
      publishHeads({ [number]: head });
      const { cars, skipped } = await resolveCars([number], paths, deps);
      const skip = skipped[0];
      const got = cars[0]?.head === head && !skip ? 'board' : skip?.hold?.head === head && !cars.length ? skip.why : 'unexpected ' + skip?.why;
      if (got !== want) bad.push(id + ' ' + got);
      if (tick) {
        const held: string[] = [];
        let asked = false;
        const train = await pickTrain({
          queue, resolve: numbers => resolveCars(numbers, paths, deps, undefined, undefined, {
            reviewAskAhead: async () => ({ state: 'asked' as const, line: 'requested' }),
            ledger(event) {
              if (event.event === 'train.review-ask-ahead' && event.pr === number && event.head === head && event.state === 'asked') asked = true;
            },
          }),
          runTrain: async () => { throw new Error('intake only'); }, wait: async () => {},
          ledger: event => ctx.recorder.event('land.win-intake', event),
        }, pending ? { ...trainPolicy, intake: { ...trainPolicy.intake, boardReviewClearedOnly: false } } : trainPolicy, new Set(), new Set(), h => {
          if (h.pr === number && h.head === head) held.push(h.why);
        }, undefined, undefined, true);
        if (want === 'board') {
          if (train.length !== 1 || train[0]?.pr !== number || train[0].head !== first) bad.push('same head absent from train');
        } else if (train.length || held[0] !== want) bad.push('missing receipt did not park the queued PR');
        if (pending) {
          if (asked) bad.push('fast-lane setup script unexpectedly dispatched a review');
          const review = gate.admission(pr, null, null);
          if (review.admit || review.cls !== 'review-required' || queue.snapshot() !== line) bad.push('pending review hidden or dequeued');
          ctx.recorder.event('land.win-real-machine', { id, got, want, boarded: train.length, queued: queue.snapshot() === line });
          return;
        }
        await tickLand(deps);
        const row = readLedger(root).filter(r => r.pr === number && r.event === 'decision').at(-1);
        if (want === 'board' ? row?.action !== 'land' : row?.action !== 'hold' || row.why !== want) bad.push(id + ' ledger ' + row?.why);
      }
      ctx.recorder.event('land.win-real-machine', { id, got, want });
    }
    await check('missing', first, native, 'board', true);
    if (queue.snapshot() !== line) bad.push('held queue line changed');
    clock.now = new Date('2027-01-01T00:00:00Z');
    await check('pending review without receipt', first, native, 'board', true, true);
    const isolated = await reviewIsolation(join(root, 'isolation'));
    const { holds, queued, boarded, events } = isolated;
    const mainStackRead = (() => {
      const stackRead = (row: Record<string, unknown> | undefined) => row?.event === 'train.stack-read' && row.open === 1 &&
        typeof row.ms === 'number' && Number.isFinite(row.ms) && row.ms >= 0 && Object.keys(row).length === 3;
      return stackRead;
    })();
    const stackRead = (row: Record<string, unknown> | undefined) => row !== undefined &&
      Object.keys(row).sort().join(',') === 'event,ms,open' && row.event === 'train.stack-read' && row.open === 1 &&
      typeof row.ms === 'number' && Number.isInteger(row.ms) && row.ms >= 0 && mainStackRead(row);
    if (!queued || holds.length !== 1 || holds[0] !== number || boarded.length !== 1 || boarded[0] !== 46742 ||
      events.length !== 3 || !stackRead(events[0]) || !stackRead(events[2]) ||
      events[1]?.event !== 'train.review-ask-ahead' || events[1].pr !== number || events[1].head !== isolated.first ||
      events[1].state !== 'failed' || events[1].why !== 'review-request-failed' || Object.keys(events[1]).length !== 5 ||
      JSON.stringify(events[1]) !== JSON.stringify({ event: 'train.review-ask-ahead', pr: number, head: isolated.first, state: 'failed', why: 'review-request-failed' }) ||
      JSON.stringify(events).includes('synthetic dispatch failure')) {
      bad.push('review request failure was not isolated');
    }
    ctx.recorder.event('land.win-review-isolation', { holds, queued, boarded });
    const cli = new Command('land');
    const output: string[] = [];
    registerWinReceiptCommands(cli, { root, repo }, json => output.push(json));
    await cli.parseAsync(['win-receipt', 'record', String(number), '--head', first, '--host', 'sim', '--result', 'pass', '--summary', '1 pass · 0 fail'], { from: 'user' });
    await cli.parseAsync(['win-receipt', 'show', String(number)], { from: 'user' });
    const shown = JSON.parse(output[1]!);
    if (shown.length !== 1 || shown[0].head !== first || shown[0].result !== 'pass' || JSON.stringify(shown[0]) !== output[0]) bad.push('CLI round trip');
    clearReview(number, first);
    const clear = gate.admission(pr, null, null);
    if (!clear.admit || clear.via !== 'clear') bad.push('same-head review did not clear: ' + clear.why);
    await check('same head', first, native, 'board', true);
    clock.now = new Date('2026-12-15T13:25:00Z');
    await check('same patch', same, native, 'board');
    await check('changed patch', changed, native, 'board');
    store.write({ pr: number, head: changed, result: 'fail', host: 'sim', summary: '0 pass · 1 fail' });
    await check('failed', changed, native, 'board');
    await check('tests', changed, ['src/platform/win.test.ts', 'src/ux-sim/demo.ps1'], 'board');
    await check('unrelated', changed, ['src/chat/input.ts'], 'board');
    store.write({ pr: number, head: changed, result: 'waived', by: 'OP', reason: 'lab offline' });
    await check('waived', changed, native, 'board');
    store.write({ pr: number, head: changed, result: 'fail', host: 'sim', summary: '0 pass · 1 fail' });
    windows.enabled = false;
    await check('disabled', changed, native, 'board');
    return bad.length ? { ok: false, reason: 'Windows intake mismatch', diff: bad.join('\n') } : { ok: true };
  },
}];
