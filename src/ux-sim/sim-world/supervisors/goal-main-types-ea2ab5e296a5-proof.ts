// Focused compiler proof for the five desktop scenario context fixtures.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldDeviceDef, type SimWorldScenario } from '../types.js';

const DEVICE = 'MAIN-TYPES-EA2AB5E296A5-FAKE-CHECKOUT';
export const simWorldDevices: readonly SimWorldDeviceDef<{ root: string }>[] = [{
  id: DEVICE,
  title: 'Isolated checkout for the real product reader',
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
  id: 'GOAL-MAIN-TYPES-EA2AB5E296A5-PROOF',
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
    if (!missing.includes('expected an existing file')) return simWorldFailure('Missing fake product must fail', missing || 'reader returned without error');
    const product = ctx.readProduct('src/kit/undo-records/seal.ts');
    if (!product.includes('export function sealRecord')) return simWorldFailure('Product reader did not return the expected source', 'missing sealRecord');
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read TypeScript config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    const program = ts.createProgram(files.map(f => join(root, f)), { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const failures: string[] = [];
    for (const file of files) {
      const source = program.getSourceFile(join(root, file));
      if (!source) { failures.push(`${file}: could not read source`); continue; }
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
      for (const d of diagnostics) failures.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    }
    if (failures.length !== 0) return simWorldFailure(failures.join('\n'), failures.join('\n'));
    ctx.recorder.event('desktop.contexts.typechecked', { files: 5, diagnostics: 0 });
    return { ok: true };
  },
}];
