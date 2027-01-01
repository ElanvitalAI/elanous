// Done-when: A fleet repair of a PR on hq-lane with a receipt at its head is refused: no mission is launched, the goal is carded with the reason, and the PR head is unchanged.
// Done-when: A fleet repair of a PR another seat owns runs as a proposal. A pre-push hook refuses the owner's branch, the work goes to the fleet/proposal-<pr>-<head> branch and its draft PR, the owner's PR gets one comment and no fleet pregate, and its head and receipt stay.
// Done-when: The fleet's own branch and a PR delegated with delegates:fleet are still repaired on the PR branch.
//
// FLEET-NO-PUSH-FOREIGN-PR (0.4.13 P0 · 12-13 08:2x KST): repair missions pushed 9437a56d8 onto #45880 and #45885 while their [OP]
// owner was still working on them (the train answered «reboard-wait: PR-own diff changed»). The scene drives the REAL nodes
// (src/kit/fleet-conductor/graph-nodes.ts nodePlace · nodeHarvest), the shipped policy (graphs/policies/fleet-conductor.yaml
// foreign_pr) and, for the hook, real git against a bare remote in the universe root. Every expectation is a literal.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, missionLaunchScript, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type GoalRow, type PushGuard } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

const OWNER_BRANCH = 'OP/gh-governor-refresh-timeout';
const OWNER_TITLE = '[OP] p0 fix(gh-governor): local-git-latest refresh fits the loaded HQ (LAND-LOCAL-GIT-REFRESH-TIMEOUT)';
const HEAD = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
const PROPOSAL = 'fleet/proposal-45880-86e469ff43d6';
const PROPOSAL_PR_HEAD = 'b'.repeat(40);

export interface ForeignPrSceneResult {
  readonly git: { readonly lines: string[]; readonly refusal: string; readonly ownerHeadSame: boolean; readonly receipt: boolean;
    /** the owner pushed between placement and checkout: the launch refuses before the agent runs */
    readonly moved: { readonly lines: string[]; readonly agentRan: boolean; readonly log: string } };
  readonly lane: { readonly launched: number; readonly status: string; readonly why: string; readonly headSame: boolean };
  readonly proposal: { readonly guard: PushGuard | null | undefined; readonly smartMergeStep: boolean; readonly status: string; readonly pr: number | null | undefined;
    readonly produced: unknown; readonly pregates: string[]; readonly comments: Array<{ pr: number; head: string }>; readonly headSame: boolean };
  readonly own: Array<{ readonly guard: PushGuard | null | undefined; readonly repairHand: boolean }>;
}

