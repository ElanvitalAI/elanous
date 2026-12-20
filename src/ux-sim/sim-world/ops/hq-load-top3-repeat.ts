import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runHqLoadTop3Repeat, type HqLoadTop3Inject, type HqLoadTop3Ledger, type HqLoadTop3Sample } from '../../../hq/load-top3-repeat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Representative HQ load, injected only inside the sim universe (never the live host). */
const BEFORE: readonly HqLoadTop3Sample[] = [
  { cause: 'bun-test-fanout', cpu: 42, load15: 36 },
  { cause: 'tsc-overlay-copy', cpu: 31, load15: 28 },
  { cause: 'git-diff-census', cpu: 24, load15: 22 },
  { cause: 'idle-holder', cpu: 2, load15: 3 },
];

/** Each top cause repaired under the 18-core line. load15 is the judge when cpu stays high. */
const AFTER: readonly HqLoadTop3Sample[] = [
  { cause: 'bun-test-fanout', cpu: 11, load15: 9 },
  { cause: 'tsc-overlay-copy', cpu: 8, load15: 7 },
  { cause: 'git-diff-census', cpu: 6, load15: 5 },
];

function judge(inject: HqLoadTop3Inject, path: string): { ledger: HqLoadTop3Ledger; writeError?: NodeJS.ErrnoException } {
  const ledger = runHqLoadTop3Repeat(inject);
  try {
    appendFileSync(path, `${JSON.stringify(ledger)}\n`);
    return { ledger };
  } catch (error) {
    return { ledger: { ...ledger, pass: false, ledgerWriteFailed: true }, writeError: error as NodeJS.ErrnoException };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LOAD-TOP3-REPEAT',
  title: 'Repeat representative HQ load and record top-3 before/after under 18 cores',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'seat-state/evidence/hq-load/top3-repeat.jsonl');
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true });
    // Trigger a real EISDIR without disturbing the ledger from earlier runs.
    const writeFail = judge({ before: BEFORE, after: AFTER }, dir);
    const happy = judge({ before: BEFORE, after: AFTER }, path);
    const unread = judge({
      before: BEFORE.map(s => s.cause === 'idle-holder' ? { ...s, cpu: NaN, load15: Infinity } : s),
      after: [...AFTER, { cause: 'idle-holder', cpu: 1, load15: 1 }],
    }, path);
    const mutated = judge({
      before: BEFORE,
      after: AFTER.map(s => s.cause === 'git-diff-census' ? { ...s, cpu: 40, load15: 33 } : s),
    }, path);

    ctx.recorder.event('hq.load.top3', {
      pass: happy.ledger.pass,
      causes: happy.ledger.repairs.map(r => ({
        cause: r.cause,
        beforeCpu: r.before.cpu,
        beforeLoad15: r.before.load15,
        afterCpu: r.after.cpu,
        afterLoad15: r.after.load15,
        pass: r.pass,
      })),
      unreadPass: unread.ledger.pass,
      unreadMarked: unread.ledger.repairs.some(r => r.unreadable === true),
      writeErrorCode: writeFail.writeError?.code,
      writeFailPass: writeFail.ledger.pass,
      writeFailMarked: writeFail.ledger.ledgerWriteFailed === true,
      mutatedPass: mutated.ledger.pass,
    });

    const unexpected = happy.writeError ?? unread.writeError ?? mutated.writeError;
    if (unexpected) return simWorldFailure('unexpected ledger write failure', unexpected.message);
    if (!happy.ledger.pass) return simWorldFailure('representative top-3 repairs did not all land ≤ 18', JSON.stringify(happy.ledger));
    if (happy.ledger.repairs.length !== 3) return simWorldFailure('ledger did not keep exactly 3 causes', JSON.stringify(happy.ledger.repairs));
    if (unread.ledger.pass || !unread.ledger.repairs.some(r => r.cause === 'idle-holder' && r.unreadable && !r.pass)) {
      return simWorldFailure('unreadable measurement was recorded as PASS', JSON.stringify(unread.ledger));
    }
    if (writeFail.ledger.pass || writeFail.ledger.ledgerWriteFailed !== true || writeFail.writeError?.code !== 'EISDIR') {
      return simWorldFailure('ledger write failure was recorded as PASS', JSON.stringify(writeFail.ledger));
    }
    if (mutated.ledger.pass) return simWorldFailure('a repair still over 18 was recorded as PASS', JSON.stringify(mutated.ledger));
    return { ok: true };
  },
}];
