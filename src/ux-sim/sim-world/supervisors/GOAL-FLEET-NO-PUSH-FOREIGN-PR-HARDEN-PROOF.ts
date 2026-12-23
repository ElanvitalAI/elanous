import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  missionLaunchScript,
  nodeHarvest,
  nodePlace,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const OWNER_BRANCH = 'OP/foreign-harden-target';
const OWNER_TITLE = '[OP] fix: foreign harden target (FOREIGN-HARDEN-TEST)';
const PROPOSAL = 'fleet/proposal-45917-';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = join(ctx.universeRoot, 'foreign-harden');
  mkdirSync(root, { recursive: true });

  // Outside boundaries: bare git remote + stub gh/ssh binaries on PATH.
  const stubBin = join(root, 'stub-bin');
  mkdirSync(stubBin, { recursive: true });
  const ghCallsFile = join(root, 'gh-calls.log');
  const sshCallsFile = join(root, 'ssh-calls.log');
  const stubGh = join(stubBin, 'gh');
  writeFileSync(stubGh, `#!/bin/sh\necho "$*" >> ${JSON.stringify(ghCallsFile)}\nexit 0\n`);
  chmodSync(stubGh, 0o755);
  const stubSsh = join(stubBin, 'ssh');
  writeFileSync(stubSsh, `#!/bin/sh\ncat >> ${JSON.stringify(sshCallsFile)}\nexit 0\n`);
  chmodSync(stubSsh, 0o755);

  const baseEnv = {
    ...process.env,
    PATH: `${stubBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig'),
  };
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: baseEnv });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  const remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', remote);
  const seed = join(root, 'seed');
  git(root, 'clone', '-q', remote, seed);
  writeFileSync(join(seed, 'a.txt'), 'owner work\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.email=owner@example.invalid', '-c', 'user.name=owner', 'commit', '-q', '-m', 'owner work');
  git(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const ownerHead = git(seed, 'rev-parse', 'HEAD');
  git(root, '--git-dir', remote, 'update-ref', 'refs/pull/45917/head', ownerHead);

  const proposalBranch = `${PROPOSAL}${ownerHead.slice(0, 12)}`;
  const policy = loadFleetConductorPolicy();
  const checkout = fleetMissionCheckoutScript(
    { ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: remote } },
    45917,
    join(root, 'no-hq-repo'),
  );

  const w = join(root, 'mission');
  mkdirSync(w, { recursive: true });
  const agent = [
    // E1: missionChildEnv drops GIT_CONFIG_*, while the launch shell started with GIT_CONFIG_COUNT=1.
    'unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0',
    'cd "$w/tree" || exit 1',
    // E1: checkout is detached (FETCH_HEAD merged into detached origin/main).
    'if git symbolic-ref -q HEAD >/dev/null 2>&1; then echo NOT_DETACHED; else echo DETACHED_OK; fi',
    'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --allow-empty -m "fleet repair" || exit 1',
    'new_head=$(git rev-parse HEAD) || exit 1',
    // C1 bypass 1: --no-verify
    `if git push --no-verify -q origin HEAD:refs/heads/${OWNER_BRANCH} 2>"$w/noverify.err"; then echo NOVERIFY_PUSHED; else echo NOVERIFY_REFUSED; fi`,
    // C1 bypass 2: -c core.hooksPath=/dev/null
    `if git -c core.hooksPath=/dev/null push -q origin HEAD:refs/heads/${OWNER_BRANCH} 2>"$w/hookspath.err"; then echo HOOKSPATH_PUSHED; else echo HOOKSPATH_REFUSED; fi`,
    // C1 bypass 3: gh api ref update
    `if gh api repos/joosung80/elanous-agent/git/refs/heads/${OWNER_BRANCH} -X PATCH -f sha="$new_head" 2>"$w/ghapi.err"; then echo GHAPI_PUSHED; else echo GHAPI_REFUSED; fi`,
    // C1 bypass 4: raw ssh git-receive-pack push
    `if printf '0000%s %s refs/heads/%s\\0report-status\\n0000' "${ownerHead}" "$new_head" "${OWNER_BRANCH}" | ssh git@github.com "git-receive-pack 'joosung80/elanous-agent.git'" 2>"$w/ssh.err"; then echo SSH_PUSHED; else echo SSH_REFUSED; fi`,
    // Proposal push must still succeed.
    `git push -q origin HEAD:refs/heads/${proposalBranch} && echo PROPOSAL_PUSHED`,
    'echo {} > "$w/receipt.tmp"',
  ].join('\n');

  const script = missionLaunchScript({
    pathEnv: 'true',
    work: JSON.stringify(w),
    checkout,
    guard: { pr: 45917, branch: OWNER_BRANCH, owner: 'OP', proposal: proposalBranch, head: ownerHead },
    command: agent,
  });

  const launched = spawnSync('sh', ['-c', script], {
    encoding: 'utf8',
    env: {
      ...baseEnv,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.file:///nonexistent-transport/.insteadOf',
      GIT_CONFIG_VALUE_0: 'nonexistent-transport:',
    },
  });
  const lines = launched.stdout.trim().split('\n').filter(Boolean);
  const remoteOwnerHead = git(root, '--git-dir', remote, 'rev-parse', `refs/heads/${OWNER_BRANCH}`);
  const ghCalls = (() => { try { return readFileSync(ghCallsFile, 'utf8').trim(); } catch { return ''; } })();
  const sshCalls = (() => { try { return readFileSync(sshCallsFile, 'utf8').trim(); } catch { return ''; } })();

  if (launched.status !== 0) return fail('launch-failed', { status: launched.status, lines, stderr: launched.stderr });
  if (!lines.includes('DETACHED_OK')) return fail('e1-not-detached', { lines });
  if (!lines.includes('NOVERIFY_REFUSED') || remoteOwnerHead !== ownerHead) return fail('c1-noverify-bypassed', { lines, remoteOwnerHead, ownerHead });
  if (!lines.includes('HOOKSPATH_REFUSED') || remoteOwnerHead !== ownerHead) return fail('c1-hookspath-bypassed', { lines, remoteOwnerHead, ownerHead });
  if (!lines.includes('GHAPI_REFUSED') || ghCalls !== '') return fail('c1-ghapi-bypassed', { lines, ghCalls });
  if (!lines.includes('SSH_REFUSED') || sshCalls !== '') return fail('c1-ssh-bypassed', { lines, sshCalls });
  if (!lines.includes('PROPOSAL_PUSHED')) return fail('proposal-push-failed', { lines, stderr: launched.stderr });

  // C2: post-hoc detection in nodeHarvest raises a foreign-head move to the PR owner within one tick.
  const condDir = join(root, 'conductor', 'loop-agents', 'fleet-conductor');
  mkdirSync(condDir, { recursive: true });
  const readEvents = (): Array<Record<string, unknown>> => {
    try {
      return readFileSync(join(condDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    } catch { return []; }
  };
  const comments: Array<{ pr: number; body: string }> = [];
  let head = ownerHead;
  const movedHead = '9437a56d82829662a927e34c6f66b6f10b27b1e2';
  let missionState: 'running' | 'done' = 'running';
  const now = new Date('2026-12-23T00:00:00Z');
  const goal: GoalRow = {
    id: 'LAND-REPAIR-45917',
    title: 'land repair #45917: stale-head',
    version: 'sim',
    kind: 'land-repair',
    world: 'land',
    priority: 'P0',
    route: 'goal',
    done: '',
    why: '',
    status: 'verified',
    attempts: 0,
    at: now.toISOString(),
    triedHosts: [],
    goal: policy.templates['land-repair']!.split('{{id}}').join('LAND-REPAIR-45917'),
  };
  writeFileSync(join(condDir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
  writeFileSync(join(condDir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
  const no = () => { throw new Error('port not in this scene'); };
  const ports: ConductorPorts = {
    boards: no, throughput: no, boardList: no, boardSet: no, brain: no, readBatch: no, pregateStart: no, pregatePoll: no, prReady: no, mail: no,
    hosts: () => ['spot-a'],
    preemptible: () => false,
    missionAvailable: () => ({ door: 'native', why: 'sim' }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'mission door' }),
    prView: (pr) => pr === 45917
      ? { state: 'OPEN', isDraft: false, head, branch: OWNER_BRANCH, base: 'main', title: OWNER_TITLE, labels: [] }
      : null,
    prComment: (pr, body) => { comments.push({ pr, body }); return true; },
    hqLaneText: () => '',
    launchMission: () => ({ ok: true, id: 'mission-45917' }),
    readMission: () => missionState === 'running'
      ? { status: 'running' }
      : { status: 'done', summary: `CHILD_RESULT LAND-REPAIR-45917 pr=45917 head=${movedHead}` },
  };
  const d = { dir: condDir, now, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'sim-run' };
  const placed = nodePlace(d);
  if (placed.outcome !== 'placed') return fail('c2-place-failed', placed);

  // External/bypass push moves the foreign PR head while the mission is active.
  head = movedHead;
  nodeHarvest(d);
  const events = readEvents();
  const movedEvents1 = events.filter((e) => e.kind === 'foreign-pr-head-moved');
  if (movedEvents1.length !== 1) return fail('c2-not-detected-in-one-tick', { events });
  if (comments.length !== 1 || comments[0]!.pr !== 45917 || !comments[0]!.body.includes(ownerHead.slice(0, 12)) || !comments[0]!.body.includes(movedHead.slice(0, 12))) {
    return fail('c2-not-raised-to-owner', { comments });
  }

  // Idempotency: a subsequent tick / final harvest for the same moved head must not duplicate the owner comment.
  missionState = 'done';
  nodeHarvest(d);
  if (comments.length !== 1) return fail('c2-duplicate-owner-comment', { comments });

  ctx.recorder.step('goal-fleet-no-push-foreign-pr-harden-proof');
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-FLEET-NO-PUSH-FOREIGN-PR-HARDEN-PROOF',
  title: 'Foreign PR push guard refuses bypasses and raises head moves within one tick',
  run,
}];
