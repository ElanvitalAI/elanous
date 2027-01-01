// Simulated landing receipts exercise the real land tick; they are not live pregate evidence.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exportImportCheck } from '../../../../scripts/ci-public-export-import-gate.js';
import { scanTsWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const chat = 'apps/pwa/src/components/chat/ChatInput.tsx';
const voice = 'apps/desktop/src/computer-use-live.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57693-PROOF',
  title: 'The repaired ratchets and same-head landing decision',
  async run(ctx) {
    const imports = await exportImportCheck([chat], root);
    const source = readFileSync(resolve(root, voice), 'utf8');
    const timeoutLine = source.split('\n').findIndex(line => line.includes('setTimeout(() => resolve(false), timeout)')) + 1;
    const waits = scanTsWaitLinesWithoutReason(source, voice);
    if (!imports.measured || imports.hits.length || timeoutLine === 0 || waits.some(wait => wait.line === timeoutLine)) {
      return { ok: false, diff: JSON.stringify({ imports, timeoutLine, waits }) };
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 57693, head: 'a'.repeat(40), receiptHead: 'b'.repeat(40), files: [chat, voice] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for new head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.57693', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
