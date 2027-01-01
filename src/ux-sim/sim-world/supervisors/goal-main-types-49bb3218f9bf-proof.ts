// GOAL-MAIN-TYPES-49BB3218F9BF-PROOF — the five main-failing scenario-context call sites type-check and readProduct runs the real product entry.
// Cell: MAIN-TYPES-49BB3218F9BF · RECOVERY inbox · cause: b6971c263 added the required readProduct to
// SimWorldScenarioContext (src/ux-sim/sim-world/types.ts) without updating the five *.test.ts callers (TS2741).
// The scene drives the real path: an in-process focused TypeScript check of those five files with the
// repository's own compiler options (the same route goal-clear-typecheck-d855fe84820d uses), plus the same
// product entry the five tests now use (productReader over the repo checkout), checked against
// the file's own bytes. No child process, so the OS sandbox does not nest.
import assert from 'node:assert/strict';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario } from '../types.js';

// The five files named in the cell evidence, with the repository's own compiler options.
const FILES = [
  'src/browser-world/saved-signin-chat.test.ts',
  'src/browser-world/world-scene.test.ts',
  'src/platform/win-mode-switch.test.ts',
  'src/kit/elan-organ/watch-l0.test.ts',
  'src/worker/fleet-decompose.test.ts',
] as const;

// productReader refuses paths under src/ux-sim/ by contract, so the file is a real product source the kernel also serves.
const PRODUCT_FILE = 'src/kit/undo-records/seal.ts';
/** The bytes on disk, read here without the reader under test. No pinned digest: it went stale with the file's next change. */
const productFileSha256 = (): string => createHash('sha256').update(readFileSync(resolve(import.meta.dir, '../../../..', PRODUCT_FILE))).digest('hex');

/** A recorder that keeps what readProduct recorded, so the scene can assert the real entry ran and hashed the file. */
function collectingRecorder(sink: { events: unknown[] }): SimWorldRecorder {
  return {
    event(name: string, data?: Readonly<Record<string, unknown>>) { if (name === 'product.read') sink.events.push(data); },
    step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {},
    wrapSeams<T extends object>(seams: T) { return seams; },
    wrapClaimStore(store) { return store; },
    finalize() { return { ok: true, dir: '' }; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-49BB3218F9BF-PROOF',
  title: 'Scenario contexts type-check with readProduct in all five main failing tests',
  async run(ctx) {
    try {
      // 1. The five main-failing test files type-check with the repository's own compiler options.
      //    On the pre-repair tree this reproduces the exact cell evidence: TS2741 'readProduct' missing × 5.
      const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
      if (config.error) return simWorldFailure('Cannot read TypeScript config', 'config');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
      if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', 'config');
      const program = ts.createProgram([...FILES], { ...parsed.options, noEmit: true, incremental: false, composite: false });
      for (const file of FILES) {
        const source = program.getSourceFile(file);
        if (!source) return simWorldFailure(`Cannot read source: ${file}`, 'source');
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
        if (diagnostics.length) return simWorldFailure(
          `${file}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`,
          'type-error');
      }

      // 2. W3: through the same real product entry the five tests now use — productReader(repo root, recorder, seen) —
      //    with only the recorder faked (a plain collector, no device). The value it checks is the digest of the file on disk.
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const seen = new Set<string>();
      const sink = { events: [] as unknown[] };
      const readProduct = productReader(repoRoot, collectingRecorder(sink), seen);
      const text = readProduct(PRODUCT_FILE);
      const digest = createHash('sha256').update(text).digest('hex');
      assert.equal(digest, productFileSha256(), `readProduct must return the real product file bytes, observed digest ${digest}`);
      assert.deepEqual([...seen], [PRODUCT_FILE], 'the seen set records exactly the product file the tests read');
      const recorded = sink.events[0] as { path?: unknown; sha256?: unknown };
      assert.ok(recorded && typeof recorded === 'object', 'recorder got the product.read event');
      assert.equal(recorded.path, PRODUCT_FILE);
      assert.equal(recorded.sha256, productFileSha256(), 'the recorder hash equals that of the file on disk');

      // 3. W4: a broken readProduct source (file missing from the checkout) reports the raw error, never a zero.
      const broken = productReader(repoRoot, collectingRecorder({ events: [] }), new Set());
      let rawFailure = '';
      try { broken('src/kit/undo-records/definitely-not-a-product-file.ts'); }
      catch (error) { rawFailure = error instanceof Error ? error.message : String(error); }
      assert.ok(rawFailure.length > 0, 'a missing product file must produce a failure, not silence');
      assert.match(rawFailure, /expected an existing file, observed/);
      assert.ok(!/0|passed|done/u.test(rawFailure), 'the failure text is raw, not a success-shaped value');

      ctx.recorder.event('main-types.repaired', {
        diagnostics: 0, product: PRODUCT_FILE, productSha256: productFileSha256(), brokenSource: 'reported-with-raw-error',
      });
      return { ok: true as const };
    } catch (error) {
      // The raw error text travels in the failure (first line to summary.json), never a success value.
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(`GOAL-MAIN-TYPES-49BB3218F9BF-PROOF failed: ${message.split('\n')[0]}`, message);
    }
  },
}];
