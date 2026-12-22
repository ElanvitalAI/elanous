import { runUnionCli } from '../../../kit/elan-organ/union-live.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('Union CLI shows one card for verification, insufficient hosts and stale replies', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'hetero-union-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-UNION-USER-FACING-CARD-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result.receipt)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-UNION-USER-FACING-CARD-PROOF', 'M5-UNION-CARD-SINGLE-HOST', 'M5-UNION-CARD-STALE']);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('Pipes retain JSON and explicit format flags override terminal detection', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-format-'));
  try {
    for (const [tty, args] of [[false, []], [true, ['--json']], [false, ['--card']]] as const) {
      const lines: string[] = [];
      const code = await runUnionCli([...args], parent, { tty, write: text => lines.push(text) }, {
        localCeiling: 1, hosts: () => [],
        async runLocal(env) {
          const argv = env.argv!;
          return { ok: true, output: [argv.at(-3), argv.at(-1), 'a'.repeat(64), 1].join('|') };
        },
        async runRemote() { throw Error('No remote capacity'); },
      });
      expect(code).toBe(1);
      expect(lines).toHaveLength(1);
      if (args[0] === '--card') expect(lines[0]).toStartWith('Union verification · FAIL');
      else expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, hosts: 1, members: 1 });
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
