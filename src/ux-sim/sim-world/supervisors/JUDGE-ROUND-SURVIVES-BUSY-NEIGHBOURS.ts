import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { readJsonlTail } from '../../../kit/incremental-tail/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import type { SimWorldScenario } from '../types.js';

const ROWS = 60_000; // not-policy: a ledger whose read takes long enough for a landing to be written meanwhile
const READS = 8; // not-policy: each read starts from nothing, as the first read of a judge round does

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-ROUND-SURVIVES-BUSY-NEIGHBOURS', title: 'A judge round goes on while others write',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'neighbours'); mkdirSync(root, { recursive: true });
    const head = 'a'.repeat(40);

    // C1: another live program holds the shared desk lock for the whole sweep.
    const sources: CollectorDeps = { merged: new Map([[1, head]]), landedHead: () => head, prMeta: () => null,
      receipt: () => null, security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }) };
    const file = join(root, 'cache.json');
    const open = () => signingCache(root, () => null, () => {}, { file, epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
    const seed = open(); seed.beginPass();
    seed.begin(1)({ pr: 1, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null,
      securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true);
    seed.flush(true);
    const store = fileDeskStore(join(root, 'desk'));
    let served: number | undefined;
    try {
      store.withLock('sign-cache', () => {
        served = fleetFacts({ cache: open(), sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null,
          version: 'v', pending: () => {} })([1], true, 'cache-only').size;
      });
    } catch (e) { return { ok: false, diff: `a busy neighbour ended the round: ${e instanceof Error ? e.message : String(e)}` }; }
    if (served !== 1) return { ok: false, diff: 'the saved row was not served while the lock was held' };

    // C2: a landing is written while the ledger is read. A real second program appends without a pause.
    const line = (pr: number) => `${JSON.stringify({ event: 'landed', pr, head, at: '2026-12-26T00:00:00Z' })}\n`;
    const ledger = join(root, 'ledger.jsonl'), first = Array.from({ length: ROWS }, (_, i) => line(i + 1)).join('');
    writeFileSync(ledger, first);
    const start = statSync(ledger).size;
    const program = `const { appendFileSync } = await import('node:fs'); const [file, line] = process.argv.slice(1);
      const end = Date.now() + 60000; while (Date.now() < end) { appendFileSync(file, line); await new Promise(r => setTimeout(r, 1)); }`;
    const writer = spawn(process.execPath, ['-e', program, ledger, line(ROWS + 1)], { stdio: 'ignore' });
    let grew = 0;
    try {
      while (statSync(ledger).size === start) {
        if (writer.exitCode !== null) return { ok: false, diff: 'the second program did not start' };
        await new Promise(r => setTimeout(r, 5));
      }
      for (let i = 0; i < READS; i++) {
        const other = join(root, 'other.jsonl'); writeFileSync(other, line(1)); indexLandLedger(other); // the next read starts from nothing
        const before = statSync(ledger).size, index = indexLandLedger(ledger);
        if (statSync(ledger).size > before) grew++;
        if (index.landedHead(1) !== head || index.landedHead(ROWS) !== head) return { ok: false, diff: 'rows written before the read are missing' };
      }
    } catch (e) { return { ok: false, diff: `a landing written meanwhile ended the read: ${e instanceof Error ? e.message : String(e)}` }; }
    finally { writer.kill('SIGKILL'); }
    if (!grew) return { ok: false, diff: 'the ledger never grew during a read, so nothing was proved' };
    appendFileSync(ledger, line(ROWS + 2));
    if (indexLandLedger(ledger).landedHead(ROWS + 2) !== head) return { ok: false, diff: 'a row written after the read was not picked up by the next read' };

    // E1: a file that was rewritten or cut during the read is still refused.
    const edited = join(root, 'edited.jsonl');
    for (const [name, change] of [['cut', '{"id":"a"}\n'], ['rewritten and longer', '{"id":"z"}\n'.repeat(4)]] as const) {
      writeFileSync(edited, '{"id":"a"}\n'.repeat(3));
      let done = false, refused = false;
      try {
        readJsonlTail(edited, null, { acceptGrowth: true, decode: text => { if (!done) { done = true; writeFileSync(edited, change); } return text; } });
      } catch { refused = true; }
      if (!refused) return { ok: false, diff: `a file that was ${name} during the read was accepted` };
    }
    ctx.recorder.event('judge.busy-neighbours', { seed: ctx.seed, grew });
    return { ok: true };
  },
}];
