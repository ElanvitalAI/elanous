import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readMergeBaseDiagnostics } from '../../../../scripts/ci-typecheck-changed.js';
import { measureAffectedRoots, type Runner } from '../../../../scripts/measure-tsc-affected-roots.js';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-DEF130BF42-REST-OPEN',
  title: 'Affected baseline without a generated config',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'affected-baseline-'));
      const unread = readMergeBaseDiagnostics('missing', 'tsc --noEmit -p tsconfig.gate-roots.missing.json', root);
      assert.ok('unavailable' in unread && unread.unavailable.includes('Affected config unavailable:'));
      mkdirSync(join(root, 'src'), { recursive: true });
      mkdirSync(join(root, 'apps/pwa'), { recursive: true });
      writeFileSync(join(root, 'apps/pwa/tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, types: [], skipLibCheck: true }, files: ['next-env.d.ts'] }));
      writeFileSync(join(root, 'apps/pwa/next-env.d.ts'), 'export {};\n');
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).toString().trim();
      git('init');
      writeFileSync(join(root, '.gitignore'), 'node_modules/\n.cache/\n');
      git('config', 'user.email', 'sim@example.invalid');
      git('config', 'user.name', 'Sim');
      writeFileSync(join(root, 'tsconfig.gate.json'), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
      writeFileSync(join(root, 'tsconfig.pwa-env.json'), JSON.stringify({ extends: './tsconfig.gate.json', exclude: ['**/*.test.ts'] }));
      writeFileSync(join(root, 'src/a.ts'), 'export type Value = number;\n');
      writeFileSync(join(root, 'src/neighbor.test.ts'), "import type { Value } from './a';\nconst broken: Value = 'wrong';\n");
      git('add', '.'); git('commit', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      assert.equal(git('ls-tree', '--name-only', base).includes('tsconfig.gate-roots.'), false);
      writeFileSync(join(root, 'tsconfig.gate-roots.invalid.json'), '{bad-json');
      const invalid = readMergeBaseDiagnostics(base, 'tsc --noEmit -p tsconfig.gate-roots.invalid.json', root, undefined, { env: { ...process.env, TSC_BASELINE_CACHE: '0', TMPDIR: root } });
      assert.ok('unavailable' in invalid, JSON.stringify(invalid));
      rmSync(join(root, 'tsconfig.gate-roots.invalid.json'));
      writeFileSync(join(root, 'src/a.ts'), 'export type Value = number | boolean;\n');
      writeFileSync(join(root, 'src/new.ts'), 'export const newFile = true;\n');
      git('add', '.'); git('commit', '-m', 'head');
      symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
      symlinkSync(join(repo, 'node_modules'), join(root, 'apps/pwa/node_modules'), 'dir');
      let ordinaryCommand = '';
      const ordinary = readMergeBaseDiagnostics(base, 'tsc --noEmit -p tsconfig.gate.json', root, (command) => {
        ordinaryCommand = command;
        return { ran: true, out: 'src/neighbor.test.ts(2,7): error TS2322: existing\n' };
      }, { env: { ...process.env, TSC_BASELINE_CACHE: '0', TMPDIR: root } });
      assert.equal(ordinaryCommand, 'tsc --noEmit -p tsconfig.gate.json');
      assert.deepEqual(ordinary, { diagnostics: [{ file: 'src/neighbor.test.ts', code: 'TS2322', line: 'src/neighbor.test.ts(2,7): error TS2322: existing' }] });
      const run = (extra: Partial<NodeJS.ProcessEnv> = {}) => spawnSync(process.execPath, [join(repo, 'scripts/ci-typecheck-changed.ts'), '--local'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, '.cache'), ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_SLOT_DIR: join(root, '.cache/slots'), ELANOUS_TSC_BASE_CACHE_DIR: join(root, '.cache/base'), TSC_BASE_REF: base, ELANOUS_TSC_AFFECTED_ROOTS: '1', TSC_GATE_ROOTS: 'affected', ELANOUS_TSC_CACHE_DIR: '', ELANOUS_TSC_BASELINE_CACHE: '0', ...extra },
      });
      const affected = run();
      assert.equal(affected.status, 0, `${affected.stdout}\n${affected.stderr}`);
      assert.ok(affected.stdout.includes('[tsc-gate] root-plan {"mode":"affected","roots":3,"promoted":false,"reason":null}'), affected.stdout);
      assert.match(affected.stderr, /손대지 않은 이웃의 기존 진단 1건/);
      assert.doesNotMatch(`${affected.stdout}\n${affected.stderr}`, /tsc-baseline-unmeasured|TS5058|TS6053/);
      assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('tsconfig.gate-roots.')), []);
      const full = run({ ELANOUS_TSC_AFFECTED_ROOTS: '0' });
      assert.equal(full.status, 1, `${full.stdout}\n${full.stderr}`);
      assert.match(full.stderr, /TS2322/);
      assert.match(full.stdout, /root-plan.*"mode":"full"/);

      // The measurement caller uses real git, tsc and the shipped gate; only GitHub and installation are external fakes.
      const head = git('rev-parse', 'HEAD');
      let measuredGate = false;
      const runner: Runner = async (command, args, cwd, env) => {
        if (command === 'gh') return { status: 0, stdout: args[0] === 'api' ? '1\n' : JSON.stringify({ number: 1, mergeCommit: { oid: head }, files: [{ path: 'src/a.ts' }] }), stderr: '', durationMs: 0 };
        if (command === 'bun' && args[0] === 'install') {
          if (!existsSync(join(cwd, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'), 'dir');
          if (!existsSync(join(cwd, 'apps/pwa/node_modules'))) symlinkSync(join(repo, 'node_modules'), join(cwd, 'apps/pwa/node_modules'), 'dir');
          return { status: 0, stdout: '', stderr: '', durationMs: 0 };
        }
        const isGate = command === 'bun' && args[0] === 'scripts/ci-typecheck-changed.ts';
        if (isGate) {
          measuredGate = true;
          assert.deepEqual(args, ['scripts/ci-typecheck-changed.ts', '--local']);
          assert.equal(env?.TSC_BASE_REF, base);
          assert.equal(env?.TSC_GATE_ROOTS, 'affected');
        }
        const result = spawnSync(isGate ? process.execPath : command, isGate ? [join(repo, args[0]!), ...args.slice(1)] : args, {
          cwd, encoding: 'utf8', env: { ...process.env, ...env, HOME: root, TMPDIR: root, XDG_CACHE_HOME: join(root, '.cache'), ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_SLOT_DIR: join(root, '.cache/slots'), ELANOUS_TSC_BASELINE_CACHE: '0' },
        });
        return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error, durationMs: 0 };
      };
      const report = await measureAffectedRoots(root, ['--prs', '1'], { run: runner, platform: 'freebsd', makeTemp: () => mkdtempSync(join(root, 'measure-')), removeTemp: (path) => rmSync(path, { recursive: true, force: true }) });
      assert.equal(measuredGate, true);
      assert.equal(report.prs[0]?.gateExitCode, 0, report.prs[0]?.reason);
      assert.deepEqual(report.summary, { missed: 1, same: 0, stricter: 0, unmeasured: 0, of: 1 });
      assert.equal(report.exitCode, 1);
      assert.equal(report.prs[0]?.missedDiagnostics[0]?.file, 'src/neighbor.test.ts');
      assert.equal(report.prs[0]?.missedDiagnostics[0]?.code, 'TS2322');

      writeFileSync(join(root, 'src/a.ts'), "export type Value = number | boolean;\nexport const broken: number = 'new';\n");
      git('add', 'src/a.ts'); git('commit', '-m', 'new regression');
      const regression = run();
      assert.equal(regression.status, 1, `${regression.stdout}\n${regression.stderr}`);
      assert.match(regression.stderr, /src\/a\.ts\(2,14\): error TS2322/);
      assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('tsconfig.gate-roots.')), []);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}, {
  id: 'GOAL-LAND-REPAIR-65407-PROOF',
  title: 'Affected baseline repair preserves both gate modes',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
