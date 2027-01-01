// LAND-DECIDE-SLOW-PR (OP 12-15 02:5x) — replay of the 02:53 KST land tick's slowest decisions: #44424's focused raw on a deleted spot
// VM and #42626's receipt source on a retired host each paid one 10 s ssh connect timeout per tick. The scene reads both through the
// real readers in two «tick processes» (two fresh readers, one state root) and counts the ssh calls the second tick makes.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Receipt } from '../../../land-graph/land-graph.js';
import { createLedgerSshGrep, createReceiptSourceFetcher, readFocused } from '../../../land-graph/receipt-evidence.js';
import { fileSshDownMemory } from '../../../land-graph/ssh-down-memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DECIDE-SLOW-PR-SUPERVISORS',
  title: 'A gone receipt host costs one connect timeout, not one per land tick',
  async run(ctx) {
    const root = ctx.universeRoot;
    let t = Date.parse('2026-12-14T17:53:00Z');
    const calls: string[] = [];
    const connectTimeoutMs = 10_000; // 출처: receipt-evidence.ts sshRun ConnectTimeout=10 (the 12-15 02:53 measured 10.1 s · 10.2 s)
    let paidMs = 0;
    const run = (host: string) => { calls.push(host); paidMs += connectTimeoutMs; return { status: 255, stdout: '' }; };
    const memory = () => fileSshDownMemory(root, 30 * 60_000, () => t); // 출처: land-checks-remote.yaml ssh_down_remember_min 30
    const focusedOn = (host: string): Receipt => {
      const dir = join(root, 'receipts', host); mkdirSync(dir, { recursive: true });
      return { dir, head: 'e8c5beb644276a107b0586c60d639f6d87f1cd63', host, focused: ['src/x.test.ts'], rawDir: '/tmp/res-raw', focusedExit: 1 };
    };
    const tick = () => {
      const before = calls.length; const paidBefore = paidMs;
      const grep = createLedgerSshGrep(run, () => null, memory());
      const fetch = createReceiptSourceFetcher(run, () => null, () => t, memory());
      const focused = readFocused(focusedOn('spot-deleted'), grep);
      const source = fetch('retired-host', '/evidence/receipt.json');
      return { focused, source, ssh: calls.length - before, paidMs: paidMs - paidBefore };
    };
    const first = tick();
    t += 8 * 60_000; // 출처: the 12-15 land tick period (6–8 min)
    const second = tick();
    const observed = { first, second };
    const expected = { first: { focused: 'unreadable', source: null, ssh: 2, paidMs: 20_000 }, second: { focused: 'unreadable', source: null, ssh: 0, paidMs: 0 } };
    ctx.recorder.event('simkit.metric', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
