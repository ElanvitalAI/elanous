// REPAIR-GOALS-GO-TO-SUBAGENTS: a repair of the fleet's own pull request is done by a subagent, and HQ pushes it.
// Real: the place, harvest and autopsy nodes, the reading and seeding of the pull request, the batch, the subagent driver with its checkout, shell
// and result check, the hand-over branch and the push of HQ, all between four git repositories. Synthetic: the model's reply, the list of pull
// requests and the ssh hop.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { landHoldOf, liveRepairFacts, repairFactsReader, liveRepairWhy, liveSeedRepair } from '../../../kit/fleet-conductor/light-repair.js';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { loadRepairCellPolicy, repairCellPass, type RepairCellDeps } from '../../../land-graph/repair-cell.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'worker-1', START = Date.parse('2026-12-23T00:00:00Z');
export const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
interface Pr { branch: string; file?: string; title?: string; labels?: string[]; state?: string; conflict?: boolean; /** what the pull request, and main after it, write into `file` */ text?: string; main?: string; /** main deletes `file` */ gone?: boolean; /** out of draft */ ready?: true }

export async function world(root: string, prs: Record<number, Pr>, ids = Object.keys(prs).map(n => `LAND-REPAIR-${n}`), share = 1, behind: boolean | 'shut' = false, most?: number, keepPrs: readonly number[] = []) {
  const at = (d: string) => join(root, d), origin = at('origin.git'), hq = at('hq'), host = at('host'), state = at('state'), dir = join(state, 'loop-agents/fleet-conductor');
  for (const d of ['seed/src/auth', 'seed/src/billing', 'seed/graphs/policies', 'state/land-graph']) mkdirSync(at(d), { recursive: true });
  mkdirSync(dir, { recursive: true });
  const seed = at('seed');
  for (const f of ['src/part.py', 'src/shared.py', 'src/both.test.ts', 'src/auth/session.py', 'src/billing/charge.py']) writeFileSync(join(seed, f), f.endsWith('.test.ts') ? "test('old', () => { expect(old).toBe(0); });\n" : 'one\n');
  writeFileSync(join(seed, 'graphs/policies/security4-paths.yaml'), 'version: 1\n');
  for (const d of ['scripts/ratchets', 'test']) mkdirSync(join(seed, d), { recursive: true });
  writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(at('typecheck-asked'))}, 'x'); process.exit(1);`);
  writeFileSync(join(seed, 'scripts/ci-isolation-hardcode-gate.ts'), 'process.exit(0);');
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(seed, f), "import { test } from 'bun:test'; test('ok', () => {});\n");
  git(seed, ['init', '-q', '-b', 'main']); git(seed, ['add', '.']); git(seed, ['commit', '-qm', 'base']);
  git(root, ['init', '-q', '--bare', '-b', 'main', origin]); git(seed, ['remote', 'add', 'origin', origin]); git(seed, ['push', '-q', 'origin', 'main']);
  const push = (branch: string, file: string, text: string) => {
    git(seed, ['fetch', '-q', 'origin']); git(seed, ['checkout', '-q', '--detach', `origin/${branch}`]);
    mkdirSync(join(seed, file, '..'), { recursive: true }); writeFileSync(join(seed, file), text); git(seed, ['add', '-A']); git(seed, ['commit', '-qm', `${branch}: ${text.trim()}`]); git(seed, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  };
  for (const [n, p] of Object.entries(prs)) { git(seed, ['push', '-q', 'origin', `origin/main:refs/heads/${p.branch}`]); push(p.branch, p.file ?? 'src/part.py', p.text ?? `change of ${n}\n`); }
  for (const p of Object.values(prs)) { if (p.main) push('main', p.file ?? 'src/part.py', p.main);
    if (p.gone) { git(seed, ['fetch', '-q', 'origin']); git(seed, ['checkout', '-q', '--detach', 'origin/main']); git(seed, ['rm', '-q', p.file!]); git(seed, ['commit', '-qm', 'gone']); git(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/main']); } }
  if (Object.values(prs).some(p => p.conflict)) push('main', 'src/shared.py', 'main went another way\n');
  if (behind) push('main', 'src/shared.py', 'main went on\n'), Object.values(prs).forEach(p => { git(seed, ['checkout', '-q', '--detach', 'origin/main']); writeFileSync(join(seed, 'src/part.py'), 'newer\n'); git(seed, ['commit', '-qam', 'on new main']); git(seed, ['push', '-qf', 'origin', `HEAD:refs/heads/${p.branch}`]); });
  for (const d of [hq, host]) git(root, ['clone', '-q', '-b', 'main', origin, d]);
  // Both checkouts need the PR refs even when the product does not seed them on placement.
  for (const d of [hq, ...(!behind ? [host] : [])]) for (const p of Object.values(prs))
    git(d, ['fetch', '-q', 'origin', `+refs/heads/${p.branch}:refs/heads/${p.branch}`]);
  if (behind) for (const args of [['checkout', '-q', '-B', 'main', 'HEAD~1'], ['for-each-ref', '--format=delete %(refname)', 'refs/remotes']]) { const out = git(host, args); if (out) execFileSync('git', ['-C', host, 'update-ref', '--stdin'], { input: out.split('\n').filter(l => !l.endsWith('/HEAD')).join('\n') }); }
  writeFileSync(join(host, '.git/info/exclude'), '.elanous/\n');   // the real repository ignores the folder a body's tools write their log into
  // The host has no login: its own way to the remote is shut after the clone.
  git(host, ['remote', 'set-url', '--push', 'origin', at('no-login')]); if (behind === 'shut') git(host, ['remote', 'set-url', 'origin', at('no-login')]);
  const hop = at('hop'); writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
  const open = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: state });
  if (!open.ok) throw Error(JSON.stringify(open));
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, foreignPr: { ...shipped.foreignPr, keepPrs }, placement: { ...shipped.placement, remoteRepo: host, hostBatchesMax: 100, hostCoresPerBatch: 1 }, ship: { ...shipped.ship, cwd: hq, gitSsh: hop, repairSeedMaxBytes: most ?? shipped.ship.repairSeedMaxBytes },
    yield: { ...shipped.yield, subagentShare: share, subagentHostMax: 9, subagentCodeMax: 9, subagentBrainMax: 9 } };
  const goal = (id: string): GoalRow => ({ id, version: 'sim', kind: 'land-repair', world: 'ops', priority: 'P0', title: id, done: 'the check is green', route: 'goal', why: '', status: 'verified', attempts: 0,
    at: new Date(START).toISOString(), triedHosts: [], goal: writeGoal({ id, version: 'sim', priority: 'P0', title: id, done: 'the check is green', kind: 'land-repair', world: 'ops' }, 'src/part.py is red', policy) });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(ids.map(id => [id, goal(id)])), batches: {}, pregates: {} }));
  const cells: (BoardItem & { version: string })[] = [];
  const launches: { batch: string; kind: string; goals: readonly BatchGoalRow[]; env: Record<string, string> }[] = [], answers: Record<string, string> = {};
  const tip = (branch: string) => git(origin, ['rev-parse', branch]).trim();
  const ports = {
    boards: () => ['sim'], throughput: () => ({ lands: 0, target: 20 }), boardList: () => cells, boardSet: () => true, brain: async () => null, mail: () => false, mergedOnMain: () => false,
    hosts: () => [HOST], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 16 }),
    accountPin: () => ({ account: null, why: 'sim', brain: { route: 'sim', payer: 'sim' } }),
    launch: (_h: string, batch: string, goals: readonly BatchGoalRow[], env: Record<string, string>, kind = 'child-harness') => { launches.push({ batch, goals, env, kind }); return { ok: true, detail: 'launched' }; },
    readBatch: (_h: string, batch: string) => answers[batch] ?? null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => true,
    prView: (n: number) => { const p = prs[n]!; return { state: p.state ?? 'OPEN', isDraft: !p.ready, head: tip(p.branch), branch: p.branch, base: 'main', title: p.title ?? 'fleet: a part', body: '', labels: p.labels ?? [], isCrossRepository: false }; },
    hqLaneText: () => '', landHold: (n: number) => landHoldOf(state, n),
    repairWhy: liveRepairWhy(() => [...ids.map(id => ({ id, body: 'src/part.py is red' })), ...cells]), repairFacts: repairFactsReader(policy, hq), seedRepair: (h: string, t: Parameters<NonNullable<ConductorPorts['seedRepair']>>[1]) => liveSeedRepair(h, t, policy, hq), shipToHq: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => liveShipToHq(input, policy, hq),
  } as unknown as Partial<ConductorPorts> as ConductorPorts;
  let minute = 0;
  const d = (): ConductorDeps => ({ now: new Date(START + ++minute * 60_000), dir, runId: 'sim', policy, ports });
  const placed = () => { const before = launches.length; nodePlace(d()); return launches.slice(before); };
  /** The body of one launch: the shipped batch and driver on the host, where the model types one command each time it is asked. */
  const body = async (x: (typeof launches)[number] | undefined, command: string | readonly string[], during?: () => void, heard: string[] = []) => {
    if (!x) return { state: 'not placed', summary: readFileSync(join(dir, 'events.jsonl'), 'utf8').slice(-900) };
    const store = new WorkerRegistryStore(':memory:'), checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))); const commands = [command].flat(); let typed = 0;
    try {
      const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), b => ({ definition: { name: 'repair', tools: [], systemPrompt: 'Repair.', omitInheritedContext: true }, tools: [],
        provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
          heard.push(JSON.stringify(args[0]));
          if (typed < commands.length) { if (!typed) during?.(); await buildCliAgentTools(undefined, undefined, b.cwd).dispatch('Bash', { command: commands[typed++]! }); }
          yield* testFakeLlmProvider.streamChat!(...args);
        } } }), { ...realChildHarnessHost, git, prHead: () => { throw Error('the body asked GitHub'); }, openDraftPr: () => { throw Error('the body opened a pull request'); } },
      { rulesGatePolicy: null, afterDone: null, spotCheckpointPolicy: { ...checkpoint, capsule: { ...checkpoint.capsule, everyMin: 60 } }, interruptionPoll: async () => null, env: { ...process.env, ...x.env } }, { read: () => undefined });
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: x.batch, repo: host }), universe: 'sim', stateRoot: state, configDir: at('config'), prodRoot: at('prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
      const r = await ownBrain(() => runFleetBatch({ goals: x.goals.map(({ id, goal: text, pr, isolationTags }) => ({ id, goal: text, pr, isolationTags })), kind: 'subagent', params: { repo: host, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
        host: { hostname: HOST, totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) }));
      answers[x.batch] = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: r.envelopes })}`;
      return r.envelopes[0]!;
    } finally { store.close(); }
  };
  /** Run the real child-harness and retain its actual batch envelope for harvest. Only the model process is synthetic. */
  const capsuleBody = async (x: (typeof launches)[number], script = `await Bun.write('src/part.py', await Bun.file('src/part.py').text() + 'repaired\\n');`) => {
    const store = new WorkerRegistryStore(':memory:');
    let cwd = '';
    const saved = Object.fromEntries(Object.keys(x.env).map(key => [key, process.env[key]]));
    Object.assign(process.env, x.env);
    try {
      // This world's repositories have their own history, not the caller's pinned universe HEAD.
      const { ELANOUS_UNIVERSE_HEAD_SHA: _outerHead, ELANOUS_CAPSULE_PROD_DISPATCH: _prodDispatch, ...isolatedEnv } = { ...process.env, ...x.env };
      // This scene substitutes the model process; it is not a production dispatch.
      delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, git,
        start: (_args, dir) => { cwd = dir; return spawn(process.execPath, ['-e', `${script} console.log(JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'sim', engine: 'graph' }));`], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }); },
        openDraftPr: () => { throw Error('capsule must not open a PR'); },
      }, { env: isolatedEnv, afterDone: null, interruptionPoll: async () => null });
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: x.batch, repo: host }), universe: 'sim', stateRoot: state, configDir: at('config'), prodRoot: at('prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
      const r = await ownBrain(() => runFleetBatch({ goals: x.goals.map(({ id, goal, pr, isolationTags }) => ({ id, goal, pr, isolationTags })), kind: 'child-harness', params: { repo: host, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: HOST, totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) }));
      answers[x.batch] = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: r.envelopes })}`;
      return { envelope: r.envelopes[0]!, cwd, worktrees: git(host, ['worktree', 'list', '--porcelain']) };
    } finally {
      for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      store.close();
    }
  };
  /** The review of a pull request failed: the landing makes the repair cell, and the conductor makes the goal from it. */
  const reviewFails = async (n: number) => {
    const p = prs[n]!, info = { number: n, head: tip(p.branch), base: 'main', draft: false, state: 'OPEN' as const, title: 'fleet: a part', author: 'fleet', files: ['src/part.py'], headRef: p.branch };
    const add: RepairCellDeps['add'] = (version, x) => { cells.push({ ...x, version, status: 'yellow' }); };
    const pass = repairCellPass({ policy: loadRepairCellPolicy, board: () => ({ version: 'sim', ids: new Set(cells.map(c => String(c.id))) }), add, mustFix: () => ['src/part.py: the empty list is not handled'] },
      [{ pr: n, head: info.head, action: 'refuse', cls: 'review-must-fix', why: 'the review failed' }] as never, new Map([[n, info]]), [], true);
    for (const node of ['read', 'route', 'write', 'verify'] as const) await runConductorNode(node, d());
    return pass.error ?? pass.outcomes.map(o => o.action);
  };
  /** A body whose own check let this file through: the commit is on the host, and only HQ can still stop it. */
  const answer = (x: (typeof launches)[number], file: string | ((folder: string) => void)) => {
    const from = x.env.ELANOUS_REPAIR_HEAD!, at_ = at('stray'); git(host, ['worktree', 'add', '-q', '--detach', at_, from]);
    if (typeof file === 'string') { writeFileSync(join(at_, file), 'changed\n'); git(at_, ['commit', '-qam', 'repair']); } else file(at_); git(host, ['update-ref', 'refs/heads/capsule/stray', git(at_, ['rev-parse', 'HEAD']).trim()]);
    answers[x.batch] = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: x.goals[0]!.id, state: 'done', summary: `CAPSULE_SHIP ${x.goals[0]!.id} branch=capsule/stray head=${git(at_, ['rev-parse', 'HEAD']).trim()} original=${from}` }] })}`;
  };
  /** Somebody pushes to the branch after HQ read it, while HQ's own push is on its way. */
  const race = (branch: string, file: string, text: string) => {
    git(seed, ['fetch', '-q', 'origin']); git(seed, ['checkout', '-q', '--detach', `origin/${branch}`]); writeFileSync(join(seed, file), text); git(seed, ['commit', '-qam', 'race']);
    writeFileSync(join(hq, '.git/hooks/pre-push'), `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT\nrm -f '${join(hq, '.git/hooks/pre-push')}'\ngit -C '${seed}' push -q origin HEAD:refs/heads/${branch}\n`, { mode: 0o700 });
    return git(seed, ['rev-parse', 'HEAD']).trim();
  };
  /** How often HQ asks the remote for `n` pull requests, and what it learns, each read alone or all in one tick. */
  const asks = (once: boolean) => {
    const log = at(`asks-${once}`), pack = at('upload-pack'); writeFileSync(log, ''); writeFileSync(pack, `#!/bin/sh\necho x >> '${log}'\nexec git-upload-pack "$@"\n`, { mode: 0o700 });
    git(hq, ['config', 'remote.origin.uploadpack', pack]);
    const reader = once ? repairFactsReader(policy, hq) : (t: Parameters<typeof liveRepairFacts>[0]) => liveRepairFacts(t, policy, hq);
    const trace = at(`git-trace-${once}`), previousTrace = process.env.GIT_TRACE2_EVENT;
    writeFileSync(trace, ''); process.env.GIT_TRACE2_EVENT = trace;
    let facts: ReturnType<typeof liveRepairFacts>[];
    try { facts = Object.entries(prs).map(([n, p]) => reader({ pr: Number(n), branch: p.branch, head: tip(p.branch) })); }
    finally { if (previousTrace === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = previousTrace; }
    const commands = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { event: string; argv?: string[] })
      .filter(row => row.event === 'start' && row.argv?.[0] === 'git').map(row => row.argv!);
    const asked = readFileSync(log, 'utf8').length / 2, old = reader({ pr: 0, branch: Object.values(prs)[0]!.branch, head: tip('main') });
    git(hq, ['config', '--unset', 'remote.origin.uploadpack']);
    return { facts, old, asked, commands };
  };
  const sent = () => git(host, ['for-each-ref', '--format=x', 'refs/heads/capsule-base']).trim() !== '';
  /** The read of a round, on a build installed at `installedAt`; `gone` = the host does not answer. */
  const reread = async (installedAt: string, lane = '', gone = false) => { const x = d(); await runConductorNode('read', { ...x, ports: { ...ports, comebackInstallAt: () => installedAt, hqLaneText: () => lane } }); if (gone) renameSync(host, at('host-gone')); await nodeShipRound(d()); };
  return { deps: d, d, policy, at, reread, launches, asks, race, answer, sent, reviewFails, placed, body, harvest: async () => { nodeHarvest(d()); await nodeShipRound(d()); }, settle: async (with_: ConductorDeps) => { nodeHarvest(with_); await nodeShipRound(d()); }, autopsy: () => runConductorNode('autopsy', d()), row: (id = ids[0]!) => readLedger(d()).goals[id]!, batches: () => Object.values(readLedger(d()).batches),
    push, tip, capsuleBody,
    show: (branch: string, file: string) => git(origin, ['show', `${branch}:${file}`]), grew: (from: string, branch: string) => { try { git(origin, ['merge-base', '--is-ancestor', from, branch]); return from !== tip(branch); } catch { return false; } },
    heads: () => git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').sort(), log: () => readFileSync(join(dir, 'events.jsonl'), 'utf8'), state };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GOALS-GO-TO-SUBAGENTS', title: 'A subagent repairs a pull request of the fleet and HQ pushes it, never over somebody else\'s work',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      const own = { 42: { branch: 'fleet/part-42' } };
      // the ordinary way: placed as a subagent, no login used, pushed by HQ to that branch only
      const a = await world(join(root, 'whole'), own), before = a.tip('fleet/part-42'), [first, ...more] = a.placed();
      // Fail here, before a missing placement can make later git operations crash.
      if (first?.kind !== 'subagent' || more.length !== 0)
        return simWorldFailure('assertion: eligible repair must be placed as one subagent at share 1', JSON.stringify({ kinds: [first, ...more].map(x => x?.kind) }));
      const made = await a.body(first, 'echo repaired >> src/part.py'); await a.harvest();
      if (!a.grew(before, 'fleet/part-42') || a.show('fleet/part-42', 'src/part.py') !== 'change of 42\nrepaired\n')
        return simWorldFailure('assertion: the fixed commit must reach the PR branch', JSON.stringify({ before, after: a.tip('fleet/part-42'), body: made.summary }));
      // foreign_pr.keep_prs excludes a seat's branch (fleet-owned branches have a different rule, #62447).
      const excluded = await world(join(root, 'excluded'), { 42: { branch: 'UX/part-42' } }, undefined, 1, false, undefined, [42]);
      const excludedPlacements = [...excluded.placed(), ...excluded.placed()];
      if (excludedPlacements.length !== 0)
        return simWorldFailure('assertion: an excluded PR must be placed zero times', JSON.stringify({ placements: excludedPlacements.map(x => ({ kind: x.kind, goals: x.goals.map(g => g.id) })) }));
      const whole = [a.sent(), first?.kind, more.length, first?.env.ELANOUS_REPAIR_HEAD === before, made.state, a.show('fleet/part-42', 'src/part.py'), a.grew(before, 'fleet/part-42'), a.heads().join(), a.row().pr ?? a.row().ship?.pr, a.row().ship?.head === a.tip('fleet/part-42')];
      // U1 a failed review makes the goal by itself, and its repair reaches the branch
      const u = await world(join(root, 'review'), own, []), cell = await u.reviewFails(42), asked = u.placed(), told = asked[0]?.goals[0]?.goal ?? '';
      await u.body(asked[0], 'echo repaired >> src/part.py'); await u.harvest();
      const review = [cell, asked.map(x => x.kind), told.includes('the empty list is not handled'), /gh pr view|gh pr checks/.test(told), u.show('fleet/part-42', 'src/part.py')];
      // the same, but the head moves while HQ pushes
      const r = await world(join(root, 'race'), own), [q] = r.placed(); await r.body(q, 'echo repaired >> src/part.py');
      const other = r.race('fleet/part-42', 'src/shared.py', 'just before\n'); await r.harvest();
      const raced = [r.tip('fleet/part-42') === other, r.row().status, r.row().attempts, r.placed()[0]?.env.ELANOUS_REPAIR_HEAD === other];
      // the repair itself goes into a security file: HQ looks once more before it pushes, and a heavier body takes over
      const s = await world(join(root, 'strays'), own), [z] = s.placed(), at = s.tip('fleet/part-42');
      s.answer(z!, 'src/auth/session.py'); await s.harvest();
      const strays = [z?.kind, s.tip('fleet/part-42') === at, s.row().status, s.row().isolationLevel, /"why":"the repair touched: [^"]*src\/auth\/session.py/.test(s.log())];
      // a host without the commit that the pull request left main at fetches main itself; when it cannot, it gets nothing from HQ
      const slow = await world(join(root, 'late'), own, undefined, 1, true), late = [slow.placed().map(x => x.kind), slow.sent(), /"repair-not-seeded"/.test(slow.log()), existsSync(join(root, 'late/host/.git/elanous-fetch-coalesce/repository-fetch.lock'))];
      const o = await world(join(root, 'behind'), own, undefined, 1, 'shut'), old = [o.placed().map(x => x.kind), o.sent(), /"repair-not-seeded"/.test(o.log())];
      const v = await world(join(root, 'big'), own, undefined, 1, false, 1), big = [v.placed().map(x => x.kind), v.sent(), /pull request are \d+ bytes, over 1/.test(v.log())];
      // the share draws new work only: at zero the same repair still goes to a subagent (RED-REPAIR-STARTS-NOW)
      const without = (await world(join(root, 'share'), own, undefined, 0)).placed().map(x => x.kind);
      // E1 the head moves during the repair: nothing is pushed over it, and the goal starts again from the new head
      const b = await world(join(root, 'moved'), own), [m] = b.placed();
      await b.body(m, 'echo repaired >> src/part.py', () => b.push('fleet/part-42', 'src/shared.py', 'somebody else\n'));
      const theirs = b.tip('fleet/part-42'); await b.harvest();
      const kept = b.tip('fleet/part-42') === theirs, back = [b.row().status, b.row().attempts], [again] = b.placed();
      await b.body(again, 'echo repaired >> src/part.py'); await b.harvest();
      const moved = [kept, ...back, again?.kind, again?.env.ELANOUS_REPAIR_HEAD === theirs, b.show('fleet/part-42', 'src/shared.py'), b.show('fleet/part-42', 'src/part.py')];
      // E2 held, security, money, another seat's branch: each keeps the way it has today
      // A seat's branch only waits («the owner may still be working on the branch»): no heavier body is marked, for a light one may take it when the owner is done.
      const kinds: [string, Pr][] = [['label', { branch: 'fleet/a', labels: ['hold:review'] }], ['landing hold', { branch: 'fleet/b' }], ['security', { branch: 'fleet/c', file: 'src/auth/session.py' }], ['money', { branch: 'fleet/d', file: 'src/billing/charge.py' }],
        ['seat', { branch: 'UX/e' }]];
      const stays: unknown[] = [];
      for (const [name, pr] of kinds) {
        const w = await world(join(root, `stays-${name.replace(' ', '-')}`), { 7: pr });
        if (name === 'landing hold') writeFileSync(join(w.state, 'land-graph/holds.json'), JSON.stringify({ 7: { by: 'OP', reason: 'money: the owner reads it first' } }));
        const out = w.placed();
        stays.push([name, out.some(x => x.kind === 'subagent'), w.row().isolationLevel, /"repair-stays-heavy".*"why":"([a-z]+)/.exec(w.log())?.[1]]);
      }
      // E3 closed before the start, and closed during the repair: nothing is written to its branch, and it does not start again
      const c = await world(join(root, 'closed'), { 42: { branch: 'fleet/part-42', state: 'MERGED' } }), none = c.placed().length, open = { 42: { branch: 'fleet/part-42', state: 'OPEN' } };
      const e = await world(join(root, 'closes'), open), was = e.tip('fleet/part-42'), [x] = e.placed();
      await e.body(x, 'echo repaired >> src/part.py', () => { open[42].state = 'CLOSED'; }); await e.harvest();
      const closed = [none, c.row().status, e.tip('fleet/part-42') === was, e.placed().length, e.row().status];
      // E5 two goals for one pull request: one body
      const t = await world(join(root, 'twice'), own, ['LAND-REPAIR-42', 'LAND-REPAIR-042']), one = t.placed().length, two = t.placed().length;
      // E6 a repair that failed in a subagent goes on in a heavier body
      const f = await world(join(root, 'fails'), { ...own, 43: { branch: 'fleet/part-43' } }), [y] = f.placed(), failed = await f.body(y, 'true'); await f.harvest(); await f.autopsy();
      const next = f.row('LAND-REPAIR-43').status;
      const level = f.row().isolationLevel;
      const heavier = f.placed().map(z => z.kind);
      const got = { whole, moved, stays, closed, twice: [one, two], fails: [failed.state, level, next, heavier], review, without, strays, late, old, big, raced };
      const want = { whole: [true, 'subagent', 0, true, 'done', 'change of 42\nrepaired\n', true, 'fleet/part-42,main', 42, true], moved: [true, 'verified', 0, 'subagent', true, 'somebody else\n', 'change of 42\nrepaired\n'],
        stays: kinds.map(([name], i) => [name, false, name === 'seat' ? undefined : 'L3', ['held', 'held', 'security', 'security', 'the'][i]]), closed: [0, 'carded', true, 0, 'carded'], twice: [1, 0], fails: ['failed', 'L3', 'placed', ['child-harness']],
        review: [['added'], ['subagent'], true, false, 'change of 42\nrepaired\n'], without: ['subagent'],
        strays: ['subagent', true, 'verified', 'L3', true], late: [['subagent'], true, false, false], old: [['child-harness'], false, true], big: [['child-harness'], false, true], raced: [true, 'verified', 0, true] };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : simWorldFailure('a repair went to the wrong body, or its push was wrong', JSON.stringify({ got, want, made: made.summary, why: failed.summary, log: r.log().slice(-1800), told }));
    } finally { setTestStateRoot(previous ?? null); }
  },
}, {
  id: 'REPAIR-FACTS-READ-ONCE', title: 'Four waiting repairs cost one read of main and one list of branches, and say the same as four reads',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      const w = await world(join(root, 'four'), { 1: { branch: 'fleet/a' }, 2: { branch: 'fleet/b', file: 'src/auth/session.py' }, 3: { branch: 'fleet/c', file: 'src/shared.py', conflict: true }, 4: { branch: 'fleet/d' } });
      const each = w.asks(false), once = w.asks(true), got = { each: each.asked, once: once.asked, same: JSON.stringify(each.facts) === JSON.stringify(once.facts), conflict: once.facts.map(f => f?.conflict), old: [each.old, once.old] };
      ctx.recorder.event('repair-facts', got);
      return JSON.stringify(got) === JSON.stringify({ each: 4, once: 2, same: true, conflict: [false, false, true, false], old: [null, null] }) ? { ok: true as const } : simWorldFailure('the repairs were read wrongly or too often', JSON.stringify(got));
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
