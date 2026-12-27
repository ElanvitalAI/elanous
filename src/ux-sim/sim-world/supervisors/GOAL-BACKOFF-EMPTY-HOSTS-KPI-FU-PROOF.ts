// BACKOFF-EMPTY-HOSTS-KPI-FU (0.4.22 · P1) — follow-up of #48274 (WIN-REAL-MACHINE-STANDING-EXECUTOR).
// core · win-hostless-during-backoff: after a real failure, the only held PR is still inside backoff and the host
// list is empty. runOnce used to skip that PR before target selection and return idle with no queue KPI.
// edge · win-queue-cli-snapshot: `eln land win-receipt queue` reads the external open-PR snapshot. Head change,
// close, and a receipt write move the KPI; the scene never calls winQueueAge itself.
// proc-lifecycle (setsid · double-fork · sync-busy · reaper · windows · inherited-fd): n/a — this cell only reads
// the queue and reports a wait. It starts no process.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runOnce, runnerJournal } from '../../../land-graph/win-receipt-runner.js';
import { snapshotPath, type OpenPrRecord } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { governorHome } from '../../../kit/gh-governor/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

const SLUG = 'sim/win-queue';

function seed(root: string) {
  const repo = join(root, 'repository');
  mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a],
    { cwd: repo, encoding: 'utf8' }).trim();
  const put = (f: string, v: string) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), v); };
  git('init', '-q');
  put('src/ux-sim/simkit/run.ts', 'export {}');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  put('src/platform/win-device.ts', 'export const device = true;');
  put('src/platform/win-device.test.ts', 'test');
  git('add', '-f', '.');
  git('commit', '-qm', 'native');
  return { repo, head: git('rev-parse', 'HEAD'), other: git('rev-parse', 'HEAD~1') };
}

function record(pr: OpenPrRecord, root: string) {
  const target = { slug: SLUG, cwd: root };
  mkdirSync(governorHome(root), { recursive: true });
  writeFileSync(snapshotPath(root, target), JSON.stringify({ v: 1, slug: SLUG, fetchedAt: Date.now(), prs: [pr] }));
}

function openRecord(pr: PrInfo): OpenPrRecord {
  return {
    number: pr.number, headRefOid: pr.head, headRefName: 'sim/native', baseRefName: pr.base, title: pr.title,
    isDraft: pr.draft, state: pr.state, isCrossRepository: false, author: { login: 'sim' },
    labels: (pr.labels ?? []).map(name => ({ name })), files: pr.files.map(path => ({ path })),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF',
  title: 'a backoff-held PR with no host still reports the queue KPI, and the queue command reads the external snapshot',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { repo, head, other } = seed(root);
    const clock = Date.now();
    const heldAt = new Date(clock - 7 * 60_000).toISOString();
    const number = 48274;
    const pr = (state: PrInfo['state'], sha: string): PrInfo => ({
      number, head: sha, files: ['src/platform/win-device.ts'], title: 'native', author: 'OP', base: 'main',
      draft: false, state,
    });
    appendLedger(root, { pr: number, head, at: heldAt, mode: 'live', event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    const journal = runnerJournal(root);
    mkdirSync(dirname(journal), { recursive: true });
    // A real failed attempt, still inside backoff. The host list for this tick is empty.
    appendFileSync(journal, JSON.stringify({ at: new Date(clock - 60_000).toISOString(), pr: number, head, attempt: 1, reason: 'ssh' }) + '\n');
    const open = [pr('OPEN', head)];
    const during = await runOnce({
      root, repo, store: winStore(root, () => head), open: () => open, now: () => clock, hosts: () => [],
    });
    assert.deepEqual(during, { reason: 'no-host', pr: number, head, queued: 1, oldestAgeMin: 7 });

    // The queue command's only PR source is the external snapshot. winQueueAge is not called from this scene.
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousRepo = process.env.GH_REPO;
    setElanousConfigDir(root, 'flag');
    process.env.ELANOUS_STATE_DIR = root;
    process.env.GH_REPO = SLUG;
    resetEffectiveInstanceRoot();
    const bad: string[] = [];
    try {
      writeFileSync(join(root, 'config.json'), JSON.stringify({ land: { graph: { repo: repo } } }));
      const ask = async () => {
        const lines: string[] = [];
        const cli = new Command('land');
        registerWinReceiptCommands(cli, undefined, line => lines.push(line));
        cli.exitOverride();
        await cli.parseAsync(['win-receipt', 'queue'], { from: 'user' });
        return JSON.parse(lines.at(-1) ?? 'null') as { queued: number; oldestAgeMin: number | null };
      };
      record(openRecord(open[0]!), root);
      const waiting = await ask();
      if (waiting.queued !== 1 || waiting.oldestAgeMin !== 7) bad.push('open snapshot ' + JSON.stringify(waiting));
      record(openRecord(pr('OPEN', other)), root);
      const moved = await ask();
      if (moved.queued !== 0 || moved.oldestAgeMin !== null) bad.push('head change ' + JSON.stringify(moved));
      record(openRecord(pr('CLOSED', head)), root);
      const closed = await ask();
      if (closed.queued !== 0 || closed.oldestAgeMin !== null) bad.push('closed ' + JSON.stringify(closed));
      record(openRecord(pr('OPEN', head)), root);
      winStore(root, () => head).write({ pr: number, head, host: head.slice(0, 12), result: 'pass', summary: '1 pass · 0 fail' });
      const receipt = await ask();
      if (receipt.queued !== 0 || receipt.oldestAgeMin !== null) bad.push('receipt ' + JSON.stringify(receipt));
    } finally {
      if (previousRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = previousRepo;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousConfig) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
      resetEffectiveInstanceRoot();
    }
    ctx.recorder.event('win-hostless-during-backoff', { reason: (during as { reason: string }).reason, queued: 1 });
    ctx.recorder.event('win-queue-cli-snapshot', { ok: bad.length === 0 });
    return bad.length ? { ok: false, reason: 'queue snapshot KPI', diff: bad.join('\n') } : { ok: true };
  },
}];
