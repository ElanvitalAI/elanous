import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mergeFixture } from '../land/smart-receipt-common.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMART-RECEIPT-WIN-REAL-MACHINE-CARRY-PROOF',
  title: 'Real-machine receipts survive docs-only increments, not Windows increments',
  async run(ctx) {
    for (const seed of [1, 2]) {
      const root = join(ctx.universeRoot, `seed-${seed}`);
      mkdirSync(root, { recursive: true });
      const f = mergeFixture(root);
      f.git('checkout', '-q', '--detach', f.oldHead);
      mkdirSync(join(f.repo, 'docs/conductor'), { recursive: true });
      const docs = f.commit('docs/conductor/notes.md', `documentation ${seed}\n`);
      const windows = f.commit('setup.ps1', `echo changed ${seed}\n`);
      const store = winStore(root, f.patch, undefined, f.repo);
      const candidate = (head: string) => ({ number: seed, head, files: ['setup.ps1'] });
      store.write({ pr: seed, head: f.oldHead, result: 'pass', host: 'sim', summary: '5 pass · 0 fail', arch: seed === 1 ? 'x86_64' : 'arm64' });
      const observed = [store.decide(candidate(docs)), store.decide(candidate(windows)),
        store.decide({ ...candidate(docs), number: seed + 10 })];
      const expected = ['receipt-pass', 'missing', 'missing'];
      if (observed.some((value, i) => value !== expected[i]))
        return { ok: false, diff: `expected ${expected.join(',')} got ${observed.join(',')}` };

      ctx.recorder.event('win-real-machine-carry', { seed, docs: 'receipt-pass', windows: 'missing' });
    }
    return { ok: true };
  },
}];
