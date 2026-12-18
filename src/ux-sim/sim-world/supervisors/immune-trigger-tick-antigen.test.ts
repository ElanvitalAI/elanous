import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Vitest runs on Node. Execute the same Bun-native lock and ledger code under either runner.
const runner = process.versions.bun ? 'bun:test' : 'vitest';
const { test }: typeof import('bun:test') = await import(/* @vite-ignore */ runner);

for (const input of ['stale', 'long-txn', 'condition-mismatch']) {
  test(`DSP supply-refill pre-fix ${input}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-tick-'));
    try {
      const output = execFileSync('bun', ['-e', `
        import { reproduce } from '../ops/immune-trigger-tick-antigen-1.ts';
        console.log(JSON.stringify(await reproduce(process.argv[1], process.argv[2])));
      `, root, input], { cwd: import.meta.dirname, encoding: 'utf8' });
      const receipt = JSON.parse(output);
      assert.equal(receipt.input, input);
      assert.equal(receipt.preFix, 'GREEN');
      console.log(output.trim());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
}
