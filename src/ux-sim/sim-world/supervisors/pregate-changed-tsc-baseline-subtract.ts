import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readMergeBaseDiagnostics, runGate, runTsc } from '../../../../scripts/ci-typecheck-changed.js';
import type { SimWorldScenario } from '../types.js';

// A small real TypeScript program and a fake Next installation keep the scene cheap;
// only the external dependency is faked, not the compiler, git or the gate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-CHANGED-TSC-BASELINE-SUBTRACT',
  title: 'Changed typecheck subtracts matching baseline diagnostics',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const put = (path: string, value: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, value); };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    symlinkSync(resolve('node_modules'), join(repo, 'node_modules'));
    put('.gitignore', 'node_modules\n');
    put('apps/pwa/node_modules/next/package.json', '{"name":"next","types":"index.d.ts"}');
    put('apps/pwa/node_modules/next/index.d.ts', "declare global { namespace NodeJS { interface ProcessEnv { readonly NODE_ENV: 'development' | 'production' | 'test' } } }\nexport type NextConfig = {};\n");
    const config = JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, noEmit: true, types: ['node'], target: 'es2022', moduleResolution: 'node' }, include: ['src/**/*.ts'] });
    put('tsconfig.gate.json', config); put('tsconfig.pwa-env.json', config);
    put('apps/pwa/tsconfig.json', JSON.stringify({ extends: '../../tsconfig.gate.json', include: ['next.config.ts', 'pwa.ts'] }));
    put('apps/pwa/next.config.ts', "import type { NextConfig } from 'next';\nexport const config: NextConfig = {};\n");
    put('apps/pwa/pwa.ts', "const value: number = 'old PWA error';\n");
    put('src/legacy.ts', "import '../apps/pwa/next.config';\nexport const env: NodeJS.ProcessEnv = {};\n");
    put('src/required.ts', 'export interface Model { old: string }\n');
    put('src/removed.ts', 'export const removed = 1;\n');
    put('src/parameter.ts', 'export function f(a: string) { return a; }\n');
    put('src/widened.ts', 'export type Model = string;\n');
    put('src/pwaexport.ts', 'export type View = string;\nexport interface ViewModel { old: string }\n');
    put('src/control.ts', 'export const control = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'synthetic main');
    const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
    const run = (file: string, source: string, unavailable = false) => {
      git('reset', '--hard', '-q', base); put(file, source); git('add', '-A'); git('commit', '-qm', 'unrelated PR');
      const lines: string[] = []; const exits: number[] = []; const baselineCommands: string[] = []; const headCommands: string[] = []; const baselineDependencies: string[][] = [];
      const headDependencies = ['node_modules', 'apps/pwa/node_modules'].map((p) => realpathSync(join(repo, p)));
      const compile = (command: string) => { headCommands.push(command); return runTsc(command, ((cmd, options) => execSync(cmd, { ...options, cwd: repo })) as typeof execSync); };
      runGate({ cwd: repo, baseRef: base, env: { ...process.env, TSC_BASELINE_CACHE: '0', ...(file === 'src/widened.ts' ? { TSC_GATE_ROOTS: 'full' } : {}) },
        runTscCmd: compile,
        readBaselineDiagnostics: (ref, command) => { baselineCommands.push(command); return unavailable
          ? { unavailable: 'simulated baseline read failure' }
          : readMergeBaseDiagnostics(ref, command, repo, (cmd, exec = execSync) => {
            try {
              const paths = String(exec(`node -p 'JSON.stringify(["node_modules", "apps/pwa/node_modules"].map(p => { try { return require("fs").realpathSync(p) } catch { return null } }))'`, { encoding: 'utf8' })).trim();
              baselineDependencies.push(JSON.parse(paths));
            } catch { baselineDependencies.push([]); }
            return runTsc(cmd, exec);
          }, { env: { ...process.env, TSC_BASELINE_CACHE: '0', TMPDIR: ctx.universeRoot } }); },
        // Use the real compiler in the baseline, but bypass the host's full-repository
        // resource ledger: this fixture contains only a handful of files.
        log: (line) => lines.push(line), warn: (line) => lines.push(line), error: (line) => lines.push(line),
        exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
      });
      return { lines: lines.join('\n'), exits, baselineCommands, headCommands, headDependencies, baselineDependencies };
    };
    const cases = [
      ['src/required.ts', 'export interface Model { old: string; added: number }\n'],
      ['src/removed.ts', 'const removed = 1;\n'],
      ['src/parameter.ts', 'export function f(a: string, b: number) { return a + b; }\n'],
      ['src/widened.ts', 'export type Model = string | number;\n'],
      ['src/pwaexport.ts', 'export type View = string | boolean;\nexport interface ViewModel { old: string; added: number }\n'],
    ] as const;
    const results = cases.map(([file, source]) => run(file, source));
    const triggers = ['Model.added', '심볼 사라짐', '매개변수 증가', 'widened=unknown', 'Checking all PWA diagnostics'];
    const failures = results.flatMap((result, i) => result.exits.length || !result.lines.includes('[tsc-gate] PASS') || !result.lines.includes(triggers[i]!) || !result.baselineCommands.length ? [`promotion ${i}: ${result.lines}`] : []);
    if (!results.slice(0, 4).every((r) => r.baselineCommands.some((cmd) => cmd.includes('tsconfig.gate.json')) && r.baselineCommands.some((cmd) => cmd.includes('tsconfig.pwa-env.json')) && r.baselineCommands.some((cmd) => cmd.includes('apps/pwa/tsconfig.json')))) failures.push('full promotions did not measure all three programs');
    // A missing baseline must not excuse the inherited NODE_ENV diagnostic.
    const missing = run('src/required.ts', cases[0][1], true);
    if (JSON.stringify(missing.exits) !== '[1]' || !missing.lines.includes('Baseline measurement mismatch') || !missing.lines.includes('simulated baseline read failure') || !missing.lines.includes('NODE_ENV') || missing.lines.includes('[tsc-gate] PASS')) failures.push('unavailable baseline was not reported and enforced: ' + missing.lines);
    // A real new diagnostic in an unrelated consumer must remain RED.
    const regression = run('src/required.ts', cases[0][1] + "const broken: number = 'new';\n");
    if (JSON.stringify(regression.exits) !== '[1]' || !regression.lines.includes('src/required.ts(2,7): error TS2322')) failures.push('new regression was not RED: ' + regression.lines);
    const programs = ['tsconfig.gate.json', 'tsconfig.pwa-env.json', 'apps/pwa/tsconfig.json'];
    const outcomes = results.map((r) => r.exits.length ? 'RED' : r.lines.includes('[tsc-gate] PASS') ? 'PASS' : 'unknown');
    const sameMeasurement = (r: typeof results[number]) => r.baselineCommands.length > 0 && r.baselineCommands.every((c) => r.headCommands.includes(c)) && programs.every((p) => r.baselineCommands.some((c) => c.includes(p))) && r.baselineDependencies.length === r.baselineCommands.length && r.baselineDependencies.every((d) => JSON.stringify(d) === JSON.stringify(r.headDependencies));
    const dependencyNames = ['node_modules', 'apps/pwa/node_modules'];
    const measuredPrograms = (commands: string[]) => programs.filter((program) => commands.some((command) => command.includes(program)));
    const measurement = results[0]!;
    const headMeasurement = [...programs, ...dependencyNames].join(', ');
    const baseMeasurement = [
      ...programs.map((program) => !measuredPrograms(measurement.headCommands).includes(program) ? `missing head ${program}` : measuredPrograms(measurement.baselineCommands).includes(program) ? program : `missing ${program}`),
      ...dependencyNames.map((name, i) => measurement.baselineDependencies.length === 0 || measurement.baselineDependencies.some((paths) => !paths[i])
        ? `missing ${name}`
        : measurement.baselineDependencies.every((paths) => paths[i] === measurement.headDependencies[i]) ? name : `different ${name}`),
    ].join(', ');
    const promotionDetails = results.map((result, i) => {
      const whole = result.lines.includes('\"mode\":\"full\"') ? 'whole repository' : 'partial check';
      return `${cases[i]![0]}: ${whole}, ${outcomes[i]}`;
    });
    const expectedPromotions = cases.map(([file]) => `${file}: whole repository, PASS`).join('; ');
    const rows = [
      { part: 'C1.3', event: results[0]!, expect: headMeasurement, observed: baseMeasurement },
      { part: 'U1.1', event: results, expect: 'all five whole repository, PASS', observed: promotionDetails.join('; '), matches: promotionDetails.join('; ') === expectedPromotions },
      { part: 'C1.1', event: results[0]!, expect: 'PASS', observed: outcomes[0]! },
      { part: 'C1.2', event: regression, expect: 'RED TS2322', observed: JSON.stringify(regression.exits) === '[1]' && regression.lines.includes('src/required.ts(2,7): error TS2322') ? 'RED TS2322' : `${JSON.stringify(regression.exits)} ${regression.lines.replaceAll('\n', ' / ')}` },
      { part: 'E1.1', event: results[0]!, expect: 'PASS with Next ProcessEnv on both trees', observed: outcomes[0] === 'PASS' && sameMeasurement(results[0]!) ? 'PASS with Next ProcessEnv on both trees' : `${outcomes[0]}; ${results[0]!.lines.replaceAll('\n', ' / ')}` },
      { part: 'E2.1', event: missing, expect: 'RED NODE_ENV and baseline unavailable reported', observed: JSON.stringify(missing.exits) === '[1]' && missing.lines.includes('NODE_ENV') && missing.lines.includes('simulated baseline read failure') && !missing.lines.includes('[tsc-gate] PASS') ? 'RED NODE_ENV and baseline unavailable reported' : `${JSON.stringify(missing.exits)} ${missing.lines.replaceAll('\n', ' / ')}` },
    ];
    const partFailures = rows.flatMap(({ part, expect, observed, matches }) => (matches ?? expect === observed) ? [] : [`${part} changed-tsc outcome: expected ${expect}, observed ${observed}`.slice(0, 299)]);
    ctx.recorder.event('baseline.promotions', { red: results.filter((r) => r.exits.length > 0).length, measured: results.length, unavailable: missing.exits, regression: regression.exits });
    rmSync(join(repo, 'node_modules'), { force: true });
    const report = [...partFailures, ...failures].join('\u2028').replaceAll('\n', ' / ');
    return partFailures.length || failures.length ? { ok: false, reason: report, diff: report } : { ok: true };
  },
}];
