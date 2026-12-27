import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createDeveloperRepoRecipeRegistry } from '../../../graph-runner/capability-providers/developer-repo-recipe.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

function createGitRepo(dir: string, testBody: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'sample-repo',
    version: '1.0.0',
    scripts: { test: 'bun test' },
  }, null, 2));
  writeFileSync(join(dir, 'sample.test.ts'), testBody);
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'sim@elanous.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'SimKit'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DEVELOPER-REPO-RECIPE',
    title: 'For a newly connected repository the first job writes how to install and check it, and a person approves that file',
    async run(ctx) {
      const plugin = await installPlugin(resolve(import.meta.dir, '../../../../plugins/developer'), {
        root: ctx.universeRoot,
        yes: true,
      });
      const graph = join(plugin.path, 'graph/repo-recipe.yaml');
      const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;

      const repoOkDir = join(ctx.universeRoot, `repo-ok-${ctx.seed}`);
      createGitRepo(repoOkDir, "import { expect, test } from 'bun:test'; test('ok', () => expect(1 + 1).toBe(2));\n");

      const runCli = async (input: Record<string, unknown>) => {
        const cli = await simCli(['graph', 'run', graph, '--json', '--input', JSON.stringify(input)], {
          allowPaths: [['graph', 'run']],
          stateRoot: ctx.universeRoot,
          configRoot: ctx.universeRoot,
          env: { HOME: ctx.universeRoot },
        });
        assert.equal(cli.exitCode, 0, cli.stderr);
        const state = JSON.parse(cli.stdout) as { status: string; nodes: Array<{ nodeId: string; output: string }> };
        assert.equal(state.status, 'done');
        const rawOut = state.nodes.find(n => n.nodeId === entry)?.output;
        assert.ok(rawOut, 'entry node output missing');
        return JSON.parse(rawOut) as { result: Record<string, unknown> };
      };

      // C1 + C2: First job on newly connected repo runs in a clean folder and offers recipe for human approval.
      const connectOut = (await runCli({ action: 'connect', repoId: `repo-ok-${ctx.seed}`, repoPath: repoOkDir })).result;
      assert.equal(connectOut.status, 'pending-approval');
      assert.equal(connectOut.offeredForApproval, true);
      assert.equal(connectOut.approved, false);
      assert.equal(connectOut.recipePath, '.elanous/repo-recipe.yaml');
      const cleanRun = connectOut.cleanRun as { ok: boolean; steps: Array<{ phase: string; command: string; exitCode: number; ok: boolean }> };
      assert.equal(cleanRun.ok, true);
      assert.deepEqual(cleanRun.steps, [{ phase: 'check', command: 'bun test', exitCode: 0, ok: true }]);

      const recipeDiskPath = join(repoOkDir, '.elanous/repo-recipe.yaml');
      assert.equal(existsSync(recipeDiskPath), true, 'recipe file written to repo');
      const recipeText = readFileSync(recipeDiskPath, 'utf8');
      assert.match(recipeText, /bun test/);

      // C2 negative: A repo whose checks fail in a clean folder must NOT be offered or approved.
      const repoBadDir = join(ctx.universeRoot, `repo-bad-${ctx.seed}`);
      createGitRepo(repoBadDir, "import { expect, test } from 'bun:test'; test('fail', () => expect(1).toBe(2));\n");
      const badRun = await runGraph(graph, {
        runId: `bad-${ctx.seed}`,
        quiet: true,
        input: { action: 'connect', repoId: `repo-bad-${ctx.seed}`, repoPath: repoBadDir },
        deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createDeveloperRepoRecipeRegistry(ctx.universeRoot) },
      });
      assert.equal(badRun.status, 'failed');
      assert.equal(existsSync(join(repoBadDir, '.elanous/repo-recipe.yaml')), false, 'failing recipe must not be offered');

      // C1: Person approves the generated recipe file.
      const approveOut = (await runCli({
        action: 'approve',
        repoId: `repo-ok-${ctx.seed}`,
        approver: 'alice@example.com',
        recipeSha256: connectOut.recipeSha256,
      })).result;
      assert.equal(approveOut.status, 'approved');
      assert.equal(approveOut.approved, true);
      assert.equal(approveOut.approver, 'alice@example.com');

      // E1: Later PR without recipe change is allowed; later PR changing recipe waits for a person.
      const prUnchanged = (await runCli({
        action: 'check-pr',
        repoId: `repo-ok-${ctx.seed}`,
        prNumber: 10,
        changedFiles: ['src/app.ts'],
      })).result;
      assert.equal(prUnchanged.allowed, true);
      assert.equal(prUnchanged.status, 'unchanged');

      const updatedRecipe = `${recipeText}# updated check\n`;
      const prChanged = (await runCli({
        action: 'check-pr',
        repoId: `repo-ok-${ctx.seed}`,
        prNumber: 11,
        changedFiles: ['./.elanous/repo-recipe.yaml'],
        recipeContent: updatedRecipe,
      })).result;
      assert.equal(prChanged.allowed, false);
      assert.equal(prChanged.status, 'blocked');
      assert.equal(prChanged.waitingForHuman, true);
      assert.equal(prChanged.recipeChanged, true);
      assert.equal(prChanged.reason, 'recipe-change-requires-human-approval');

      // After a person approves the PR's recipe change, the PR is unblocked.
      const prApprove = (await runCli({
        action: 'approve',
        repoId: `repo-ok-${ctx.seed}`,
        prNumber: 11,
        approver: 'bob@example.com',
        recipeContent: updatedRecipe,
      })).result;
      assert.equal(prApprove.status, 'approved');

      const prAfterApprove = (await runCli({
        action: 'check-pr',
        repoId: `repo-ok-${ctx.seed}`,
        prNumber: 11,
        changedFiles: ['.elanous/repo-recipe.yaml'],
        recipeContent: updatedRecipe,
      })).result;
      assert.equal(prAfterApprove.allowed, true);
      assert.equal(prAfterApprove.status, 'approved');
      assert.equal(prAfterApprove.waitingForHuman, false);

      ctx.recorder.event('developer.repo-recipe', {
        repoId: `repo-ok-${ctx.seed}`,
        approved: true,
        prBlockedUntilHuman: true,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 6 });
      return { ok: true };
    },
  },
];
