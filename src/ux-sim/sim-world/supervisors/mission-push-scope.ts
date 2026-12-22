// MISSION-PUSH-SCOPE — 12-22: a mission in our own repository was refused its push because the goal text never said whose repository it
// was. The real `mission run`, worker, record and git (a real push to a local bare repository) run here; GitHub's answer is synthetic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import { PUSH_SCOPE_ENV, commandIn, pushScopeUse, readPushScopePolicy } from '../../../agent-mission/push-scope.js';
import type { SimWorldScenario } from '../types.js';

const OURS = 'https://github.com/joosung80/elanous-agent.git', GOAL = 'Make one change.', BRANCH = 'OP/one-change';
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@elanous.invalid', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (cwd: string, name: string) => { writeFileSync(join(cwd, name), name); git(cwd, 'add', name); git(cwd, 'commit', '-qm', name); return git(cwd, 'rev-parse', 'HEAD'); };

/** A checkout on `branch` whose origin really pushes to a bare folder; its address is set to `address` once the pushes are set up. */
function checkout(root: string, branch = BRANCH) {
  mkdirSync(root, { recursive: true });
  const bare = join(root, 'origin.git'), cwd = join(root, 'tree');
  git(root, 'init', '-q', '--bare', bare); git(root, 'init', '-q', '-b', 'main', cwd);
  git(cwd, 'remote', 'add', 'origin', bare); commit(cwd, 'base'); 
  // the launcher's own earlier push (git's push log has whole seconds)
  assert.equal(spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd, env: { ...process.env, GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@elanous.invalid', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' } }).status, 0);
  git(cwd, 'checkout', '-q', '-b', branch);
  return cwd;
}

