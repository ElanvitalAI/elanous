// PROMISE-KEPT-HANDS-OFF-ONE-FINISHER — exercise the shipped goal-to-main entry with only git/PR answers faked.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupResource, goalFlowLedger, runGoal } from '../../../land-graph/goal-flow/live.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { readUrgent } from '../../../land-graph/train/urgent.js';
import type { FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HANDS-OFF-ONE-FINISHER',
  title: 'A PR opener exits while one finisher lands and cleans its folder',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'promise-kept-'));
    const repo = join(root, 'repo'), folder = join(root, 'finished-worktree');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-b', 'main');
    mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), 'cleanup:\n  rebuildable_ignored_path_parts:\n    - node_modules\n    - dist\n');
    writeFileSync(join(repo, 'README.md'), 'main\n');
    git(repo, 'add', 'README.md', 'graphs'); git(repo, 'commit', '-m', 'main');
    const origin = join(root, 'origin.git');
    git(root, 'init', '--bare', '-q', origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    const main = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'worktree', 'add', '-q', '-b', 'goal-7', folder, 'main');
    // The opener is a real process that creates a commit and publishes the PR ref before it exits.
    const opener = Bun.spawn(['sh', '-c', "printf 'goal\\n' > goal.txt; git add goal.txt && git -c user.name=Sim -c user.email=sim@example.invalid commit -qm goal && git push -q origin HEAD:refs/pull/7/head"], { cwd: folder, stdout: 'pipe', stderr: 'pipe' });
    const openerError = await new Response(opener.stderr).text();
    const openerExit = await opener.exited;
    if (openerExit !== 0) throw new Error(`opener failed: ${openerError}`);
    const head = git(folder, 'rev-parse', 'HEAD');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    mkdirSync(join(root, 'loop-agents', 'fleet-conductor'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { goal: { id: 'goal', pr: 7, status: 'done', batch: 'batch', worktree: folder } },
      batches: { batch: { state: 'harvested' } },
    }));

    // The gate desk is the external checker; feed it a measured result for this exact head and main.
    const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.now();
    const job = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '7', head, main, protocol: 'preland-importers-v1' } }, now).job;
    const receiptPath = join(root, 'cheap-check.json');
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head, main, rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...job, status: 'done', endedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), result: { rc: 0, receiptPath, outTail: '' } });
    const statusPath = join(root, 'land-rail', 'main-status.json');
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    const recordMain = (sha: string) => writeFileSync(statusPath, JSON.stringify({ head: sha, status: 'green', checkedAt: new Date().toISOString(), failingChecks: [] }));
    recordMain(main);
    let finisherRuns = 0;
    const result = await runGoal(root, repo, { pr: 7, startedBy: 'sim-finisher' }, false, {
      // Only the remote typecheck and review processes are simulated; Git and the goal flow are real.
      exec: async (argv, cwd) => {
        if (argv[0] === 'bun' && argv[1]?.endsWith('/land-checks-remote.ts')) return { rc: 0, out: 'TSC_PREFLIGHT result=passed', err: '' };
        const child = Bun.spawn(argv, { cwd, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
        const [out, err, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        return { rc, out: out.trim(), err: err.trim() };
      },
      spawnElanous: (argv) => {
        if (argv.join(' ') !== 'land review-gate 7 --json') throw new Error('unexpected external review request');
        return Bun.spawn([process.execPath, '-e', `console.log(${JSON.stringify(JSON.stringify({ head, admit: true, via: 'sim-review', why: 'review passed' }))})`], { stdout: 'pipe', stderr: 'pipe', stdin: 'pipe' });
      },
      sleep: async () => {
        const requests = readUrgent(root).filter(row => row.pr === 7 && row.head === head);
        if (!requests.length || finisherRuns) return;
        // The external train receives the product's request and makes one real squash landing.
        finisherRuns++;
        git(repo, 'fetch', '-q', 'origin', 'refs/pull/7/head');
        git(repo, 'merge', '--squash', 'FETCH_HEAD');
        git(repo, 'commit', '-qm', 'Goal (#7)');
        git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
        const landed = git(repo, 'rev-parse', 'HEAD');
        writeFileSync(join(root, 'land-graph', 'system-landings.json'), JSON.stringify({ prs: [7] }));
        recordMain(landed);
      },
    });
    const rows: FlowRow[] = [...result.steps];
    const path = rows.map(row => `${row.node}:${row.outcome}`).join('>');
    const cleanup = rows.filter(row => row.node === 'cleanup');
    const first = { openerExited: openerExit === 0, green: result.green, path, landed: rows.filter(row => row.node === 'land' && row.outcome === 'landed').length, cleanupCode: rows.find(row => row.resource === 'folder')?.code ?? null, cleanupWhy: rows.find(row => row.resource === 'folder')?.why ?? null,
      confirmed: rows.some(row => row.node === 'confirm' && row.outcome === 'ok'),
      oneFinisher: finisherRuns === 1 && readUrgent(root).filter(row => row.pr === 7 && row.head === head).length === 1 && git(repo, 'log', '--first-parent', '--format=%s').split('\n').filter(subject => subject.endsWith('(#7)')).length === 1,
      folderCleared: !existsSync(folder), cleanupRows: cleanup.length };

    // Replaying cleanup is idempotent and fail-closed: it cannot report a second deletion.
    const replay = cleanupResource(root, repo, { pr: 7, head }, 'folder');
    const replayRows = readFileSync(goalFlowLedger(root), 'utf8').trim().split('\n').filter(Boolean);

    // A cut in the middle leaves a dirty checkout untouched rather than losing work.
    const cut = join(root, 'cut-worktree');
    git(repo, 'worktree', 'add', '-q', '-b', 'goal-cut', cut, 'main');
    writeFileSync(join(cut, 'unfinished.txt'), 'unfinished\n');
    writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { goal: { id: 'goal', pr: 7, status: 'done', batch: 'batch', worktree: cut } },
      batches: { batch: { state: 'harvested' } },
    }));
    const cutReceipt = cleanupResource(root, repo, { pr: 7, head }, 'folder');
    const cutKept = existsSync(cut);

    // A worktree containing a Git-ignored local file is retained so the ignored file survives cleanup.
    const ignored = join(root, 'ignored-worktree');
    writeFileSync(join(repo, '.gitignore'), '*.local\n');
    git(repo, 'add', '.gitignore'); git(repo, 'commit', '-m', 'ignore local');
    git(repo, 'worktree', 'add', '-q', '-b', 'goal-ignored', ignored, 'main');
    const ignoredFile = join(ignored, 'secret.local');
    writeFileSync(ignoredFile, 'keep-me\n');
    writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { goal: { id: 'goal', pr: 7, status: 'done', batch: 'batch', worktree: ignored } },
      batches: { batch: { state: 'harvested' } },
    }));
    const ignoredReceipt = cleanupResource(root, repo, { pr: 7, head }, 'folder');
    const ignoredKept = existsSync(ignoredFile) && readFileSync(ignoredFile, 'utf8') === 'keep-me\n';

    ctx.recorder.event('promise-kept.one-finisher', { ...first, replay: replay.outcome, replayCode: replay.code ?? null,
      replayRows: replayRows.length, cut: cutReceipt.outcome, cutKept,
      ignored: ignoredReceipt.outcome, ignoredCode: ignoredReceipt.code ?? null, ignoredKept });
    return first.openerExited && first.green && first.landed === 1 && first.confirmed && first.oneFinisher && first.folderCleared
      && first.cleanupRows === 5 && replay.outcome === 'retained' && replay.code === 'folder-not-owned'
      && replayRows.length === 12 && cutReceipt.outcome === 'retained' && cutReceipt.code === 'folder-holds-files' && cutKept
      && ignoredReceipt.outcome === 'retained' && ignoredReceipt.code === 'folder-holds-files' && ignoredKept
      ? { ok: true } : { ok: false, reason: 'the single finisher path did not land, confirm, and clean exactly once', diff: JSON.stringify({ first, replay, replayRows: replayRows.length, cutReceipt, cutKept, ignoredReceipt, ignoredKept }) };
  },
}];
