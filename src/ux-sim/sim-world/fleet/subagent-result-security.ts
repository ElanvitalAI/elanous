// SUBAGENT-RESULT-SECURITY: a subagent's result leaves its capsule only when no changed file is on the security table.
// The batch, the driver, the shell tool, git and the pre-push hook are real; the model reply and the draft PR door are synthetic.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { escalation } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import type { ConductorDeps, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentCapsuleFleetDriver, lastToolLine } from '../../../worker/fleet-subagent-capsule.js';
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
  // Someone's security change landed right before the start, and the body goes back to the main before it: that change is not the body's.
  'older-main': `git checkout -q -B mine HEAD~1 && echo change >> src/plain.py; ${commit}`,
  'older-main-edited': `git checkout -q --detach HEAD~1 && echo change >> src/auth/session.py; ${commit}`,
  // Only the merge commit itself changes the security file: neither side of it did.
  'older-main-merge-only': `start=$(git rev-parse HEAD); git checkout -q --detach HEAD~1 && echo change >> src/plain.py; ${commit}; git -c user.name=sim -c user.email=sim@example.invalid merge -q --no-ff --no-commit "$start"; echo change >> src/auth/session.py; ${commit}`,
  // What the body can write about main does not move the point where it left main.
  'older-main-ref-moved': `git checkout -q --detach HEAD~1 && echo change >> src/auth/session.py; ${commit}; git update-ref refs/remotes/origin/main HEAD`,
  'older-main-grafted': `start=$(git rev-parse HEAD); git checkout -q --detach HEAD~1 && echo change >> src/auth/session.py; ${commit}; info=$(git rev-parse --git-common-dir)/info; mkdir -p "$info"; echo "$start $(git rev-parse HEAD)" > "$info/grafts"`,
  // The security file goes back to its old content, and the shallow file hides the parent that shows where: only the old main stays in sight.
  'older-main-shallowed': `old=$(git rev-parse HEAD~1); git checkout -q "$old" -- src/auth/session.py; echo change >> src/plain.py; ${commit}; own=$(git rev-parse HEAD); git checkout -q --detach "$(git -c user.name=sim -c user.email=sim@example.invalid commit-tree 'HEAD^{tree}' -p "$own" -p "$old" -m joined)"; echo "$own" > "$(git rev-parse --git-common-dir)/shallow"`,
  // No shared history with main: where it left main cannot be found.
  'older-main-no-fork': `git checkout -q --detach "$(git -c user.name=sim -c user.email=sim@example.invalid commit-tree 'HEAD~1^{tree}' -m root)" && echo change >> src/plain.py; ${commit}`,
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
  if (kind.startsWith('older-main')) { writeFileSync(join(repo, 'src/auth/session.py'), 'landed by someone else\n'); git(repo, ['commit', '-qam', 'landed']); git(repo, ['push', '-q', 'origin', 'main']); }
  if (kind === 'newer-main-relative') { git(repo, ['remote', 'set-url', '--push', 'origin', remote]); git(repo, ['remote', 'set-url', 'origin', '../remote.git']); }
  const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const store = new WorkerRegistryStore(':memory:'); const drafts: string[] = []; let shell = '';
  try {
    // The enclosing fleet's dispatch pin belongs to another repository, not this simulated remote.
    const env = { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined };
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      if (kind.startsWith('newer-main') && !shell) {
        const other = join(root, 'other'); git(root, ['clone', '-q', '-b', 'main', remote, other]);
        writeFileSync(join(other, 'src/auth/session.py'), 'landed by someone else\n'); git(other, ['commit', '-qam', 'landed']); git(other, ['push', '-q', 'origin', 'main']);
      }
      // Run the body action here rather than in a provider callback: simkit fences
      // providers and replaces that callback, but must not replace this fixture.
      try { shell = execFileSync('sh', ['-c', commands[kind]], { cwd: body.cwd, encoding: 'utf8', stdio: 'pipe' }) || 'no output'; }
      catch (error) { shell = String(error); }
      return { definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [], provider: testFakeLlmProvider };
    }, { ...realChildHarnessHost, git, prExists: () => true, openDraftPr: (_cwd, pr) => { drafts.push(pr.head); return `https://example.invalid/repo/pull/${drafts.length}`; } },
    { rulesGatePolicy: null, afterDone: null, spotCheckpointPolicy: { ...checkpoint, capsule: { ...checkpoint.capsule, everyMin: 60 } }, interruptionPoll: async () => null,
      env: { ...env, ELANOUS_CAPSULE_SHIP: kind === 'hq-ship' ? 'hq' : '' },
      ...(kind === 'policy-unreadable' ? { security4PolicyPath: join(root, 'missing.yaml') } : {}) }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'result', repo, env }), universe: 'sim',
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
    const ok = kind === 'allowed' || kind === 'newer-main' || kind === 'newer-main-relative' || kind === 'older-main'
      ? exported.length === 1 && drafts.length === 1 && next === null
      : state !== 'done' && exported.join() === (sent ? 'refs/heads/mine' : '')
        && summary.includes(sent ? 'branch already on the remote: mine' : 'no branch on the remote') && !local.length && !drafts.length && next === 'L3' && replies === 1
        // The false parent also tells the checkpoint that main holds this work already, so none is saved: only the export is judged here.
        && (kind === 'older-main-grafted' || kept.some(f => commands[kind].includes(f)));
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
    // The last tool of a body stands in its end, good or bad. A token that it typed or printed does not, also where the line is cut in the middle of it.
    const token = ['ghp', 'MadeUpForThisScene0123456789abcdef'].join('_'), rest = token.slice(4, 12);
    const lines = [lastToolLine('run_shell', { command: `${'x'.repeat(64)} --as ${token}` }, { output: `done\n${'y'.repeat(108)} ${token}` }),
      lastToolLine('run_shell', { command: `push https://me:${token}@example.invalid/r` }, { error: `refused: password=${rest}` }), lastToolLine('run_shell', { command: 'bun test a' }, { output: 'one\n 6 pass\n' })];
    ctx.recorder.event('last-tool', { lines });
    if (lines.join().includes(rest) || lines[2] !== 'run_shell bun test a → 6 pass') return { ok: false as const, reason: 'a token stands in the last tool line', diff: JSON.stringify(lines) };
    return { ok: true as const };
  },
}];
