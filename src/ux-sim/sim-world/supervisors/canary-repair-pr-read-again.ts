// CANARY-REPAIR-PR-READ-AGAIN: drive the real repair spawn with fake GitHub, git and brain boundaries.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, readRepairPrHead, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { GhCliResult } from '../../../git-fs/gh-cli.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const open = { baseRefOid: sha, headRefName: 'repair/scene', headRefOid: sha, state: 'OPEN', isCrossRepository: false };
const response = (ok: boolean, text: string): GhCliResult => ({ ok, exitCode: ok ? 0 : 1, stdout: Buffer.from(ok ? text : ''), stderr: Buffer.from(ok ? '' : text), maybeTruncated: false });

async function launch(root: string, answers: GhCliResult[]) {
  mkdirSync(root, { recursive: true });
  let reads = 0, starts = 0, goalSeen = '';
  let argvSeen: readonly string[] = [];
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      if (args[0] === 'rev-parse') return `${sha}\n`;
      return '';
    },
    start(argv) {
      starts++;
      argvSeen = argv;
      const feature = argv.indexOf('--feature-file');
      if (feature >= 0 && argv[feature + 1]) goalSeen = readFileSync(argv[feature + 1]!, 'utf8');
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'scene' })}\n`)); child.emit('close', 0); }, 2);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    repairPrHead(pr, repo) { return readRepairPrHead(pr, repo, () => answers[Math.min(reads++, answers.length - 1)]!); },
  };
  const d = createChildHarnessFleetDriver(host, { afterDone: null, env: {} });
  try {
    const s = await d.spawn({ goal: 'repair the PR', owner: 'sim', params: { repo: root, repairPr: 42 } }, loadWorkerFleetPolicy().drivers['child-harness']!, () => {});
    await d.cleanup!(s.ref, loadWorkerFleetPolicy().drivers['child-harness']!);
    return { reads, starts, reason: '', goalSeen, argvSeen };
  } catch (e) { return { reads, starts, reason: String(e), goalSeen, argvSeen }; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-REPAIR-PR-READ-AGAIN', title: 'Retry unreadable repair PR before refusing',
  async run(ctx) {
    const bad = response(false, 'GitHub HTTP 503 service unavailable');
    const recovered = await launch(join(ctx.universeRoot, 'recovered'), [bad, response(true, JSON.stringify(open))]);
    const exhausted = await launch(join(ctx.universeRoot, 'exhausted'), [bad]);
    const forbidden = await launch(join(ctx.universeRoot, 'forbidden'), [response(false, 'GitHub HTTP 403: permission denied for pull request #42')]);
    const gateway = await launch(join(ctx.universeRoot, 'gateway'), [bad, response(false, 'temporary upstream failure'), response(false, 'GitHub HTTP 502: upstream reset\nrequest-id: xyz-42')]);
    const missing = await launch(join(ctx.universeRoot, 'missing'), [response(false, 'Could not resolve to a PullRequest')]);
    const closed = await launch(join(ctx.universeRoot, 'closed'), [response(true, JSON.stringify({ ...open, state: 'CLOSED' }))]);
    ctx.recorder.event('repair-pr-read', { recovered, exhausted, forbidden, gateway, missing, closed });
    if (recovered.reads !== 2 || recovered.starts !== 1 || !recovered.goalSeen.includes('repair the PR') || !recovered.goalSeen.includes('This capsule repairs open PR #42 on its own branch `repair/scene`') || !recovered.argvSeen.includes('--no-open-pr') || recovered.argvSeen[recovered.argvSeen.indexOf('--base') + 1] !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') return simWorldFailure('first failed read must launch the requested repair goal on the PR head', JSON.stringify(recovered));
    if (exhausted.reads !== 3 || exhausted.starts !== 0 || !exhausted.reason.includes('GitHub HTTP 503 service unavailable') || forbidden.reads !== 3 || forbidden.starts !== 0 || !forbidden.reason.includes('GitHub HTTP 403: permission denied for pull request #42') || gateway.reads !== 3 || gateway.starts !== 0 || !gateway.reason.includes('GitHub HTTP 502: upstream reset\nrequest-id: xyz-42')) return simWorldFailure('exhausted reads must preserve each last GitHub response', JSON.stringify({ exhausted, forbidden, gateway }));
    if (missing.reads !== 1 || missing.starts !== 0 || !missing.reason.includes('Could not resolve to a PullRequest') || closed.reads !== 1 || closed.starts !== 0 || !closed.reason.includes('is CLOSED')) return simWorldFailure('missing and closed PRs must stop immediately', JSON.stringify({ missing, closed }));
    return { ok: true };
  },
}];
