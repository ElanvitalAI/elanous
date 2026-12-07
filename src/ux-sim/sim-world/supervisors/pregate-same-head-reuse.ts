import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const fixture = resolve(import.meta.dir, '../../../../seat-state/RES/tools/test_pregate_same_head.py');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-SAME-HEAD-REUSE',
  title: 'A completed GREEN or RED pregate receipt prevents same-head dispatch',
  async run(ctx) {
    const run = spawnSync('python3', ['-B', fixture, ctx.universeRoot], { encoding: 'utf8' });
    if (run.status !== 0) return { ok: false, diff: run.error?.message ?? run.stderr };
    const { green, red } = JSON.parse(run.stdout) as {
      green: ReceiptCall[];
      red: ReceiptCall[];
    };
    ctx.recorder.event('sup:pregate-same-head-reuse', { green, red });
    const matches = ([first, second]: ReceiptCall[], status: string, exit: number, disposition: string) =>
      first?.exit === exit && first.dispatches > 0 && first.output.status === status &&
      second?.exit === exit && second.dispatches === 0 && second.output.status === status &&
      second.output.disposition === disposition &&
      second.output.receiptSha256 === first.output.receiptSha256 &&
      second.output.receipt.endsWith('/receipt.json');
    if (matches(green, 'LIGHT_PASS_NOT_FULL_GATE', 0, 'reused') &&
        matches(red, 'RED', 1, 'refused') &&
        red[1]?.output.reason === 'focused tests failed') return { ok: true };
    return { ok: false, reason: 'same-head receipt contract mismatch', diff: run.stdout };
  },
}];

interface ReceiptCall {
  exit: number;
  dispatches: number;
  output: { status: string; disposition?: string; receipt: string; receiptSha256: string; reason?: string };
}
