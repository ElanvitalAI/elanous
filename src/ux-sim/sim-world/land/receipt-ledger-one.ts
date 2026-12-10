// RECEIPT-LEDGER-ONE scenes — receipts go through the real `eln receipt put` CLI (bin/elanous.mjs · src/index.ts registration ⊕ the
// kit door, in its own process) into one ledger: row ids name the receipt, twins of one PR fold, another PR on the same own diff is marked.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const ODI = 'aa11bb22cc33dd44ee55ff6600112233445566ff';
const HEAD = '0123456789abcdef0123456789abcdef01234567';

async function put(stateRoot: string, args: string[]): Promise<{ id: string; written: boolean; twin: boolean; duplicateOf: number[] }> {
  const run = await simCli(['receipt', 'put', ...args, '--json'], { mode: 'spawn', stateRoot, allowPaths: [['receipt', 'put']], timeoutMs: 60_000 });
  if (run.exitCode !== 0) throw new Error(`receipt put rc=${run.exitCode}: ${run.stderr.trim().split('\n').at(-1) ?? ''}`);
  return JSON.parse(run.stdout.trim().split('\n').at(-1)!);
}

const rows = (ledger: string) => readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-LEDGER-ONE',
  title: 'A pregate and a review receipt land in one ledger through eln receipt put, each named by its row id',
  async run(ctx) {
    const state = mkdtempSync(join(ctx.universeRoot, 'receipt-one-'));
    const ledger = join(state, 'land-graph', 'receipts.jsonl');
    const common = ['--pr', '17', '--odi', ODI, '--head', HEAD, '--goal', 'goal-receipt-one', '--ledger', ledger];
    const green = await put(state, ['--kind', 'pregate', '--status', 'GREEN', '--ref', 'PREGATE-GREEN/17-0123456789ab-sim', ...common]);
    const review = await put(state, ['--kind', 'review', '--status', 'pass', '--ref', 'review-results/pr-17.json', ...common]);
    let refused = false;
    try { await put(state, ['--kind', 'gossip', ...common]); } catch { refused = true; }
    const all = rows(ledger);
    ctx.recorder.event('receipt.put', { green: green.id, review: review.id, rows: all.length, refused });
    const ok = green.id === `pregate:${ODI.slice(0, 8)}:1` && review.id === `review:${ODI.slice(0, 8)}:1` && refused && all.length === 2
      && all.every(row => row.goal === 'goal-receipt-one' && row.pr === 17 && row.odi === ODI && typeof row.at === 'string');
    return ok ? { ok: true } : { ok: false, reason: 'receipt ledger row ids', diff: JSON.stringify({ green, review, refused, all }) };
  },
}, {
  id: 'RECEIPT-LEDGER-ONE-EDGE',
  title: 'Two puts of the same PR receipt at once fold into one row; another PR with the same own diff is marked as a duplicate',
  async run(ctx) {
    const state = mkdtempSync(join(ctx.universeRoot, 'receipt-edge-'));
    const ledger = join(state, 'land-graph', 'receipts.jsonl');
    // two separate CLI processes put the same PR receipt at the same time — the ledger lock folds them into one row
    const args = (pr: string) => ['--kind', 'pregate', '--status', 'GREEN', '--pr', pr, '--odi', ODI, '--head', HEAD, '--goal', 'none', '--ledger', ledger];
    const [a, b] = await Promise.all([put(state, args('17')), put(state, args('17'))]);
    const dup = await put(state, args('18'));
    const dupAgain = await put(state, args('18')); // a twin of the duplicate still reports the other PR
    const all = rows(ledger);
    ctx.recorder.event('receipt.put.edge', { a, b, dup, rows: all.length });
    const ok = a.id === b.id && [a.twin, b.twin].filter(Boolean).length === 1 && all.filter(row => row.pr === 17).length === 1
      && dup.written && JSON.stringify(dup.duplicateOf) === '[17]' && JSON.stringify(all.find(row => row.pr === 18)?.dupOf) === '[17]'
      && dupAgain.twin && JSON.stringify(dupAgain.duplicateOf) === '[17]' && all.every(row => row.goal === null);
    return ok ? { ok: true } : { ok: false, reason: 'twin fold or duplicate PR detection', diff: JSON.stringify({ a, b, dup, dupAgain, all }) };
  },
}];
