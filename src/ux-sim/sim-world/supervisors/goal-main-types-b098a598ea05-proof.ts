// Focused compiler proof for the five desktop scenario context fixtures (MAIN-TYPES-B098A598EA05).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldDeviceDef, type SimWorldScenario } from '../types.js';

const DEVICE = 'MAIN-TYPES-B098A598EA05-FAKE-CHECKOUT';
export const simWorldDevices: readonly SimWorldDeviceDef<{ root: string }>[] = [{
  id: DEVICE,
  title: 'Isolated checkout for the real product reader and negative TS2741 control',
  create(ctx) {
    const root = join(ctx.universeRoot, 'fake-checkout');
    mkdirSync(join(root, 'src', 'fixture'), { recursive: true });
    writeFileSync(join(root, 'src', 'fixture', 'example.ts'), 'export const answer = 42;\n');
    return { root };
  },
}];

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/desktop-win-signin-copy-browser.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-win-signin-dead-end.sim.test.ts',
  'src/ux-sim/sim-world/desktop/DOCTOR-REMEDY-CATALOG.sim.test.ts',
  'src/ux-sim/sim-world/desktop/feed-path-canonical-pointer.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-DESKTOP-UPDATE-PUSH-HINT-A2-PROOF.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B098A598EA05-PROOF',
  title: 'Desktop scene contexts type-check with a real product reader',
  devices: [DEVICE],
  async run(ctx) {
    const fake = ctx.device<{ root: string }>(DEVICE);
    const seen = new Set<string>();
    const readProduct = productReader(fake.root, ctx.recorder, seen);
    const fakeContent = readProduct('src/fixture/example.ts');
    if (fakeContent !== 'export const answer = 42;\n' || seen.size !== 1 || !seen.has('src/fixture/example.ts')) {
      return simWorldFailure('Product reader failed on isolated fake checkout', JSON.stringify({ fakeContent, seen: [...seen] }));
    }
    let missing = '';
    try { readProduct('src/fixture/missing.ts'); }
    catch (error) { missing = error instanceof Error ? error.message : String(error); }
    if (!missing.includes('expected an existing file')) {
      return simWorldFailure('Missing fake product must fail', missing || 'reader returned without error');
    }

    const product = ctx.readProduct('src/kit/undo-records/seal.ts');
    if (!product.includes('export function sealRecord')) {
      return simWorldFailure('Product reader did not return the expected source', 'missing sealRecord');
    }

    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) {
      return simWorldFailure('Cannot read TypeScript config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    }
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) {
      return simWorldFailure('Cannot parse TypeScript config', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    }

    const compilerOptions: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, composite: false };
    let program: ts.Program | undefined = ts.createProgram(files.map(f => join(root, f)), compilerOptions);
    const failures: string[] = [];
    for (const file of files) {
      const source = program.getSourceFile(join(root, file));
      if (!source) { failures.push(`${file}: could not read source`); continue; }
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
      for (const d of diagnostics) failures.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    }
    const targetPath = join(root, files[0]);
    const targetText = program.getSourceFile(targetPath)?.text;
    program = undefined;
    if (failures.length !== 0) return simWorldFailure(failures.join('\n'), failures.join('\n'));
    if (!targetText) return simWorldFailure(`${files[0]}: could not read source`, 'missing');

    // Edge E1: removing readProduct from a SimWorldScenarioContext fixture reproduces TS2741.
    // Run the second compiler program on seed 1 so 5-seed parallel runs stay within host memory.
    let negativeTs2741 = false;
    if (ctx.seed === 1) {
      const strippedText = targetText.replace('readProduct: productReader(process.cwd(), recorder, new Set()),', '');
      if (strippedText === targetText) {
        return simWorldFailure('Negative control could not strip readProduct', targetPath);
      }
      const negHost = ts.createCompilerHost(compilerOptions);
      const origGetSourceFile = negHost.getSourceFile.bind(negHost);
      negHost.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
        if (resolve(fileName) === targetPath) {
          return ts.createSourceFile(fileName, strippedText, languageVersion);
        }
        return origGetSourceFile(fileName, languageVersion, onError, shouldCreate);
      };
      const negProgram = ts.createProgram([targetPath], compilerOptions, negHost);
      const negSource = negProgram.getSourceFile(targetPath);
      const negDiags = negSource ? negProgram.getSemanticDiagnostics(negSource) : [];
      const hasMissingReadProduct = negDiags.some(
        d => (d.code === 2741 || d.code === 2345) && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"),
      );
      if (!hasMissingReadProduct) {
        return simWorldFailure('Negative control did not reproduce TS2741 for missing readProduct', negDiags.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; '));
      }
      negativeTs2741 = true;
    }

    ctx.recorder.event('desktop.contexts.typechecked', { files: 5, diagnostics: 0, negativeTs2741 });
    return { ok: true };
  },
}];
