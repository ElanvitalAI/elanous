// GOAL-MAIN-TYPES-7E435A3E67D3-PROOF — Desktop win-native-edges-1215 sim-world test fixtures provide valid readProduct without TS2741.
// Drives the real TypeScript compiler check over the 5 win-native-edges-1215 .sim.test.ts files + productReader over a real product file.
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-7E435A3E67D3-PROOF',
    title: 'Desktop win-native-edges-1215 sim-world test fixtures provide valid readProduct without TS2741',
    async run(ctx) {
      try {
        // 1. Type-check the 5 win-native-edges-1215 .sim.test.ts files using the repository tsconfig.json.
        const config = ts.readConfigFile(join(REPO_ROOT, 'tsconfig.json'), ts.sys.readFile);
        if (config.error) return simWorldFailure('Cannot read TypeScript config', 'config');
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
        if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', 'config');
        const program = ts.createProgram(
          FILES.map((file) => join(REPO_ROOT, file)),
          { ...parsed.options, noEmit: true, incremental: false, composite: false },
        );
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

        // 2. Verify each of the 5 fixtures provides an explicit readProduct without forbidden type escapes.
        for (const file of FILES) {
          const text = readFileSync(join(REPO_ROOT, file), 'utf8');
          const readProductLines = text.split(/\r?\n/u).filter((line) => /\breadProduct\s*:/.test(line));
          assert.ok(readProductLines.length > 0, `${file}: expected explicit readProduct member, observed none`);
          assert.ok(
            !readProductLines.some((line) => FORBIDDEN.test(line)),
            `${file}: forbidden type-escape token on readProduct`,
          );
        }

        // 3. Verify productReader returns real product bytes with the SHA-256 of the file on disk.
        const seen = new Set<string>();
        const sink = { events: [] as unknown[] };
        const readProduct = productReader(REPO_ROOT, collectingRecorder(sink), seen);
        const content = readProduct(PRODUCT_FILE);
        const digest = createHash('sha256').update(content).digest('hex');
        assert.equal(digest, productFileSha256(), `readProduct must return real product bytes, observed ${digest}`);
        assert.deepEqual([...seen], [PRODUCT_FILE]);

        // 4. Verify missing product file throws a raw error rather than returning a success-shaped value.
        let rawFailure = '';
        try {
          readProduct('src/kit/undo-records/definitely-not-a-product-file.ts');
        } catch (error) {
          rawFailure = error instanceof Error ? error.message : String(error);
        }
        assert.ok(rawFailure.length > 0, 'missing product file must throw an error');
        assert.match(rawFailure, /expected an existing file, observed/);
        assert.ok(!/^(?:0|passed|done)$/u.test(rawFailure));

        ctx.recorder.event('main-types.repaired', {
          diagnostics: 0,
          fixtures: FILES.length,
          product: PRODUCT_FILE,
          productSha256: productFileSha256(),
        });
        return { ok: true as const };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(`GOAL-MAIN-TYPES-7E435A3E67D3-PROOF failed: ${message.split('\n')[0]}`, message);
      }
    },
  },
];
