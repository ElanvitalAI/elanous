// Real TUI entrance, with only the filesystem boundary observed. A temporary card in the
// real card folder is always removed; two runs exercise the same folder/cache.
import { spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { PACKAGE_ROOT } from '../../../kit/mail-route/system-senders.js';
import { isLiveCoordQuestion } from '../../../tui/coord-question-lane.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COORD-SENDERS-REREAD-PER-MAIL',
  title: 'Coordinator sender cards: one folder scan per batch and changed card visible on next mail',
  async run(ctx) {
    const dir = join(PACKAGE_ROOT, 'graphs/loop-agents');
    // Seeds share the real card folder, including across CLI processes. Serialize only
    // this fixture's mutation so another seed cannot invalidate its measured snapshot.
    const lock = join(tmpdir(), `coord-senders-${createHash('sha256').update(dir).digest('hex')}.lock`);
    for (;;) {
      try { fs.mkdirSync(lock); break; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    try {
    const file = join(dir, `sim-coord-senders-${process.pid}-${ctx.seed}.yaml`);
    const old = `SIMOLD${process.pid}`;
    const next = `SIMNEXT${process.pid}`;
    if (fs.existsSync(file)) return fail('fixture-already-exists', file);
    const write = (address: string) => fs.writeFileSync(file, `identity:\n  address: ${address}\n`);
    const mail = (from: string) => ({ from, to: 'OP', kind: 'question' });
    const scans: string[] = [];
    const original = fs.readdirSync;
    const spy = spyOn(fs, 'readdirSync').mockImplementation(((...args: Parameters<typeof fs.readdirSync>) => {
      scans.push(String(args[0]));
      return original(...args);
    }) as typeof fs.readdirSync);
    try {
      for (let round = 0; round < 2; round++) {
        write(old);
        scans.length = 0;
        // A changed card makes the next eligible mail rebuild; ineligible mail must
        // be rejected before reaching that scan, not merely return false afterwards.
        for (const rejected of [
          { ...mail(old), to: 'OTHER' },
          { ...mail(old), kind: 'notice' },
        ]) {
          if (isLiveCoordQuestion(rejected)) return fail('ineligible-mail-accepted', { round, rejected });
          const rootReads = scans.filter(path => path === dir).length;
          if (rootReads !== 0) return fail('ineligible-mail-scanned-cards', { round, rejected, rootReads });
        }
        for (let i = 0; i < 100; i++) {
          if (!isLiveCoordQuestion(mail(old))) return fail('card-not-recognized', { round, i });
          // The fixture was just changed, so the first eligible mail must scan.
          // This positive control prevents a disconnected filesystem spy going green.
          if (i === 0 && scans.filter(path => path === dir).length !== 1) return fail('card-scan-not-observed', { round, scans });
        }
        const rootReads = scans.filter(path => path === dir).length;
        if (rootReads > 1) return fail('folder-reread-per-mail', { round, rootReads });
        write(next);
        if (!isLiveCoordQuestion(mail(next)) || isLiveCoordQuestion(mail(old))) return fail('changed-card-not-visible-next-mail', { round });
      }
      ctx.recorder.event('coord-senders-reread', { batches: 2, mailsPerBatch: 100 });
      return { ok: true };
    } finally {
      spy.mockRestore();
      fs.unlinkSync(file);
    }
    } finally { fs.rmdirSync(lock); }
  },
}];