function gitScene(root: string): ForeignPrSceneResult['git'] {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig') };
  const run = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(root, { recursive: true });
  const remote = join(root, 'remote.git');
  run(root, 'init', '-q', '--bare', remote);
  const seed = join(root, 'seed');
  run(root, 'clone', '-q', remote, seed);
  writeFileSync(join(seed, 'a.txt'), 'owner work\n');
  run(seed, 'add', '.');
  run(seed, '-c', 'user.email=owner@example.invalid', '-c', 'user.name=owner', 'commit', '-q', '-m', 'owner work');
  run(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
  run(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const ownerHead = run(seed, 'rev-parse', 'HEAD');
  // GitHub's pull ref for the PR (what fleetMissionCheckoutScript fetches)
  run(root, '--git-dir', remote, 'update-ref', 'refs/pull/45880/head', ownerHead);
  // the real checkout script: fleet checkout (cloned on first use) → fetch pull/45880/head → detached linked worktree $w/tree
  const policy = loadFleetConductorPolicy();
  const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: remote } }, 45880, join(root, 'no-hq-repo'));
  // the live launch script (missionLaunchScript ⊕ fleetMissionCheckoutScript) with two boundaries replaced: the remote is a bare
  // repo instead of GitHub, and the agent is a shell that commits and tries both pushes instead of `eln mission run`
  const launch = (name: string, guardHead: string) => {
    const w = join(root, name);
    mkdirSync(w);
    const agent = [
      // `eln mission run` (missionChildEnv) hands the agent no GIT_CONFIG_* — the guard must hold without that chain
      'unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0',
      'cd "$w/tree" || exit 1',
      'echo AGENT_RAN',
      'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --allow-empty -m "fleet repair" || exit 1',
      `if git push -q origin HEAD:refs/heads/${OWNER_BRANCH} 2>"$w/owner.err"; then echo OWNER_PUSHED; else echo OWNER_REFUSED; fi`,
      `git push -q origin HEAD:refs/heads/${PROPOSAL} && echo PROPOSAL_PUSHED`,
      'echo {} > "$w/receipt.tmp"',
    ].join('\n');
    const script = missionLaunchScript({
      pathEnv: 'true', work: JSON.stringify(w),
      checkout,
      guard: { pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: guardHead }, command: agent,
    });
    // the launch shell starts with one GIT_CONFIG_* transport slot taken, as the bootstrap's SSH rewrite line leaves it
    const r = spawnSync('sh', ['-c', script], { encoding: 'utf8',
      env: { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file:///nonexistent-transport/.insteadOf', GIT_CONFIG_VALUE_0: 'nonexistent-transport:' } });
    return { w, lines: r.stdout.trim().split('\n').filter(Boolean), log: r.stderr.trim() };
  };
  const ok = launch('mission', ownerHead);
  let refusal = '';
  try { refusal = readFileSync(join(ok.w, 'owner.err'), 'utf8').trim(); } catch { refusal = ''; }
  let receipt = false;
  try { readFileSync(join(ok.w, 'receipt.json'), 'utf8'); receipt = true; } catch { receipt = false; }
  const ownerHeadSame = run(root, '--git-dir', remote, 'rev-parse', `refs/heads/${OWNER_BRANCH}`) === ownerHead;
  // the owner pushes after the push right was judged on ownerHead: the checkout no longer sits on it → refused before the agent
  writeFileSync(join(seed, 'b.txt'), 'owner keeps working\n');
  run(seed, 'add', '.');
  run(seed, '-c', 'user.email=owner@example.invalid', '-c', 'user.name=owner', 'commit', '-q', '-m', 'owner keeps working');
  run(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
  run(root, '--git-dir', remote, 'update-ref', 'refs/pull/45880/head', run(seed, 'rev-parse', 'HEAD'));
  const moved = launch('mission-moved', ownerHead);
  return { lines: ok.lines, refusal, ownerHeadSame, receipt,
    moved: { lines: moved.lines, agentRan: moved.lines.includes('AGENT_RAN'), log: moved.log } };
}

function conductorWorld(root: string, name: string, opts: { lane: string; branch?: string; labels?: string[] }) {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-12T22:54:28Z');
  const policy = loadFleetConductorPolicy();
  const goal: GoalRow = {
    id: 'LAND-REPAIR-45880', title: 'land repair #45880: stale-head', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0',
    route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [],
    goal: policy.templates['land-repair']!.split('{{id}}').join('LAND-REPAIR-45880'),
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
  const heads: Record<number, string> = { 45880: HEAD };
  const launched: Array<{ goalText: string; guard: PushGuard | null | undefined }> = [];
  const comments: Array<{ pr: number; body: string }> = [];
  const no = () => { throw new Error('port not in this scene'); };
  const ports: ConductorPorts = {
    boards: no, throughput: no, boardList: no, boardSet: no, brain: no, readBatch: no, pregateStart: no, pregatePoll: no, prReady: no, mail: no,
    prView: (pr) => pr === 45880
      ? { state: 'OPEN', isDraft: false, head: heads[45880]!, branch: opts.branch ?? OWNER_BRANCH, title: OWNER_TITLE, labels: opts.labels ?? [] }
      : pr === 46001 ? { state: 'OPEN', isDraft: true, head: PROPOSAL_PR_HEAD, branch: PROPOSAL, title: 'fleet proposal for #45880', labels: [], base: OWNER_BRANCH } : null,
    hqLaneText: () => opts.lane,
    prComment: (pr, body) => { comments.push({ pr, body }); return true; },
    hosts: () => ['fleet-worker'], preemptible: () => false,
    missionAvailable: () => ({ door: 'native', why: 'Codex and GitHub authenticated' }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'a repair takes the mission door in this scene' }),
    launchMission: (_h, _b, goalText, _l, _pr, guard) => { launched.push({ goalText, guard }); return { ok: true, id: 'sim-mission' }; },
  };
  const d = { now, dir, policy: { ...policy, yield: { ...policy.yield, capsuleShare: 0 } }, ports, runId: 'sim-run' }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
  return { d, heads, launched, comments };
}

export function runForeignPrScene(root: string): ForeignPrSceneResult {
  const git = gitScene(join(root, 'git'));

  const lane = conductorWorld(root, 'lane', { lane: '45880|p0 green-intake head=86e469ff43d6 receipt=45880-86e469ff43d6-spot\n' });
  nodePlace(lane.d);
  const laneGoal = readLedger(lane.d).goals['LAND-REPAIR-45880']!;

  // 12-12 22:54Z: the lane held an older head (0b1ac5b4c) — no receipt protected the current head, so a proposal, not a refusal
  const prop = conductorWorld(root, 'proposal', { lane: '45880|p0 green-intake head=0b1ac5b4c96a receipt=45880-0b1ac5b4c96a-msb1\n' });
  nodePlace(prop.d);
  nodeHarvest({ ...prop.d, ports: { ...prop.d.ports,
    readMission: () => ({ status: 'done', summary: `repair proposed\nCHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${PROPOSAL_PR_HEAD}` }) } });
  const after = readLedger(prop.d);
  const g = after.goals['LAND-REPAIR-45880']!;

  const own = [{ branch: 'fleet/land-repair-land-repair-45880' }, { labels: ['delegates:fleet'] }].map((o, i) => {
    const x = conductorWorld(root, `own-${i}`, { lane: '', ...o });
    nodePlace(x.d);
    return { guard: x.launched[0]?.guard, repairHand: !!x.launched[0]?.goalText.includes('Repair PR #45880.') };
  });

  return {
    git,
    lane: { launched: lane.launched.length, status: laneGoal.status, why: laneGoal.why, headSame: lane.heads[45880] === HEAD },
    proposal: {
      guard: prop.launched[0]?.guard,
      smartMergeStep: !!prop.launched[0]?.goalText.includes('it merges main, verifies and pushes the PR branch itself'),
      status: g.status, pr: g.pr, produced: after.batches[g.batch ?? '']?.produced,
      pregates: Object.keys(after.pregates ?? {}),
      comments: prop.comments.map(c => ({ pr: c.pr, head: /\(head ([0-9a-f]{12})\): #46001/.exec(c.body)?.[1] ?? '' })),
      headSame: prop.heads[45880] === HEAD,
    },
    own,
  };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-NO-PUSH-FOREIGN-PR',
  title: 'The fleet never pushes to a PR another seat owns: an hq-lane PR with a receipt is refused, a foreign PR gets a proposal PR and one comment, the owner head stays',
  async run(ctx) {
    ctx.recorder.step('fleet-no-push-foreign-pr');
    const r = runForeignPrScene(ctx.universeRoot);
    const checks = [
      { ok: eq(r.git.lines, ['AGENT_RAN', 'OWNER_REFUSED', 'PROPOSAL_PUSHED']) && r.git.ownerHeadSame && r.git.receipt, reason: 'the live launch script did not refuse the owner branch while letting the proposal branch through and writing its receipt' },
      { ok: !r.git.moved.agentRan && r.git.moved.log.includes('FLEET-NO-PUSH-FOREIGN-PR: #45880 head moved since placement'), reason: 'a launch whose checkout no longer sits on the judged head still ran the agent' },
      { ok: r.git.refusal.includes('FLEET-NO-PUSH-FOREIGN-PR: push to OP/gh-governor-refresh-timeout refused — OP owns PR #45880.'), reason: 'the refused push did not name the rule and the owner' },
      { ok: r.lane.launched === 0 && r.lane.status === 'carded' && r.lane.headSame
          && r.lane.why === "FLEET-NO-PUSH-FOREIGN-PR: #45880 is on hq-lane with a receipt at its head 86e469ff43d6 — the owner's lane, never pushed", reason: 'an hq-lane PR with a receipt at its head was not refused' },
      { ok: eq(r.proposal.guard, { pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: HEAD }) && !r.proposal.smartMergeStep, reason: 'the foreign PR was not launched as a guarded proposal' },
      { ok: r.proposal.status === 'done' && r.proposal.pr === 46001 && eq(r.proposal.produced, { 'LAND-REPAIR-45880': 'proposal:46001:45880' }) && eq(r.proposal.pregates, []), reason: 'the proposal PR was not recorded, or a fleet pregate was queued' },
      { ok: eq(r.proposal.comments, [{ pr: 45880, head: '86e469ff43d6' }]) && r.proposal.headSame, reason: 'the owner PR did not get exactly one comment, or its head moved' },
      { ok: eq(r.own, [{ guard: null, repairHand: true }, { guard: null, repairHand: true }]), reason: 'the fleet branch or a delegated PR was not repaired on its own branch' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 1200)}`, reason: failed.reason } : { ok: true };
  },
}];
