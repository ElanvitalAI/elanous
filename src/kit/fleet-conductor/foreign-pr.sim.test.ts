// FLEET-NO-PUSH-FOREIGN-PR scene (12-13 08:2x KST: repair missions pushed 9437a56d8 onto #45880 and #45885 while their [OP] owner
// was still working on them; the train answered «reboard-wait: PR-own diff changed»). Three parts:
//  1. real git: the launch lines the mission runs under (missionPushGuardLines) refuse a push to the owner's branch and let the
//     proposal branch through. The owner's branch head is unchanged on the remote.
//  2. conductor: a PR on hq-lane with a receipt at its head is never placed (carded, no mission). A PR another seat owns launches
//     as a proposal with the hook guard. Its harvest records the proposal PR, comments once on the owner's PR and queues no
//     pregate; the owner's head is unchanged.
//  3. the fleet's own branch and a delegated PR still push as before.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqLaneHead, repairPushRight } from './foreign-pr.js';
import { listsBeforeTurn, loadFleetConductorPolicy, missionLaunchScript, missionPushGuardLines, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type PushGuard } from './graph-nodes.js';
import { fleetMissionCheckoutScript } from './index.js';
import { conductorTestDir } from './conductor-test-dir.js';
import type { MissionLaunch } from './mission-door.js';

