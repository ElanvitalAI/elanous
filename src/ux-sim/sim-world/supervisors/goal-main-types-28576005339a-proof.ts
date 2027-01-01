// The compiler checks the actual scene source, with the real prompt return annotation.
// Unrelated imports are unresolved to keep this a focused check, not a repository typecheck.
import ts from 'typescript';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { simWorldScenarios as chatScenes } from '../pwa/chat-picks-a-bot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-28576005339A-PROOF',
  title: 'Bot prompt type errors do not return',
  async run(ctx) {
    {
      const root = resolve(import.meta.dir, '../../../..');
      const target = join(root, 'src/ux-sim/sim-world/pwa/chat-picks-a-bot.ts');
      const daemon = join(root, 'src/boot/daemon-runtime.ts');
      const options: ts.CompilerOptions = {
        strict: true, noEmit: true, skipLibCheck: true, types: [],
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      };
      const host = ts.createCompilerHost(options);
      host.resolveModuleNames = (names, containing) => names.map(name => {
        const found = ts.resolveModuleName(name, containing, options, host).resolvedModule;
        return found && resolve(found.resolvedFileName) === daemon ? found : undefined;
      });
      const program = ts.createProgram([target], options, host);
      const file = program.getSourceFile(target);
      if (!file) return simWorldFailure('chat scene source missing');
      const errors = program.getSemanticDiagnostics(file).filter(d => d.code === 18048 && /prompt(Guide|Memoryless|Secretary)/.test(ts.flattenDiagnosticMessageText(d.messageText, ' ')));
      if (errors.length !== 0) return simWorldFailure(errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join(' | '));
      ctx.recorder.event('chat-prompt-typecheck', { ts18048: errors.length });
    }
    const sourcePath = resolve(import.meta.dir, '../pwa/chat-picks-a-bot.ts');
    const runtimePath = resolve(import.meta.dir, '../../../boot/daemon-runtime.ts');
    const source = readFileSync(sourcePath, 'utf8');
    const runtime = ctx.readProduct('src/boot/daemon-runtime.ts');
    const runtimeAst = ts.createSourceFile(runtimePath, runtime, ts.ScriptTarget.Latest, true);
    const declaration = runtimeAst.statements.find((node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === 'personaPromptForChat');
    if (!declaration?.type) return simWorldFailure('personaPromptForChat return annotation missing');
    const returnType = declaration.type.getText(runtimeAst);
    if (returnType !== 'Promise<string | undefined>') return simWorldFailure(`unexpected prompt return type: ${returnType}`);

    const virtualPath = resolve(ctx.universeRoot, 'daemon-prompt.d.ts');
    const virtual = `export declare function personaPromptForChat(...args: unknown[]): ${returnType};`;
    const options: ts.CompilerOptions = { strictNullChecks: true, noEmit: true, skipLibCheck: true, types: [] };
    const host = ts.createCompilerHost(options);
    const baseGet = host.getSourceFile.bind(host);
    host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
      if (file === sourcePath) return ts.createSourceFile(file, source, languageVersion, true);
      if (file === virtualPath) return ts.createSourceFile(file, virtual, languageVersion, true);
      return baseGet(file, languageVersion, onError, shouldCreateNewSourceFile);
    };
    host.resolveModuleNames = (modules) => modules.map((name) => name === '../../../boot/daemon-runtime.js'
      ? { resolvedFileName: virtualPath, extension: ts.Extension.Dts }
      : undefined);
    const program = ts.createProgram([sourcePath], options, host);
    const target = program.getSourceFile(sourcePath);
    if (!target) return simWorldFailure('prompt scene source could not be loaded by TypeScript');
    const diagnostics = program.getSemanticDiagnostics(target)
      .filter((diagnostic) => diagnostic.code === 18048)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    ctx.recorder.event('prompt-type-diagnostics', { diagnostics });
    if (diagnostics.length !== 0) return simWorldFailure(`TS18048: ${diagnostics.join('; ')}`);

    const scene = chatScenes.find((row) => row.id === 'CHAT-PICKS-A-BOT');
    if (!scene) return simWorldFailure('PWA bot scene missing');
    const outcome = await scene.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('pwa-chat-scene', { result: 'pass' });
    return { ok: true };
  },
}];
