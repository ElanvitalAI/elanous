// LAND-RUNNER-OWN-TREE-1 — Baseline exposes checkout dependence and preserves unrelated-input results
import { deepStrictEqual, strictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runDocsLand } from '../../../../scripts/release-loop/docs-land-node.js';
import type { CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-RUNNER-OWN-TREE-RED',
    title: 'Baseline exposes checkout dependence and preserves unrelated-input results',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const version = `9.9.${seed}`;
      const prevVersion = `9.9.${seed - 1}`;
      const root = mkdtempSync(join(ctx.universeRoot, `land-sim-s${seed}-`));
      const docs = mkdtempSync(join(tmpdir(), `release-docs-s${seed}`));
      const originalCwd = process.cwd();
      const prevContext = process.env.ELANOUS_GRAPH_CONTEXT;
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      try {
        const stateRoot = join(root, 'state');
        const caller = join(root, 'caller');
        const origin = join(root, 'origin.git');
        const tree = join(docs, 'tree');
        mkdirSync(stateRoot, { recursive: true });
        setElanousConfigDir(stateRoot);
        process.env.ELANOUS_STATE_DIR = stateRoot;

        const git = (cwd: string, ...args: string[]) => {
          const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
          if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
          return result.stdout;
        };
        git(root, 'init', '--bare', '--initial-branch=main', origin);
        git(root, 'clone', origin, caller);
        git(caller, 'config', 'user.email', 'test@example.invalid');
        git(caller, 'config', 'user.name', 'Test');
        writeFileSync(join(caller, 'README'), 'caller\n');
        git(caller, 'add', 'README');
        git(caller, 'commit', '-m', 'initial');
        git(caller, 'push', 'origin', 'main');
        git(root, 'clone', origin, tree);
        mkdirSync(join(tree, 'bin'), { recursive: true });
        writeFileSync(join(tree, 'bin/elanous.mjs'), '// external landing boundary fixture\n');

        process.chdir(caller);
        const calls: string[] = [];
        const run: CommandRunner = (command, args, cwd) => {
          if (command === 'bun' && args[1] === 'pr') {
            deepStrictEqual(args, ['bin/elanous.mjs', 'pr', 'land', '--cwd', tree]);
            calls.push(cwd ? 'explicit-cwd' : 'caller-cwd');
            return existsSync(join(cwd ?? process.cwd(), args[0]!))
              ? { status: 0, stdout: '✓ merge:', stderr: '' }
              : { status: 1, stdout: '', stderr: 'landing CLI unavailable in caller checkout' };
          }
          const result = spawnSync(command, args, { cwd: cwd ?? process.cwd(), encoding: 'utf8' });
          return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
        };

        // 1. RED own-tree baseline: caller checkout lacks bin/elanous.mjs while target tree has it
        const validOutputs = { publish: { outcome: 'ok', tag: `v${version}` }, docs: { branch: `release-docs/${version}`, worktree: tree } };
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version, previousVersion: prevVersion }, outputs: validOutputs });
        const redResult = runDocsLand(run, stateRoot, stateRoot);
        deepStrictEqual(redResult, {
          outcome: 'fail',
          verdict: 'fail',
          summary: 'docs land failed: landing CLI unavailable in caller checkout',
          docsFollow: undefined,
        });
        deepStrictEqual(calls, ['caller-cwd']);
        strictEqual(git(origin, 'rev-list', '--count', 'main').trim(), '1');

        // 2. E1 unrelated-input edges: mismatched docs branch and published tag reject before any external call
        const emptyRoot = mkdtempSync(join(root, 'empty-state-'));
        const noCalls: string[] = [];
        const probe: CommandRunner = (cmd) => { noCalls.push(cmd); return { status: 0, stdout: '', stderr: '' }; };
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({
          input: { version, previousVersion: prevVersion },
          outputs: { publish: { outcome: 'ok', tag: `v${version}` }, docs: { branch: `release-docs/${prevVersion}`, worktree: '/unused' } },
        });
        let branchMsg = '';
        try { runDocsLand(probe, emptyRoot, emptyRoot); } catch (e) { branchMsg = (e as Error).message; }
        strictEqual(branchMsg, 'docs branch/version mismatch');

        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({
          input: { version, previousVersion: prevVersion },
          outputs: { publish: { outcome: 'ok', tag: `v${prevVersion}` }, docs: { branch: `release-docs/${version}`, worktree: '/unused' } },
        });
        let tagMsg = '';
        try { runDocsLand(probe, emptyRoot, emptyRoot); } catch (e) { tagMsg = (e as Error).message; }
        strictEqual(tagMsg, 'published tag/version mismatch');
        deepStrictEqual(noCalls, []);
        deepStrictEqual(readdirSync(emptyRoot), []);

        ctx.recorder.event('landing-baseline', { landing: 'caller-cwd', branchMismatch: branchMsg, tagMismatch: tagMsg });
        return { ok: true };
      } finally {
        process.chdir(originalCwd);
        resetElanousConfigDir();
        if (prevContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
        else process.env.ELANOUS_GRAPH_CONTEXT = prevContext;
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        rmSync(docs, { recursive: true, force: true });
      }
    },
  },
];
