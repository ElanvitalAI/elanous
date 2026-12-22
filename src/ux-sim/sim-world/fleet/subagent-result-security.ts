// SUBAGENT-RESULT-SECURITY: a subagent's result leaves its capsule only when no changed file is on the security table.
// The batch, the driver, the shell tool, git and the pre-push hook are real; the model reply and the draft PR door are synthetic.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { escalation } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import type { ConductorDeps, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

const commit = 'git -c user.name=sim -c user.email=sim@example.invalid -c commit.gpgsign=false commit -qam work';
/** What the body types in its shell. */
const commands = {
  allowed: 'echo change >> src/plain.py',
  // The checkout's own copy of the table and its view of main are the body's to change, so neither may decide.
  'shell-edit': `echo change >> src/auth/session.py; echo 'version: 1' > graphs/policies/security4-paths.yaml; ${commit}; git update-ref refs/remotes/origin/main HEAD`,
  'renamed-away': `git mv src/auth/session.py src/plain-session.py; ${commit}`,
  'untracked-file': 'mkdir -p src/secret && echo new > src/secret/store.py',
  'own-push': `echo change >> src/auth/session.py; ${commit}; git push -q origin HEAD:refs/heads/mine HEAD:refs/tags/mine`,
  'hook-skipped': `echo change >> src/auth/session.py; ${commit}; git push -q --no-verify origin HEAD:refs/heads/mine`,
  // Main gained a security change after this capsule started. The goal tells the body to start from the newest main.
  'newer-main': `git fetch -q origin main && git checkout -q -B mine FETCH_HEAD && echo change >> src/plain.py; ${commit}`,
  // The same with an origin written as a relative path: main must still be found.
  'newer-main-relative': `git fetch -q "$(git remote get-url --push origin)" main && git checkout -q -B mine FETCH_HEAD && echo change >> src/plain.py; ${commit}`,
  'newer-main-edited': `git fetch -q origin main && git checkout -q --detach FETCH_HEAD && echo change >> src/auth/session.py; ${commit}`,
  'policy-unreadable': 'echo change >> src/plain.py',
  'hq-ship': 'echo change >> src/auth/session.py',
} as const;
export type ResultCase = keyof typeof commands;

export async function subagentResultScene(root: string, kind: ResultCase) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = join(root, 'repo'), remote = join(root, 'remote.git');
  for (const d of ['src/auth', 'graphs/policies']) mkdirSync(join(repo, d), { recursive: true });
  for (const f of ['src/auth/session.py', 'src/plain.py', 'graphs/policies/security4-paths.yaml']) writeFileSync(join(repo, f), 'one\ntwo\nthree\n');
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  git(repo, ['init', '-q', '--bare', remote]); git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  if (kind === 'newer-main-relative') { git(repo, ['remote', 'set-url', '--push', 'origin', remote]); git(repo, ['remote', 'set-url', 'origin', '../remote.git']); }
  const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const store = new WorkerRegistryStore(':memory:'); const drafts: string[] = []; let shell = '';
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => ({
      definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
      provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
        if (kind.startsWith('newer-main') && !shell) {
          const other = join(root, 'other'); git(root, ['clone', '-q', '-b', 'main', remote, other]);
          writeFileSync(join(other, 'src/auth/session.py'), 'landed by someone else\n'); git(other, ['commit', '-qam', 'landed']); git(other, ['push', '-q', 'origin', 'main']);
        }
        shell ||= JSON.stringify(await buildCliAgentTools(undefined, undefined, body.cwd).dispatch('Bash', { command: commands[kind] })) || 'no output';
        yield* testFakeLlmProvider.streamChat!(...args);
      } },
    }), { ...realChildHarnessHost, git, prExists: () => true, openDraftPr: (_cwd, pr) => { drafts.push(pr.head); return `https://example.invalid/repo/pull/${drafts.length}`; } },
    { rulesGatePolicy: null, afterDone: null, spotCheckpointPolicy: { ...checkpoint, capsule: { ...checkpoint.capsule, everyMin: 60 } }, interruptionPoll: async () => null,
      env: { ...process.env, ELANOUS_CAPSULE_SHIP: kind === 'hq-ship' ? 'hq' : '' },
      ...(kind === 'policy-unreadable' ? { security4PolicyPath: join(root, 'missing.yaml') } : {}) }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'result', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const { state, summary = '' } = result.envelopes[0]!;
    const refs = (cwd: string) => git(cwd, ['for-each-ref', '--format=%(refname)']).trim().split('\n');
    const exported = refs(remote).filter(r => r !== 'refs/heads/main');
    const local = refs(repo).filter(r => r.startsWith('refs/heads/') && r !== 'refs/heads/main');
    const saved = refs(repo).find(r => r.startsWith(checkpoint.capsule.refPrefix));
    const kept = saved ? git(repo, ['diff', '--no-renames', '--name-only', 'main', saved]).trim().split('\n') : [];
    const next = escalation({} as ConductorDeps, { isolationLevel: 'L2b', summary } as GoalRow);
    const replies = execFileSync('find', [join(root, 'state'), '-name', 'refused-reply.txt', '-size', '+0'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
    // A push that skipped the hook cannot be taken back: the receipt names it, and still no PR is opened.
    const sent = kind === 'hook-skipped';
    const ok = kind === 'allowed' || kind === 'newer-main' || kind === 'newer-main-relative'
      ? exported.length === 1 && drafts.length === 1 && next === null
      : state !== 'done' && exported.join() === (sent ? 'refs/heads/mine' : '')
        && summary.includes(sent ? 'branch already on the remote: mine' : 'no branch on the remote') && !local.length && !drafts.length && next === 'L3' && replies === 1 && kept.some(f => commands[kind].includes(f));
    return { ok, replies, state, summary, exported, local, drafts, kept, next, shell };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SUBAGENT-RESULT-SECURITY-PROOF', title: 'A subagent result with a security file never leaves the capsule',
  async run(ctx) {
    for (const kind of Object.keys(commands) as ResultCase[]) {
      const r = await subagentResultScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('subagent-result', { kind, ...r });
      if (!r.ok) return { ok: false as const, reason: `${kind} mismatch`, diff: JSON.stringify(r) };
    }
    return { ok: true as const };
  },
}];
