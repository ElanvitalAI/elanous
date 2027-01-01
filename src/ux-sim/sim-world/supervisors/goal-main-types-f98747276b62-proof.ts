import { resolve, join } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as patrolScenes } from './corefix-52038.js';
import { simWorldScenarios as recoveryScenes } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';

function recoveryStatusDiagnostics(): readonly ts.Diagnostic[] {
  const file = resolve(import.meta.dir, '../land/GOAL-POST-LAND-CORE-49884-PROOF.ts');
  const inbox = resolve(import.meta.dir, '../../../kit/failure-inbox/index.ts');
  const options: ts.CompilerOptions = { types: [], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = names => names.map(name => name.endsWith('failure-inbox/index.js') ? { resolvedFileName: inbox, extension: ts.Extension.Ts } : undefined);
  const program = ts.createProgram([file], options, host);
  const source = program.getSourceFile(file);
  if (!source || !program.getSourceFile(inbox)) throw new Error('recovery scene or failure inbox could not be read');
  return program.getSemanticDiagnostics(source).filter(diagnostic => diagnostic.code === 2367);
}
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Check only the reported files and their named type dependencies, not the whole checkout. */
export function reportedTypeDiagnostics(): string[] {
  const root = resolve(import.meta.dir, '../../../..');
  const checks = [
    ['src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-50650-PROOF.ts', [5097], 'src/ux-sim/sim-world/ops/gcp-project-baseline.ts'],
    ['src/ux-sim/sim-world/land/tests-beside-end-in-time.ts', [2459], 'src/cli/receipt-delta.ts'],
    ['src/ux-sim/sim-world/op/land-tick-budget.ts', [4058], 'src/kit/smart-merge/repair-lane.ts'],
    ['src/ux-sim/sim-world/smart-merge/pr-guard-scenes.test.ts', [2352, 2322, 2741], 'src/ux-sim/sim-world/types.ts'],
    ['src/ux-sim/sim-world/supervisors/COREFIX-48506.ts', [18047, 2322, 2741], 'src/instance/spawn-elanous.ts'],
    ['src/ux-sim/sim-world/supervisors/corefix-52038.ts', [2322], 'src/ux-sim/sim-world/types.ts'],
  ] as const;
  const dependencies = new Set([
    'src/cli/receipt-delta.ts', 'src/kit/gate-desk/live.ts', 'src/kit/smart-merge/repair-lane.ts',
    'src/instance/spawn-elanous.ts', 'src/ux-sim/sim-world/types.ts',
    'src/ux-sim/sim-world/ops/gcp-project-baseline.ts',
    'src/ux-sim/sim-world/smart-merge/gh-governor-scenes.ts',
    'src/ux-sim/sim-world/smart-merge/pr-guard-scenes.ts',
  ].map(path => resolve(root, path)));
  const errors: string[] = [];
  for (const [path, codes, required] of checks) {
    const file = resolve(root, path);
    const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, declaration: true, emitDeclarationOnly: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
    const host = ts.createCompilerHost(options);
    host.resolveModuleNames = (names, containing) => names.map(name => {
      const resolved = ts.resolveModuleName(name, containing, options, host).resolvedModule;
      if (containing.includes('/node_modules/') || (resolved && dependencies.has(resolve(resolved.resolvedFileName)))) return resolved;
      return undefined;
    });
    host.writeFile = () => {};
    // Next's ambient ProcessEnv narrows NODE_ENV even when this focused check does not load the PWA.
    const nextEnv = resolve(root, '__next_process_env__.d.ts');
    const readSource = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...args) => name === nextEnv
      ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
      : readSource(name, ...args);
    const program = ts.createProgram([file, nextEnv], options, host);
    const source = program.getSourceFile(file);
    if (!source || !program.getSourceFile(resolve(root, required))) throw new Error(`Cannot read reported file ${path} or its required type dependency ${required}`);
    const diagnostics = [...program.getSemanticDiagnostics(source), ...program.getDeclarationDiagnostics(source)];
    for (const diagnostic of diagnostics) {
      if ((codes as readonly number[]).includes(diagnostic.code)) errors.push(`${path}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F98747276B62-PROOF',
  title: 'Recovery status comparisons type-check and the patrol scene returns a Promise',
  async run(ctx) {
    const reported = reportedTypeDiagnostics();
    const wakeError = reported.find(error => error.includes('land-tick-budget.ts: TS4058'));
    if (wakeError) return simWorldFailure(`repair wake type is not nameable: ${wakeError}`);
    if (reported.length !== 0) return simWorldFailure(`reported type errors: ${reported.join('; ')}`);
    const diagnostics = recoveryStatusDiagnostics();
    if (diagnostics.length !== 0) return simWorldFailure(`recovery status comparisons have ${diagnostics.length} TS2367 diagnostics`);
    const recovery = await recoveryScenes[0]!.run(ctx);
    if (!recovery.ok) return simWorldFailure(`recovery scene failed: ${recovery.diff}`);
    // This scene is also invoked by the delivered proof after COREFIX-52038 has run once.
    // Keep its own patrol assertion isolated so repeated proof composition does not reuse incidents.
    const result = patrolScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'f987-patrol') });
    if (!(result instanceof Promise)) return simWorldFailure('COREFIX-52038 run must return a Promise');
    const outcome = await result;
    if (!outcome.ok) return simWorldFailure(`COREFIX-52038 patrol failed: ${outcome.diff}`);
    // Main's proof also checks both land scenarios with the repository configuration.
    const repo = resolve(import.meta.dir, '../../../..');
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('cannot read TypeScript configuration', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    if (parsed.errors.length) return simWorldFailure('invalid TypeScript configuration', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    const files = ['GOAL-POST-LAND-CORE-50650-PROOF.ts', 'GOAL-POST-LAND-CORE-49884-PROOF.ts']
      .map(name => join(repo, 'src/ux-sim/sim-world/land', name));
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    const errors: string[] = [];
    for (const file of files) {
      const source = program.getSourceFile(file);
      if (!source) return simWorldFailure('source file missing', file);
      errors.push(...[...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
        .map(d => `${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`));
    }
    ctx.recorder.event('main-types.land-proofs', { errors });
    return errors.length === 0 ? { ok: true } : simWorldFailure('land proofs must typecheck', errors.join('; '));
  },
}];