const OWNER_BRANCH = 'OP/gh-governor-refresh-timeout';
const OWNER_TITLE = '[OP] p0 fix(gh-governor): local-git-latest refresh fits the loaded HQ (LAND-LOCAL-GIT-REFRESH-TIMEOUT)';
const HEAD = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';   // #45880's head before the 12-13 push (fleet ledger repairHeads)
const PROPOSAL = 'fleet/proposal-45880-86e469ff43d6';

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
const ok = (cwd: string, ...args: string[]): string => {
  const r = git(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

test('real git: the mission guard refuses the owner branch, the proposal branch goes through, the owner head stays', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-foreign-pr-git-'));
  try {
    const remote = join(root, 'remote.git');
    ok(root, 'init', '-q', '--bare', remote);
    const seed = join(root, 'seed');
    ok(root, 'clone', '-q', remote, seed);
    ok(seed, 'config', 'user.email', 'owner@example.invalid'); ok(seed, 'config', 'user.name', 'owner');
    writeFileSync(join(seed, 'a.txt'), 'owner work\n');
    ok(seed, 'add', '.'); ok(seed, 'commit', '-q', '-m', 'owner work');
    ok(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
    const ownerHead = ok(seed, 'rev-parse', 'HEAD');

    // the mission work dir: $w/tree on the PR head (as fleetMissionCheckoutScript makes it) · then the guard lines · then the pushes
    const w = join(root, 'mission');
    mkdirSync(w);
    ok(root, 'clone', '-q', '--branch', OWNER_BRANCH, remote, join(w, 'tree'));
    const guard: PushGuard = { pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: ownerHead };
    const script = [
      `w=${JSON.stringify(w)}`,
      `repair_head=${ownerHead}`,
      ...missionPushGuardLines(guard),
      'cd "$w/tree" || exit 1',
      'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --allow-empty -m "fleet repair" || exit 1',
      `if git push -q origin HEAD:refs/heads/${OWNER_BRANCH} 2>"$w/owner.err"; then echo OWNER_PUSHED; else echo OWNER_REFUSED; fi`,
      `git push -q origin HEAD:refs/heads/${PROPOSAL} && echo PROPOSAL_PUSHED`,
    ].join('\n');
    const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    expect(r.stdout.trim().split('\n')).toEqual(['OWNER_REFUSED', 'PROPOSAL_PUSHED']);
    expect(readFileSync(join(w, 'owner.err'), 'utf8')).toContain('FLEET-NO-PUSH-FOREIGN-PR: push to OP/gh-governor-refresh-timeout refused — OP owns PR #45880.');
    expect(ok(root, '--git-dir', remote, 'rev-parse', `refs/heads/${OWNER_BRANCH}`)).toBe(ownerHead);
    expect(ok(root, '--git-dir', remote, 'rev-parse', `refs/heads/${PROPOSAL}`)).not.toBe(ownerHead);
    // the owner pushed between placement and checkout: the guard refuses to start on a head it did not judge
    const moved = spawnSync('sh', ['-c', [`w=${JSON.stringify(w)}`, ...missionPushGuardLines({ ...guard, head: 'c'.repeat(40) }), 'echo STARTED'].join('\n')], { encoding: 'utf8' });
    expect([moved.status, moved.stdout.trim(), moved.stderr.trim()]).toEqual([1, '', 'FLEET-NO-PUSH-FOREIGN-PR: #45880 head moved since placement']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live launch script (missionLaunchScript ⊕ fleetMissionCheckoutScript): only the GitHub remote and the agent replaced — owner branch refused, proposal pushed, receipt written; a moved head never starts the agent', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-foreign-pr-launch-'));
  try {
    const remote = join(root, 'remote.git');
    ok(root, 'init', '-q', '--bare', remote);
    const seed = join(root, 'seed');
    ok(root, 'clone', '-q', remote, seed);
    ok(seed, 'config', 'user.email', 'owner@example.invalid'); ok(seed, 'config', 'user.name', 'owner');
    writeFileSync(join(seed, 'a.txt'), 'owner work\n');
    ok(seed, 'add', '.'); ok(seed, 'commit', '-q', '-m', 'owner work');
    ok(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
    ok(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    const ownerHead = ok(seed, 'rev-parse', 'HEAD');
    // GitHub's pull ref for the PR (what fleetMissionCheckoutScript fetches)
    ok(root, '--git-dir', remote, 'update-ref', 'refs/pull/45880/head', ownerHead);
    // the real checkout script: fleet checkout (cloned on first use) → fetch pull/45880/head → detached linked worktree $w/tree
    const base = join(root, 'fleet-checkout');
    const policy = loadFleetConductorPolicy();
    const checkout = fleetMissionCheckoutScript({ ...policy, placement: { ...policy.placement, remoteRepo: base, repoUrl: remote } }, 45880, join(root, 'no-hq-repo'));
    const run = (name: string) => {
      const w = join(root, name);
      mkdirSync(w);
      const script = missionLaunchScript({
        pathEnv: 'true', work: JSON.stringify(w),
        checkout,
        guard: { pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: ownerHead },
        command: [
          'cd "$w/tree" || exit 1', 'echo AGENT_RAN',
          'git -c user.email=fleet@example.invalid -c user.name=fleet commit -q --allow-empty -m "fleet repair" || exit 1',
          `if git push -q origin HEAD:refs/heads/${OWNER_BRANCH} 2>/dev/null; then echo OWNER_PUSHED; else echo OWNER_REFUSED; fi`,
          `git push -q origin HEAD:refs/heads/${PROPOSAL} && echo PROPOSAL_PUSHED`,
          'echo {} > "$w/receipt.tmp"',
        ].join('\n'),
      });
      // the launch shell starts with one GIT_CONFIG_* transport slot taken (as the SSH rewrite line does), and the agent's env is
      // what `eln mission run` leaves (missionChildEnv drops GIT_CONFIG_*) — the guard must hold without that chain
      const r = spawnSync('sh', ['-c', script.replace('cd "$w/tree" || exit 1\necho AGENT_RAN', 'unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0\ncd "$w/tree" || exit 1\necho AGENT_RAN')],
        { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file:///nonexistent-transport/.insteadOf', GIT_CONFIG_VALUE_0: 'nonexistent-transport:' } });
      let receipt = true;
      try { readFileSync(join(w, 'receipt.json'), 'utf8'); } catch { receipt = false; }
      return { status: r.status, lines: r.stdout.trim().split('\n').filter(Boolean), err: r.stderr.trim(), receipt };
    };
    const first = run('mission');
    expect([first.status, first.lines, first.receipt]).toEqual([0, ['AGENT_RAN', 'OWNER_REFUSED', 'PROPOSAL_PUSHED'], true]);
    expect(ok(root, '--git-dir', remote, 'rev-parse', `refs/heads/${OWNER_BRANCH}`)).toBe(ownerHead);
    // the guard is per worktree: the shared fleet checkout (and any other mission on it) has no hooksPath
    expect(git(base, 'config', '--get', 'core.hooksPath').stdout.trim()).toBe('');
    // the owner pushes after placement judged ownerHead: the same launch refuses before the agent and writes no receipt
    writeFileSync(join(seed, 'b.txt'), 'owner keeps working\n');
    ok(seed, 'add', '.'); ok(seed, 'commit', '-q', '-m', 'owner keeps working');
    ok(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${OWNER_BRANCH}`);
    ok(root, '--git-dir', remote, 'update-ref', 'refs/pull/45880/head', ok(seed, 'rev-parse', 'HEAD'));
    const moved = run('mission-moved');
    expect([moved.status, moved.lines, moved.receipt]).toEqual([1, [], false]);
    expect(moved.err).toContain('FLEET-NO-PUSH-FOREIGN-PR: #45880 head moved since placement');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('push right: hq-lane receipt at the head refuses · another seat = proposal · fleet branch and delegate label = push', () => {
  const p = loadFleetConductorPolicy().foreignPr;
  const lane = `45880|p0 green-intake head=86e469ff43d6 receipt=45880-86e469ff43d6-msb1\n45887|p0 green-intake head=5565dda90141 receipt=x\n`;
  const facts = { state: 'OPEN', head: HEAD, branch: OWNER_BRANCH, title: OWNER_TITLE, labels: [] as string[] };
  expect(hqLaneHead(lane, 45880)).toBe('86e469ff43d6');
  expect(hqLaneHead(lane, 4588)).toBeNull();
  expect(hqLaneHead('145880|p0 green-intake head=86e469ff43d6 receipt=x\n', 45880)).toBeNull();   // a neighboring PR number must not reserve this one
  expect(hqLaneHead('45880|p0 green-intake head=86e469ff43d6\n', 45880)).toBeNull();   // no receipt on the line = no receipt to protect
  expect(repairPushRight(45880, facts, hqLaneHead(lane, 45880), p).right).toBe('refuse');
  expect(repairPushRight(45880, facts, '0b1ac5b4c000', p)).toEqual({ right: 'proposal', why: `#45880 belongs to OP (${OWNER_BRANCH})`, owner: 'OP', branch: OWNER_BRANCH, head: HEAD, proposal: PROPOSAL });
  expect(repairPushRight(45880, { ...facts, branch: 'fleet/land-repair-x', title: 'fleet: x' }, null, p).right).toBe('push');
  expect(repairPushRight(45880, { ...facts, branch: 'capsule/abc' }, null, p).right).toBe('push');
  expect(repairPushRight(45880, { ...facts, labels: ['delegates:fleet'] }, null, p).right).toBe('push');
  // the fleet's own branch on hq-lane with a receipt is still never pushed
  expect(repairPushRight(45880, { ...facts, branch: 'fleet/land-repair-x' }, '86e469ff43d6', p).right).toBe('refuse');
  expect(repairPushRight(45880, null, null, p).right).toBe('refuse');
  expect(repairPushRight(45880, { ...facts, title: 'Fix a thing', branch: 'hand-07/failure-receipt-scene' }, null, p)).toMatchObject({ right: 'proposal', owner: 'hand-07' });
});

const goalOf = (pr: number, at: string): GoalRow => ({
  id: `LAND-REPAIR-${pr}`, title: `land repair #${pr}: stale-head`, version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0',
  route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [],
  goal: loadFleetConductorPolicy().templates['land-repair']!.split('{{id}}').join(`LAND-REPAIR-${pr}`),
});

function world(opts: { lane: string | null; branch?: string; labels?: string[]; commentOk?: () => boolean; plan?: 'capsule' | 'mission' }) {
  const dir = conductorTestDir('fleet-foreign-pr-');
  const now = new Date('2026-12-12T22:54:28Z');
  const policy = loadFleetConductorPolicy();
  const goal = goalOf(45880, now.toISOString());
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': opts.plan ?? 'mission' }, spot: {} }, limited: {} }));
  const heads: Record<number, string> = { 45880: HEAD };
  const launched: Array<{ goalText: string; repairPr: number | null; guard: PushGuard | null | undefined }> = [];
  const comments: Array<{ pr: number; body: string }> = [];
  const unexpected = () => { throw new Error('unexpected port'); };
  const ports: ConductorPorts = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
    prView: (pr) => pr === 45880
      ? { state: 'OPEN', isDraft: false, head: heads[45880]!, branch: opts.branch ?? OWNER_BRANCH, title: OWNER_TITLE, labels: opts.labels ?? [] }
      : pr === 46001 ? { state: 'OPEN', isDraft: true, head: 'b'.repeat(40), branch: PROPOSAL, title: 'fleet proposal for #45880', labels: [], base: 'main' } : null,
    hqLaneText: () => opts.lane,
    prComment: (pr, body) => { const ok = opts.commentOk ? opts.commentOk() : true; if (ok) comments.push({ pr, body }); return ok; },
    hosts: () => ['fleet-worker'],
    preemptible: () => false,
    missionAvailable: () => ({ door: 'native', why: 'Codex and GitHub authenticated' }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => { throw new Error('a repair must not take the capsule path here'); },
    readMission: () => ({ status: 'running', id: 'sim-mission' }),
    launchMission: (_h: string, _b: string, goalText: string, _l: MissionLaunch, repairPr: number | null, guard?: PushGuard | null) => {
      launched.push({ goalText, repairPr, guard }); return { ok: true, id: 'sim-mission' };
    },
  };
  const d = { now, dir, policy: { ...policy, yield: { ...policy.yield, capsuleShare: 0 } }, ports, runId: 'sim-run' }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  return { dir, d, launched, comments, heads, events, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('eligible repair on a readable HQ lane with a non-release branch and no blocking PR is launched', () => {
  const w = world({ lane: '', branch: 'fleet/repair' });
  try {
    expect(nodePlace(w.d).outcome).toBe('placed');
    expect(w.launched.map(x => x.repairPr)).toEqual([45880]);
    expect(readLedger(w.d).goals['LAND-REPAIR-45880']!.status).toBe('placed');
  } finally { w.done(); }
});

test('conductor: a PR on hq-lane with a receipt at its head is never placed — carded, no mission', () => {
  const w = world({ lane: '45880|p0 green-intake head=86e469ff43d6 receipt=45880-86e469ff43d6-spot\n' });
  try {
    nodePlace(w.d);
    expect(w.launched).toEqual([]);
    const g = readLedger(w.d).goals['LAND-REPAIR-45880']!;
    expect(g.status).toBe('carded');
    expect(g.why).toContain('FLEET-NO-PUSH-FOREIGN-PR: #45880 is on hq-lane with a receipt at its head 86e469ff43d6');
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-refused', cell: 'LAND-REPAIR-45880', pr: 45880 }));
    expect(w.heads[45880]).toBe(HEAD);
  } finally { w.done(); }
});

test('conductor: a lane listing without a receipt still allows the foreign-PR proposal path', () => {
  // A lane entry without a receipt is not a protected landing head. It must not turn the W3 light-repair hold into a permanent refusal.
  const w = world({ lane: '45880|p0 green-intake head=86e469ff43d6\\n' });
  try {
    expect(nodePlace(w.d).outcome).toBe('placed');
    expect(w.launched).toHaveLength(1);
    expect(w.launched[0]!.guard).toMatchObject({ pr: 45880, proposal: PROPOSAL, head: HEAD });
    expect(readLedger(w.d).goals['LAND-REPAIR-45880']!.notLight).toBeUndefined();
  } finally { w.done(); }
});

test('conductor: another seat\'s PR → proposal mission under the push guard · harvest = proposal PR + one comment · no pregate · head unchanged', () => {
  // the 12-12 22:54Z shape: the lane held an older head (0b1ac5b4c) — the owner had pushed since, so no receipt protects the head
  const w = world({ lane: '45880|p0 green-intake head=0b1ac5b4c96a receipt=45880-0b1ac5b4c96a-msb1\n' });
  try {
    expect(nodePlace(w.d).outcome).toBe('placed');
    expect(w.launched).toHaveLength(1);
    const m = w.launched[0]!;
    expect(m.repairPr).toBe(45880);
    expect(m.guard).toEqual({ pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: HEAD });
    expect(m.goalText).toContain(`Never push to \`${OWNER_BRANCH}\``);
    expect(m.goalText).toContain(`git push origin HEAD:refs/heads/${PROPOSAL}`);
    expect(m.goalText).toContain(`gh pr create --draft --base main --head ${PROPOSAL}`);
    expect(m.goalText).not.toContain('it merges main, verifies and pushes the PR branch itself');
    expect(m.goalText).not.toContain('the capsule pushes your commits to the PR branch');
    expect(m.goalText).not.toContain('Push the changed head to the actual PR head branch');
    const l = readLedger(w.d);
    const batch = l.batches[l.goals['LAND-REPAIR-45880']!.batch!]!;
    expect(batch.proposals).toEqual({ 'LAND-REPAIR-45880': { pr: 45880, branch: OWNER_BRANCH, owner: 'OP', proposal: PROPOSAL, head: HEAD } });
    expect(batch.repairHeads).toEqual({ 'LAND-REPAIR-45880': HEAD });

    const harvested = nodeHarvest({ ...w.d, ports: { ...w.d.ports,
      readMission: () => ({ status: 'done', summary: `repair proposed\nCHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${'b'.repeat(40)}` }) } });
    expect(harvested.queued ?? []).toEqual([]);
    const after = readLedger(w.d);
    expect(after.goals['LAND-REPAIR-45880']).toMatchObject({ status: 'done', pr: 46001 });
    expect(after.batches[batch.id]!.produced).toEqual({ 'LAND-REPAIR-45880': 'proposal:46001:45880' });
    expect(after.pregates['45880']).toBeUndefined();
    expect(after.pregates['46001']).toBeUndefined();
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0]!.pr).toBe(45880);
    expect(w.comments[0]!.body).toContain('Fleet repair proposal for #45880 (head 86e469ff43d6): #46001');
    expect(w.heads[45880]).toBe(HEAD);
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-proposal', pr: 45880, proposalPr: 46001, commented: true }));
  } finally { w.done(); }
});

test('conductor: unverified proposals retain the specific reason and never register or comment', () => {
  const good = { state: 'OPEN', isDraft: true, head: 'b'.repeat(40), branch: PROPOSAL, title: 'proposal', labels: [] as string[], base: 'main' };
  const cases = [
    { name: 'missing result', summary: 'no result', view: good, reason: 'missing or mismatched child result' },
    { name: 'owner result', summary: `CHILD_RESULT LAND-REPAIR-45880 pr=45880 head=${'b'.repeat(40)}`, view: good, reason: 'missing or mismatched child result' },
    { name: 'wrong goal', summary: `CHILD_RESULT OTHER pr=46001 head=${'b'.repeat(40)}`, view: good, reason: 'missing or mismatched child result' },
    { name: 'missing head', summary: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001', view: good, reason: 'head expected prefix unknown' },
    { name: 'unreadable', view: null, reason: 'proposal PR #46001 unreadable' },
    { name: 'state', view: { ...good, state: 'CLOSED' }, reason: 'state expected OPEN, observed CLOSED' },
    { name: 'draft', view: { ...good, isDraft: false }, reason: 'draft expected true, observed false' },
    { name: 'branch', view: { ...good, branch: 'wrong' }, reason: `branch expected ${PROPOSAL}, observed wrong` },
    { name: 'base', view: { ...good, base: 'wrong' }, reason: `base expected main or ${OWNER_BRANCH}, observed wrong` },
    { name: 'head', view: { ...good, head: 'c'.repeat(40) }, reason: `head expected prefix ${'b'.repeat(40)}, observed ${'c'.repeat(40)}` },
  ];
  for (const c of cases) {
    const w = world({ lane: '' });
    try {
      expect([c.name, nodePlace(w.d).outcome]).toEqual([c.name, 'placed']);
      const before = readLedger(w.d);
      const batchId = before.goals['LAND-REPAIR-45880']!.batch!;
      nodeHarvest({ ...w.d, policy: { ...w.d.policy, ship: { ...w.d.policy.ship, hqFault: { ...w.d.policy.ship.hqFault, readWaitMin: 0 } } }, ports: { ...w.d.ports,
        mail: () => true,
        prView: pr => pr === 46001 ? c.view : w.d.ports.prView(pr),
        readMission: () => ({ status: 'done', summary: c.summary ?? `CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${'b'.repeat(40)}` }),
      } });
      const after = readLedger(w.d);
      expect([c.name, after.goals['LAND-REPAIR-45880']!.summary]).toEqual([c.name, expect.stringContaining(c.reason)]);
      expect(after.goals['LAND-REPAIR-45880']!.status).toBe('autopsy');
      expect(after.batches[batchId]!.produced?.['LAND-REPAIR-45880']).toBeUndefined();
      expect(after.batches[batchId]!.proposals?.['LAND-REPAIR-45880']?.proposalPr).toBeUndefined();
      expect(w.comments).toEqual([]);
    } finally { w.done(); }
  }
}, 60000);

test('conductor: unverified proposal identifies the failed condition', () => {
  const cases: Array<{ result: string; reason: string; view?: Partial<NonNullable<ReturnType<ConductorPorts['prView']>>> | null }> = [
    { result: 'no structured result', reason: 'missing structured result' },
    { result: 'CHILD_RESULT OTHER pr=46001 head=bbbbbbb', reason: 'result goal ID mismatch' },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=none', reason: 'missing proposal PR number' },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=45880 head=bbbbbbb', reason: 'owner PR returned instead of proposal' },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb', reason: 'proposal PR view unavailable', view: null },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb', reason: 'proposal PR is not open', view: { state: 'CLOSED' } },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb', reason: 'proposal PR is not a draft', view: { isDraft: false } },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb', reason: 'unexpected proposal branch', view: { branch: 'wrong' } },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbb', reason: 'unexpected proposal base', view: { base: 'wrong' } },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001', reason: 'reported head missing' },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=oops', reason: 'reported head invalid' },
    { result: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=aaaaaaa', reason: 'reported head mismatch' },
  ];
  for (const c of cases) {
    const w = world({ lane: '' });
    try {
      nodePlace(w.d);
      const original = w.d.ports.prView;
      const d: ConductorDeps = { ...w.d, ports: { ...w.d.ports,
        prView: (pr: number) => pr !== 46001 ? original(pr) : c.view === null ? null : { ...original(pr)!, ...c.view },
        prViewFault: () => c.view === null ? 'HTTP 404' : '',
        readMission: () => ({ status: 'done', summary: c.result }),
      } };
      nodeHarvest(d);
      const goal = readLedger(d).goals['LAND-REPAIR-45880']!;
      expect({ case: c.reason, summary: goal.summary }).toEqual({ case: c.reason, summary: expect.stringContaining(c.reason) });
      expect(goal.status).not.toBe('done');
      expect(w.comments).toEqual([]);
      expect(w.heads[45880]).toBe(HEAD);
    } finally { w.done(); }
  }
}, 30000);

test('conductor: while GitHub refuses single questions a waiting repair starts from the list read before the turn, and one missing there waits', () => {
  for (const listed of [true, false]) {
    const w = world({ lane: '' });
    let asked = 0;
    const row = { number: 45880, state: 'OPEN', isDraft: false, headRefOid: HEAD, headRefName: OWNER_BRANCH, baseRefName: 'main', title: OWNER_TITLE, labels: [], isCrossRepository: false };
    try {
      const d = listsBeforeTurn({ ...w.d, ports: { ...w.d.ports, prView: () => { asked++; return null; }, openPrs: () => listed ? [row] : [] } });
      nodePlace(d);
      expect([asked, w.launched.map(m => m.guard?.head)]).toEqual(listed ? [0, [HEAD]] : [1, []]);
      if (!listed) expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-unread', pr: 45880 }));
    } finally { w.done(); }
  }
});

test('conductor: a head that moved during a proposal is reported, never hidden', () => {
  const w = world({ lane: '' });
  try {
    nodePlace(w.d);
    w.heads[45880] = '9437a56d82829662a927e34c6f66b6f10b27b1e2';   // a push the guard should have refused (e.g. --no-verify)
    nodeHarvest({ ...w.d, ports: { ...w.d.ports,
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${'b'.repeat(40)}` }) } });
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-head-moved', pr: 45880, from: HEAD, to: w.heads[45880] }));
  } finally { w.done(); }
});

test('conductor: the fleet\'s own branch and a delegated PR are repaired on the PR branch as before', () => {
  for (const opts of [{ branch: 'fleet/land-repair-land-repair-45880' }, { labels: ['delegates:fleet'] }]) {
    const w = world({ lane: '', ...opts });
    try {
      expect(nodePlace(w.d).outcome).toBe('placed');
      expect(w.launched[0]!.guard).toBeNull();
      expect(w.launched[0]!.goalText).toContain('Repair PR #45880.');
      const l = readLedger(w.d);
      expect(l.batches[l.goals['LAND-REPAIR-45880']!.batch!]!.proposals).toBeUndefined();
    } finally { w.done(); }
  }
});

test('conductor: a capsule-preferred land-repair kind still sends a proposal through the native mission (never skipped every tick)', () => {
  const w = world({ lane: '', plan: 'capsule' });
  try {
    expect(nodePlace(w.d).outcome).toBe('placed');
    expect(w.launched).toHaveLength(1);
    expect(w.launched[0]!.guard?.proposal).toBe(PROPOSAL);
  } finally { w.done(); }
});

test('conductor: an unreadable hq-lane holds the repair (never placed, never carded) until the lane reads again', () => {
  const w = world({ lane: null });
  try {
    nodePlace(w.d);
    expect(w.launched).toEqual([]);
    expect(readLedger(w.d).goals['LAND-REPAIR-45880']!.status).toBe('verified');
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-lane-unread', pr: 45880 }));
  } finally { w.done(); }
});

test('conductor: a failed owner comment is retried by the next harvest, and posted once', () => {
  let up = false;
  const w = world({ lane: '', commentOk: () => up });
  try {
    nodePlace(w.d);
    const harvest = () => nodeHarvest({ ...w.d, ports: { ...w.d.ports,
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${'b'.repeat(40)}` }) } });
    harvest();
    expect(w.comments).toEqual([]);
    up = true;
    harvest();
    harvest();
    expect(w.comments.map(c => c.pr)).toEqual([45880]);
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'foreign-pr-comment-retried', pr: 45880 }));
  } finally { w.done(); }
});

test('conductor: a returned PR that is not the named proposal (wrong branch or base, not draft) is not recorded and no comment is posted', () => {
  const w = world({ lane: '' });
  try {
    nodePlace(w.d);
    const base = w.d.ports.prView;
    nodeHarvest({ ...w.d, ports: { ...w.d.ports,
      prView: (pr) => pr === 46001 ? { state: 'OPEN', isDraft: false, head: 'b'.repeat(40), branch: 'fleet/other', base: 'main', title: 'x', labels: [] } : base(pr),
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=${'b'.repeat(40)}` }) } });
    expect(readLedger(w.d).goals['LAND-REPAIR-45880']!.status).not.toBe('done');
    expect(w.comments).toEqual([]);
  } finally { w.done(); }
});

test('two repairs of the same PR on different files reserve the PR after the first launch in one tick', () => {
  const w = world({ lane: '', branch: 'fleet/repair' });
  try {
    const original = goalOf(45880, w.d.now.toISOString());
    const other = { ...original, id: 'ALT-REPAIR-45880', files: ['other.ts'] };
    original.files = ['first.ts'];
    writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals: { [original.id]: original, [other.id]: other }, batches: {} }));
    const policy = { ...w.d.policy, board: { ...w.d.policy.board, kinds: [
      { ...w.d.policy.board.kinds.find(k => k.prefix === 'LAND-REPAIR-')!, prefix: 'ALT-REPAIR-' }, ...w.d.policy.board.kinds,
    ] } };
    const d = { ...w.d, policy, ports: { ...w.d.ports, hosts: () => ['fleet-worker', 'fleet-worker-2'] } };
    nodePlace(d);
    expect(w.launched).toHaveLength(1);
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'file-lane-wait', cell: other.id, why: expect.stringContaining('PR #45880') }));
    const goals = Object.values(readLedger(d).goals);
    expect(goals.filter(g => g.status === 'placed')).toHaveLength(1);
    expect(goals.filter(g => g.status === 'verified')).toHaveLength(1);
  } finally { w.done(); }
});


test('unread open PR list does not hold a repair but running work still does', () => {
  for (const held of [false, true]) {
    const w = world({ lane: '', branch: 'fleet/repair' });
    try {
      const repair = { ...goalOf(45880, w.d.now.toISOString()), files: ['src/held.ts'] };
      const running = { ...goalOf(99999, w.d.now.toISOString()), id: 'RUNNING', status: 'placed', files: ['src/held.ts'] };
      const goals = held ? { [repair.id]: repair, RUNNING: running } : { [repair.id]: repair };
      const batches = held ? { prior: { id: 'prior', host: 'other', goals: ['RUNNING'], at: w.d.now.toISOString(), state: 'placed', account: null } } : {};
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals, batches }));
      const d = { ...w.d, ports: { ...w.d.ports, openPrs: () => { throw Error('unread'); } } };
      nodePlace(d);
      expect(w.launched.length).toBe(held ? 0 : 1);
    } finally { w.done(); }
  }
});

test('PR and running batch name the shared file while unrelated work launches', () => {
  for (const kind of ['pr', 'batch'] as const) {
    const w = world({ lane: '', branch: 'fleet/repair' });
    try {
      const held = { ...goalOf(45880, w.d.now.toISOString()), id: 'FEATURE-HELD', kind: 'feature', files: ['src/shared.ts'] };
      const free = goalOf(45880, w.d.now.toISOString());
      const running = { ...held, id: 'RUNNING', status: 'placed', batch: 'prior' };
      const goals = kind === 'batch' ? { [held.id]: held, [free.id]: free, RUNNING: running } : { [held.id]: held, [free.id]: free };
      const batches = kind === 'batch' ? { prior: { id: 'prior', host: 'other', goals: ['RUNNING'], at: w.d.now.toISOString(), state: 'placed', account: null } } : {};
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals, batches }));
      const openPrs = () => kind === 'pr' ? [{ number: 9001, title: 'other', body: '', state: 'OPEN', updatedAt: w.d.now.toISOString(), files: [{ path: 'src/shared.ts' }] }] : [];
      const d = { ...w.d, ports: { ...w.d.ports, openPrs } };
      nodePlace(d);
      expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'file-lane-wait', cell: 'FEATURE-HELD', why: kind === 'pr' ? 'src/shared.ts · open PR #9001' : 'src/shared.ts · batch prior' }));
      expect(readLedger(d).goals['FEATURE-HELD']!.status).toBe('verified');
      expect(w.launched).toHaveLength(1);
    } finally { w.done(); }
  }
});

test('overlap reservation names its file and owner while unrelated work launches', () => {
  const w = world({ lane: '', branch: 'fleet/repair' });
  try {
    const held = { ...goalOf(45880, w.d.now.toISOString()), id: 'FEATURE-OVERLAP', kind: 'feature', files: ['src/reserved.ts'] };
    const free = goalOf(45880, w.d.now.toISOString());
    writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals: { [held.id]: held, [free.id]: free }, batches: {} }));
    const { appendHotRow } = require('../feature-overlap/hot-record.js');
    appendHotRow(join(w.dir, '..', '..'), { at: w.d.now.toISOString(), kind: 'predict', cell: 'batch:other', pid: process.pid, files: ['src/reserved.ts'] });
    nodePlace(w.d);
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'file-lane-wait', cell: 'FEATURE-OVERLAP', why: expect.stringContaining('src/reserved.ts · overlap reservation batch:other') }));
    expect(readLedger(w.d).goals['FEATURE-OVERLAP']!.status).toBe('verified');
    expect(w.launched).toHaveLength(1);
  } finally { w.done(); }
});

test('unread PR list names each held goal while unrelated work launches', () => {
  const w = world({ lane: '', branch: 'fleet/repair' });
  try {
    const held = { ...goalOf(45880, w.d.now.toISOString()), id: 'FEATURE-HELD', kind: 'feature', files: ['src/held.ts'] };
    const free = goalOf(45880, w.d.now.toISOString());
    writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals: { [held.id]: held, [free.id]: free }, batches: {} }));
    nodePlace({ ...w.d, ports: { ...w.d.ports, openPrs: () => { throw Error('offline'); } } });
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'file-lane-wait', cell: 'FEATURE-HELD', why: expect.stringContaining('open PR list could not be read') }));
    expect(readLedger(w.d).goals['FEATURE-HELD']!.status).toBe('verified');
    expect(w.launched).toHaveLength(1);
  } finally { w.done(); }
});

test('conductor: done envelope failing proposal verification retains body-end and trailing push-refusal reason', () => {
  const w = world({ lane: '' });
  try {
    nodePlace(w.d);
    const batchId = readLedger(w.d).goals['LAND-REPAIR-45880']!.batch!;
    const mergeReport = `Merged PR #61313 (97a84f5aff41) with origin/main (df0c8a7b4a0) and committed at ead212c5d0e54ca6c94dad34f4d97b1f123e9ca8.\n${'merge-detail: verified file hunk cleanly\n'.repeat(40)}`;
    const refusalReason = 'PUSH_HOOK_REFUSAL: pre-receive hook declined protected branch push';
    const childReport = `${mergeReport}${refusalReason}\nCHILD_RESULT LAND-REPAIR-45880 pr=none`;
    nodeHarvest({ ...w.d, ports: { ...w.d.ports, readMission: () => ({ status: 'done', summary: childReport }) } });
    const after = readLedger(w.d);
    const goal = after.goals['LAND-REPAIR-45880']!;
    expect(goal.status).toBe('autopsy');
    expect(after.batches[batchId]!.produced?.['LAND-REPAIR-45880']).toBeUndefined();
    expect(after.batches[batchId]!.proposals?.['LAND-REPAIR-45880']?.proposalPr).toBeUndefined();
    expect(w.comments).toEqual([]);
    expect(goal.summary).toContain('proposal PR could not be verified: missing proposal PR number');
    expect(goal.summary!.length).toBeLessThanOrEqual(600);
    expect(goal.summary).toContain(refusalReason);
    const retainedBody = readFileSync(join(w.dir, 'body-ends', 'LAND-REPAIR-45880.txt'), 'utf8');
    expect(retainedBody).toContain('Merged PR #61313 (97a84f5aff41)');
    expect(retainedBody).toContain(refusalReason);
    expect(retainedBody).toContain('CHILD_RESULT LAND-REPAIR-45880 pr=none');
  } finally { w.done(); }
});
