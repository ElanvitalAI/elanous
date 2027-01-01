// GOAL-MAIN-TYPES-13CF91A28F16-PROOF — Desktop win-native-edges-1215 sim-world test fixtures provide valid readProduct without TS2741.
// Drives the real TypeScript compiler check over the 5 win-native-edges-1215 .sim.test.ts files, verifies the product
// SimWorldScenarioContext contract and productReader runtime, and proves TS2741 returns when readProduct is removed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const FILES = [
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-kit.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-logon.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-plugin.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-runners.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-edges-1215-signin.sim.test.ts',
] as const;

const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;
const PRODUCT_FILE = 'src/kit/undo-records/seal.ts';
/** The bytes on disk, read here without the reader under test. No pinned digest: it went stale with the file's next change. */
const productFileSha256 = (): string => createHash('sha256').update(readFileSync(resolve(import.meta.dir, '../../../..', PRODUCT_FILE))).digest('hex');

function collectingRecorder(sink: { events: unknown[] }): SimWorldRecorder {
  return {
    event(name: string, data?: Readonly<Record<string, unknown>>) { if (name === 'product.read') sink.events.push(data); },
    step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {},
    wrapSeams<T extends object>(seams: T) { return seams; },
    wrapClaimStore(store) { return store; },
    finalize() { return { ok: true, dir: '' }; },
  };
}

function hasDiagnosticCode(diag: ts.Diagnostic, targetCode: number): boolean {
  if (diag.code === targetCode) return true;
  const walk = (node: string | ts.DiagnosticMessageChain | undefined): boolean => {
    if (!node || typeof node === 'string') return false;
    if (node.code === targetCode) return true;
    return (node.next ?? []).some((child) => walk(child));
  };
  return walk(diag.messageText);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-13CF91A28F16-PROOF',
    title: 'Desktop win-native-edges-1215 sim-world test fixtures provide valid readProduct without TS2741',
    async run(ctx) {
      try {
        // 1. C1 / U1: Type-check the 5 win-native-edges-1215 .sim.test.ts files with strict repo tsconfig.json.
        const config = ts.readConfigFile(join(REPO_ROOT, 'tsconfig.json'), ts.sys.readFile);
        if (config.error) return simWorldFailure('Cannot read TypeScript config', 'config');
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
        if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', 'config');
        assert.equal(parsed.options.strict, true, 'tsconfig.json must keep strict: true');

        const compilerOptions: ts.CompilerOptions = {
          ...parsed.options,
          noEmit: true,
          incremental: false,
          composite: false,
        };
        const absFiles = FILES.map((file) => join(REPO_ROOT, file));
        const program = ts.createProgram(absFiles, compilerOptions);
        for (const file of FILES) {
          const abs = join(REPO_ROOT, file);
          const source = program.getSourceFile(abs);
          if (!source) return simWorldFailure(`Cannot read source: ${file}`, 'source');
          const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
          ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
          if (diagnostics.length) {
            return simWorldFailure(
              `${file}: ${diagnostics.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`,
              'type-error',
            );
          }
        }

        // 2. C1: Product contract keeps required readProduct(path: string): string; fixtures supply it cleanly.
        const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
        assert.match(typesText, /\breadProduct\(path:\s*string\):\s*string;/u, 'SimWorldScenarioContext must keep required readProduct(path: string): string');
        for (const file of FILES) {
          const text = readFileSync(join(REPO_ROOT, file), 'utf8');
          const readProductLines = text.split(/\r?\n/u).filter((line) => /\breadProduct\s*:/.test(line));
          assert.ok(readProductLines.length > 0, `${file}: expected explicit readProduct member, observed none`);
          assert.ok(
            !readProductLines.some((line) => FORBIDDEN.test(line)),
            `${file}: forbidden type-escape token on readProduct`,
          );
        }

        // 3. C1 / U1: productReader returns real product bytes and rejects missing / non-product paths with raw errors.
        const seen = new Set<string>();
        const sink = { events: [] as unknown[] };
        const readProduct = productReader(REPO_ROOT, collectingRecorder(sink), seen);
        const content = readProduct(PRODUCT_FILE);
        const digest = createHash('sha256').update(content).digest('hex');
        assert.equal(digest, productFileSha256(), `readProduct must return real product bytes, observed ${digest}`);
        assert.deepEqual([...seen], [PRODUCT_FILE]);

        let rawFailure = '';
        try {
          readProduct('src/kit/undo-records/definitely-not-a-product-file.ts');
        } catch (error) {
          rawFailure = error instanceof Error ? error.message : String(error);
        }
        assert.ok(rawFailure.length > 0, 'missing product file must throw an error');
        assert.match(rawFailure, /expected an existing file, observed/);
        assert.ok(!/^(?:0|passed|done)$/u.test(rawFailure));

        // 4. E1: Removing readProduct from a fixture reproduces TS2741 against SimWorldScenarioContext.
        const probeFile = join(REPO_ROOT, FILES[0]);
        const originalText = readFileSync(probeFile, 'utf8');
        const strippedText = originalText.replace(/readProduct:\s*productReader\(.+?new Set\(\)\),\s*/u, '');
        assert.notEqual(strippedText, originalText, 'E1 probe must strip readProduct from fixture copy');
        const baseHost = ts.createCompilerHost(compilerOptions);
        const edgeHost: ts.CompilerHost = {
          ...baseHost,
          getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
            if (resolve(fileName) === probeFile) {
              return ts.createSourceFile(fileName, strippedText, languageVersion, true);
            }
            return program.getSourceFile(fileName) ?? baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
          },
        };
        const edgeProgram = ts.createProgram(absFiles, compilerOptions, edgeHost, program);
        const edgeSource = edgeProgram.getSourceFile(probeFile);
        assert.ok(edgeSource, 'E1 stripped source must load');
        const edgeDiagnostics = edgeProgram.getSemanticDiagnostics(edgeSource);
        const ts2741 = edgeDiagnostics.find((d) => hasDiagnosticCode(d, 2741));
        assert.ok(ts2741, `E1 expected TS2741 when readProduct is removed, observed ${edgeDiagnostics.map((d) => d.code).join(',')}`);
        const ts2741Msg = ts.flattenDiagnosticMessageText(ts2741.messageText, ' ');
        assert.match(ts2741Msg, /Property 'readProduct' is missing/u);
        assert.match(ts2741Msg, /SimWorldScenarioContext/u);
        ctx.recorder.event('edge.repair-removed', { file: FILES[0], code: 2741, outerCode: ts2741.code, message: ts2741Msg });

        ctx.recorder.event('main-types.repaired', {
          diagnostics: 0,
          fixtures: FILES.length,
          product: PRODUCT_FILE,
          productSha256: productFileSha256(),
        });
        return { ok: true as const };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(`GOAL-MAIN-TYPES-13CF91A28F16-PROOF failed: ${message.split('\n')[0]}`, message);
      }
    },
  },
];
