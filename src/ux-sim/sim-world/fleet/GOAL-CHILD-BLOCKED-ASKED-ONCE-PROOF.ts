// CHILD-BLOCKED-ASKED-ONCE: a child harness that gives up with the delivery still open is asked once more, in its own session.
// CAPSULE-PUSH-DEPS: the push check brings the type packages a checkout lacks instead of refusing the commit.
// Real: the child harness driver, git, the push check and `bun install` from a local package. Synthetic: the child process and the checker.
import { execFileSync, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { CODE_RECEIPT } from '../../../worker/code-deliverable.js';
import { resolveBatchGoalBody } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const gitIn = (cwd: string) => (...args: string[]) => {
  const r = gitAt(cwd)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', ...args]);
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

function repoWithOrigin(root: string, files: Readonly<Record<string, string>> = {}) {
  const repo = join(root, 'repo'), origin = join(root, 'origin.git');
  mkdirSync(repo, { recursive: true }); mkdirSync(origin);
  gitIn(origin)('init', '--bare');
  const git = gitIn(repo);
  git('init', '-b', 'main');
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
  git('add', '-A'); git('commit', '--allow-empty', '-m', 'base');
  git('remote', 'add', 'origin', origin); git('push', 'origin', 'main');
  return { repo, git, base: git('rev-parse', 'HEAD') };
}

/** One child harness on one CODE goal. `turn` is the synthetic child: it gets its turn number and prompt, and returns its last words. */
export async function runChild(root: string, turn: (n: number, prompt: string, cwd: string, artifacts: string) => string, files: Readonly<Record<string, string>> = {},
  runBody?: NonNullable<NonNullable<Parameters<typeof createChildHarnessFleetDriver>[1]>['runBody']>) {
  const { repo, base, git } = repoWithOrigin(root, files);
  const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
  if (!body.ok) throw new Error('the CODE goal has no body');
  const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'one', repo, universe: 'test' }),
    stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
  let n = 0; let resumed = 0;
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, start(argv, cwd, env) {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
    if (argv.includes('--session')) resumed += 1;
    setTimeout(() => {
      n += 1;
      let reply: string;
      try { reply = turn(n, argv.join(' '), cwd, env.ELANOUS_ELAN_ARTIFACTS!); } catch (error) { reply = `CHILD_HARNESS_END blocked fixture broke: ${String(error)}`; }
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'same', reply })}\n`));
      child.emit('close', 0);
    }, 0);
    return child as unknown as ChildProcess;
  } }, { afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null, continueSettings: { maxContinues: 3, perTurnWallMs: 900_000 }, ...(runBody ? { runBody } : {}) });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const run = await driver.spawn({ goal: 'Add one file', owner: 'sim', params: { repo, workdir, ...body.params } }, policy, () => {});
  await driver.cleanup!(run.ref, policy);
  const result = (await driver.collect(run.ref, policy, 'done')).result!;
  return { ok: result.ok, turns: n, resumed, base, summary: result.summary, pushed: git('ls-remote', '--heads', 'origin').split('\n').filter(l => !l.endsWith('/main')) };
}

function deliver(cwd: string, artifacts: string): void {
  const git = gitIn(cwd);
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'one.txt'), 'one'); git('add', 'one.txt'); git('commit', '-m', 'one');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(join(artifacts, CODE_RECEIPT), JSON.stringify({ kind: 'CODE', branch: 'member/one', base, head, files: ['one.txt'],
    tests: { head, command: 'fixture check', exitCode: 0, receipt: 'checked one' } }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF',
  title: 'A child harness that gives up without a commit is asked once and then delivers',
  async run(ctx) {
    const prompts: string[] = [];
    const got = await runChild(join(ctx.universeRoot, 'gives-up'), (n, prompt, cwd, artifacts) => {
      prompts.push(prompt);
      if (n === 1) return 'I read some files.\nCHILD_HARNESS_END blocked the change is not written yet';
      deliver(cwd, artifacts);
      return 'CHILD_HARNESS_END done one file';
    });
    const asked = prompts[1]?.includes('Your last turn said blocked: the change is not written yet') === true;
    return got.ok && got.turns === 2 && got.resumed === 1 && asked ? { ok: true } : simWorldFailure('the body was not asked to go on', JSON.stringify({ ...got, asked }));
  },
}, {
  id: 'GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF-REAL-BLOCKER',
  title: 'A child harness ends blocked at once with evidence, and only after its asks are spent without any',
  async run(ctx) {
    const proven = await runChild(join(ctx.universeRoot, 'blocked'), (_n, _p, _cwd, artifacts) => {
      writeFileSync(join(artifacts, 'blocked.txt'), '$ ssh other-host cat table\nPermission denied (publickey).\n');
      return 'CHILD_HARNESS_END blocked access: the table on another machine';
    });
    // A refused deletion: the body is asked for the record only, and the deletion is tried once.
    let deletions = 0; const asked: string[] = [];
    const refused = await runChild(join(ctx.universeRoot, 'refused'), (n, prompt, _cwd, artifacts) => {
      asked.push(prompt);
      if (n === 1) { deletions++; return 'CHILD_HARNESS_END blocked access: the old store may not be deleted'; }
      if (!prompt.includes('do not run it again and do not reach the same thing in another way')) deletions++;
      writeFileSync(join(artifacts, 'blocked.txt'), '$ rm -rf store\nblocked by a guard: this deletion needs a person\n');
      return 'CHILD_HARNESS_END blocked access: the old store may not be deleted';
    });
    const bare = await runChild(join(ctx.universeRoot, 'bare'), () => 'CHILD_HARNESS_END blocked the table lives on another machine');
    const ok = !refused.ok && refused.turns === 2 && deletions === 1 && refused.summary.includes('needs a person') && !proven.ok && proven.turns === 1 && proven.summary.includes('blocked on access') && proven.summary.includes('Permission denied')
      && !bare.ok && bare.turns === 4 && bare.summary.includes('gave up with work left');
    return ok ? { ok: true } : simWorldFailure('a blocked end was not judged by its evidence', JSON.stringify({ proven, refused, deletions, bare }));
  },
}, {
  id: 'GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF-PUSH-DEPS',
  title: 'A push from a checkout without type packages installs them and passes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'deps');
    const { repo, git } = repoWithOrigin(root);
    mkdirSync(join(repo, 'types')); mkdirSync(join(repo, 'scripts'));
    writeFileSync(join(repo, 'types/package.json'), JSON.stringify({ name: 'bun-types', version: '1.0.0' }));
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: { 'bun-types': 'file:./types' } }));
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
    writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'), "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('node_modules/bun-types/package.json') ? 0 : 1);\n");
    execFileSync('bun', ['install'], { cwd: repo, stdio: 'ignore' });
    rmSync(join(repo, 'node_modules'), { recursive: true });
    git('add', '-A'); git('commit', '-m', 'setup'); git('push', 'origin', 'main'); git('checkout', '--detach');
    installCapsulePush(repo);
    writeFileSync(join(repo, 'change.ts'), 'export const x = 1;\n'); git('add', '-A'); git('commit', '-m', 'change');
    const push = () => spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/work'], { cwd: repo, encoding: 'utf8' });
    const first = push();
    const installed = existsSync(join(repo, 'node_modules/bun-types/package.json'));
    return first.status === 0 && installed ? { ok: true } : simWorldFailure('the push was refused', JSON.stringify({ status: first.status, installed, said: first.stderr.slice(0, 300) }));
  },
}];