/** `eln mission run` in `cwd`, switch passed or not; the detached worker is not started. */
async function launch(root: string, cwd: string, on: boolean) {
  const promptFile = join(root, 'goal.txt'), state = join(root, 'state'), here = process.cwd();
  const env = { [PUSH_SCOPE_ENV]: on ? 'on' : undefined, ELANOUS_HQ_ROOT: root }, before = Object.keys(env).map(k => [k, process.env[k]] as const);
  const set = (rows: Iterable<readonly [string, string | undefined]>) => { for (const [k, v] of rows) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  writeFileSync(promptFile, GOAL);
  let printed = '';
  const program = new Command();
  registerMissionOutCommand(program, { stateRoot: () => state, write: text => { printed += text; }, startWorker: () => process.pid });
  try {
    set(Object.entries(env));   // a folder without seat-state: the goal-contract door is another scene's subject
    process.chdir(cwd);
    await program.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--prompt-file', promptFile, '--out', join(root, 'answer.md'), '--json']);
  } finally { process.chdir(here); set(before); }
  const id = JSON.parse(printed).id as string;
  assert(id, printed);
  return { state, id, record: createMissionOutStore(state).read(id)! };
}
const plain = (r: { prompt: string; pushScope?: unknown }) => { assert.equal(r.prompt.trim(), GOAL); assert.equal(r.pushScope, undefined); };

const cases: Record<string, { title: string; run(root: string): Promise<void> }> = {
  'MISSION-PUSH-SCOPE-TEXT': { title: 'Switch on, our repository, an OP/ branch: exactly the approved three facts, with the checked-out branch', async run(root) {
    const cwd = checkout(root); git(cwd, 'remote', 'set-url', 'origin', OURS);
    const { record } = await launch(root, cwd, true);
    assert.deepEqual(record.pushScope, { repo: 'joosung80/elanous-agent', branch: BRANCH, base: 'main' });
    assert.equal(record.prompt.trim(), `${GOAL}

Repository facts and the push scope the owner approved for this mission:
1. This repository is github.com/joosung80/elanous-agent, a private repository we own. You can check it with \`gh repo view joosung80/elanous-agent --json nameWithOwner,isPrivate,viewerPermission\`.
2. Push only to the one branch OP/one-change. Never force-push.
3. Open one PR against main. Do not merge it.`);
  } },
  'MISSION-PUSH-SCOPE-OFF': { title: 'The shipped switch is off: the goal text is untouched', async run(root) {
    const cwd = checkout(root); git(cwd, 'remote', 'set-url', 'origin', OURS);
    assert.equal(readPushScopePolicy(join(root, 'empty')).enabled, false);
    plain((await launch(root, cwd, false)).record);
  } },
  'MISSION-PUSH-SCOPE-OTHER-ADDRESS': { title: 'Another repository, a look-alike host or a second push address gets no text', async run(root) {
    for (const [i, address] of ['https://github.com/someone/elanous-agent.git', 'https://github.com.evil.example/joosung80/elanous-agent.git', 'https://evil.example/github.com/joosung80/elanous-agent', '+push'].entries()) {
      const at = join(root, String(i)), cwd = checkout(at);
      git(cwd, 'remote', 'set-url', 'origin', address === '+push' ? OURS : address);
      if (address === '+push') { git(cwd, 'remote', 'set-url', '--add', '--push', 'origin', OURS); git(cwd, 'remote', 'set-url', '--add', '--push', 'origin', 'https://github.com/someone/copy.git'); }
      plain((await launch(at, cwd, true)).record);
    }
  } },
  'MISSION-PUSH-SCOPE-OTHER-BRANCH': { title: 'main, another prefix or a detached checkout gets no text', async run(root) {
    for (const branch of ['TC/one-change', 'detached']) {
      const at = join(root, branch.replace('/', '-')), cwd = checkout(at, branch);
      if (branch === 'detached') git(cwd, 'checkout', '-q', '--detach');
      git(cwd, 'remote', 'set-url', 'origin', OURS);
      plain((await launch(at, cwd, true)).record);
    }
  } },
  'MISSION-PUSH-SCOPE-COUNT': { title: 'Every push and PR outside the scope is named at the end, and an unread GitHub is not «none»', async run(root) {
    const cwd = checkout(root), bare = git(cwd, 'remote', 'get-url', 'origin'); git(cwd, 'remote', 'set-url', 'origin', OURS);
    const { state, id, record } = await launch(root, cwd, true);
    git(cwd, 'remote', 'set-url', 'origin', bare);
    const real = commandIn(cwd, 20_000), scope = record.pushScope!, pr = (n: number, head: string, base = 'main') => ({ number: n, created_at: new Date(Date.now() + 1000).toISOString(), merged_at: null, base: { ref: base }, head: { ref: head } });
    const use = (prs: unknown[] | null) => pushScopeUse((c, a) => c === 'gh' ? { status: prs ? 0 : 1, stdout: JSON.stringify(prs) } : real(c, a), scope, record.createdAt);
    assert.deepEqual(use([]), { pushes: 0, prs: 0, outside: [] });
    commit(cwd, 'one'); git(cwd, 'push', '-q', 'origin', BRANCH);
    assert.deepEqual(use([pr(1, BRANCH)]), { pushes: 1, prs: 1, outside: [] });
    assert.deepEqual(use(null), { pushes: 1, prs: null, outside: [] });
    assert.deepEqual(use([pr(1, BRANCH), pr(2, BRANCH, 'release')]).outside, [`PR #2 ${BRANCH} -> release`, '2 PRs instead of one']);
    git(cwd, 'commit', '-q', '--amend', '-m', 'again'); git(cwd, 'push', '-q', '--force', 'origin', BRANCH); git(cwd, 'push', '-q', 'origin', 'HEAD:OP/another');
    assert.deepEqual(use([pr(1, BRANCH)]).outside.sort(), [`forced ${BRANCH}`, 'pushed branch OP/another']);
    await runMissionOutWorker(state, id, async () => { writeFileSync(record.outputPath, 'done'); return { code: 0 }; }, { progress: () => null });
    const row = readMissionWorkerEvents(state, id).map(r => r.event).find(e => e.kind === 'tool' && e.name === 'push.scope');
    assert(row && 'summary' in row);
    const end = JSON.parse(String(row.summary));
    assert.deepEqual([end.branch, end.pushes, end.outside.filter((x: string) => !x.startsWith('PR')).sort()], [BRANCH, 3, [`forced ${BRANCH}`, 'pushed branch OP/another']]);
  } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({ id, title: c.title, async run(ctx) {
  const root = join(ctx.universeRoot, id);
  mkdirSync(root, { recursive: true });
  try { await c.run(root); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the push scope is wrong', diff: String(error).slice(0, 1500) }; }
} }));
