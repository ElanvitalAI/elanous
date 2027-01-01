// CAUSE-ELSEWHERE-DEF130BF42 — Generated affected-roots config is materialized in baseline worktree
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readMergeBaseDiagnostics, runGate, runTsc } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-DEF130BF42',
    title: 'Generated affected-roots config is materialized in baseline worktree',
    async run(ctx) {
      const priorSlotDir = process.env.ELANOUS_TSC_SLOT_DIR;
      process.env.ELANOUS_TSC_SLOT_DIR = join(ctx.universeRoot, 'tsc-slots');
      try {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const put = (path: string, value: string) => {
        const file = join(repo, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, value);
      };
      const git = (...args: string[]) => execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

      git('init', '-qb', 'main');
      git('config', 'user.name', 'SimKit');
      git('config', 'user.email', 'simkit@example.invalid');
      symlinkSync(resolve('node_modules'), join(repo, 'node_modules'));
      put('.gitignore', 'node_modules\n');
      put('apps/pwa/node_modules/next/package.json', '{"name":"next","types":"index.d.ts"}');
      put('apps/pwa/node_modules/next/index.d.ts', 'export type NextConfig = {};\n');
      const gateConfig = JSON.stringify({
        compilerOptions: {
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: ['node'],
          target: 'es2022',
          moduleResolution: 'node',
        },
        include: ['src/**/*.ts'],
      });
      put('tsconfig.gate.json', gateConfig);
      put('tsconfig.pwa-env.json', gateConfig);
      put('apps/pwa/tsconfig.json', JSON.stringify({ extends: '../../tsconfig.gate.json', include: ['pwa.ts'] }));
      put('apps/pwa/pwa.ts', 'export const pwa = 1;\n');
      put('src/model.ts', 'export type Model = string;\n');
      put('src/consumer.test.ts', "import type { Model } from './model';\nexport const broken: number = 'pre-existing';\nexport const ok: Model = 'a';\n");
      git('add', '-A');
      git('commit', '-qm', 'synthetic main');
      const base = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', base);

      const invokeGate = (modelSource: string, extraFiles: Record<string, string> = {}) => {
        git('reset', '--hard', '-q', base);
        git('clean', '-fdq');
        put('src/model.ts', modelSource);
        for (const [file, content] of Object.entries(extraFiles)) put(file, content);
        git('add', '-A');
        git('commit', '-qm', 'pr change');
        const lines: string[] = [];
        const exits: number[] = [];
        const headCommands: string[] = [];
        runGate({
          cwd: repo,
          baseRef: 'origin/main',
          env: { ...process.env, TSC_BASELINE_CACHE: '0', ELANOUS_TSC_CACHE_DIR: '' },
          runTscCmd: (command) => {
            headCommands.push(command);
            return runTsc(command, ((cmd, options) => execSync(cmd, { ...options, cwd: repo })) as typeof execSync);
          },
          log: (message) => lines.push(message),
          warn: (message) => lines.push(message),
          error: (message) => lines.push(message),
          exit: ((code: number) => {
            exits.push(code);
            return undefined as never;
          }) as never,
        });
        return { exits, lines: lines.join('\n'), headCommands };
      };

      // C1 + U1: Affected-roots run with a newly added file and an untouched importer-neighbor
      // with pre-existing error on main must measure baseline using materialized config and PASS.
      const cleanPr = invokeGate('export type Model = string | number;\n', {
        'src/added.ts': 'export const added = 1;\n',
      });
      if (cleanPr.exits.length !== 0 || !cleanPr.lines.includes('[tsc-gate] PASS')) {
        return simWorldFailure(cleanPr.lines, 'C1 failed: clean PR with affected-roots config should pass baseline subtraction');
      }
      if (!cleanPr.headCommands.some((cmd) => cmd.includes('tsconfig.gate-roots.'))) {
        return simWorldFailure(cleanPr.headCommands.join('\n'), 'U1 failed: expected affected-roots config command');
      }
      if (!cleanPr.lines.includes('손대지 않은 이웃의 기존 진단 1건')) {
        return simWorldFailure(cleanPr.lines, 'C1 failed: expected baseline subtraction of untouched importer diagnostic');
      }
      if (cleanPr.lines.includes('tsc-baseline-unmeasured') || cleanPr.lines.includes('TS5058') || cleanPr.lines.includes('TS6053')) {
        return simWorldFailure(cleanPr.lines, 'C1 failed: baseline measurement must not fail with missing config or missing PR file');
      }
      if (readdirSync(repo).some((name) => name.startsWith('tsconfig.gate-roots.'))) {
        return simWorldFailure('leftover tsconfig.gate-roots.* in repo', 'Temporary generated config was not cleaned up');
      }

      // E1: A new regression in a changed file still fails the gate.
      const regressionPr = invokeGate("export type Model = string | number;\nexport const model: number = 'broken';\n");
      if (JSON.stringify(regressionPr.exits) !== '[1]' || !regressionPr.lines.includes('src/model.ts(2,14): error TS2322')) {
        return simWorldFailure(regressionPr.lines, 'E1 failed: new regression in changed file must remain RED');
      }

      // Fail-closed check: a missing config that does not exist in cwd either remains unavailable.
      const missingConfig = readMergeBaseDiagnostics(
        base,
        `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve('node_modules/typescript/bin/tsc'))} --noEmit -p tsconfig.gate-roots.does-not-exist.json`,
        repo,
        runTsc,
        { env: { ...process.env, TSC_BASELINE_CACHE: '0' } },
      );
      if (!('unavailable' in missingConfig)) {
        return simWorldFailure(JSON.stringify(missingConfig), 'E1 failed: nonexistent config must remain unavailable');
      }

      // Unreadable or invalid generated config in cwd must fail closed as unavailable, never silently compile {}.
      const unreadableName = 'tsconfig.gate-roots.unreadable.json';
      mkdirSync(join(repo, unreadableName), { recursive: true });
      const unreadableConfig = readMergeBaseDiagnostics(
        base,
        `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve('node_modules/typescript/bin/tsc'))} --noEmit -p ${unreadableName}`,
        repo,
        runTsc,
        { env: { ...process.env, TSC_BASELINE_CACHE: '0' } },
      );
      if (!('unavailable' in unreadableConfig) || !unreadableConfig.unavailable.includes('Generated config could not be read')) {
        return simWorldFailure(JSON.stringify(unreadableConfig), 'E1 failed: unreadable generated config must fail closed as unavailable');
      }

      const invalidName = 'tsconfig.gate-roots.invalid.json';
      put(invalidName, '{bad-json');
      const invalidConfig = readMergeBaseDiagnostics(
        base,
        `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve('node_modules/typescript/bin/tsc'))} --noEmit -p ${invalidName}`,
        repo,
        runTsc,
        { env: { ...process.env, TSC_BASELINE_CACHE: '0' } },
      );
      if (!('unavailable' in invalidConfig) || !invalidConfig.unavailable.includes('Generated config is invalid JSON')) {
        return simWorldFailure(JSON.stringify(invalidConfig), 'E1 failed: invalid JSON generated config must fail closed as unavailable');
      }

      ctx.recorder.event('ci.typecheck.affected.baseline', {
        passed: cleanPr.exits.length === 0,
        regressionExits: regressionPr.exits,
      });
      return { ok: true };
      } finally {
        if (priorSlotDir === undefined) delete process.env.ELANOUS_TSC_SLOT_DIR;
        else process.env.ELANOUS_TSC_SLOT_DIR = priorSlotDir;
      }
    },
  },
];
