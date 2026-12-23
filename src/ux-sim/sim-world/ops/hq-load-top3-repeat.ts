import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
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

function runOnce(path: string, dir: string) {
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

  const unexpected = happy.writeError ?? unread.writeError ?? mutated.writeError;
  if (unexpected) return { failure: simWorldFailure('unexpected ledger write failure', unexpected.message) };
  if (!happy.ledger.pass) return { failure: simWorldFailure('representative top-3 repairs did not all land ≤ 18', JSON.stringify(happy.ledger)) };
  if (happy.ledger.repairs.length !== 3) return { failure: simWorldFailure('ledger did not keep exactly 3 causes', JSON.stringify(happy.ledger.repairs)) };
  if (unread.ledger.pass || !unread.ledger.repairs.some(r => r.cause === 'idle-holder' && r.unreadable && !r.pass)) {
    return { failure: simWorldFailure('unreadable measurement was recorded as PASS', JSON.stringify(unread.ledger)) };
  }
  if (writeFail.ledger.pass || writeFail.ledger.ledgerWriteFailed !== true || writeFail.writeError?.code !== 'EISDIR') {
    return { failure: simWorldFailure('ledger write failure was recorded as PASS', JSON.stringify(writeFail.ledger)) };
  }
  if (mutated.ledger.pass) return { failure: simWorldFailure('a repair still over 18 was recorded as PASS', JSON.stringify(mutated.ledger)) };
  return { happy, unread, writeFail, mutated };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LOAD-TOP3-REPEAT',
  title: 'Repeat representative HQ load and record top-3 before/after under 18 cores',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'seat-state/evidence/hq-load/top3-repeat.jsonl');
    const dir = dirname(path);
    const beforeFirst = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const first = runOnce(path, dir);
    if (first.failure) return first.failure;
    const afterFirst = readFileSync(path, 'utf8');
    const firstDelta = afterFirst.slice(beforeFirst.length);

    // Repeat on the same universeRoot: the second run must succeed and append without EEXIST.
    const second = runOnce(path, dir);
    if (second.failure) return second.failure;
    const afterSecond = readFileSync(path, 'utf8');
    const secondDelta = afterSecond.slice(afterFirst.length);
    if (!afterFirst.startsWith(beforeFirst) || !afterSecond.startsWith(afterFirst) || secondDelta !== firstDelta) {
      return simWorldFailure('repeated run did not preserve and append the ledger', `${beforeFirst.length} -> ${afterFirst.length} -> ${afterSecond.length}`);
    }

    ctx.recorder.event('hq.load.top3', {
      pass: second.happy.ledger.pass,
      causes: second.happy.ledger.repairs.map(r => ({
        cause: r.cause,
        beforeCpu: r.before.cpu,
        beforeLoad15: r.before.load15,
        afterCpu: r.after.cpu,
        afterLoad15: r.after.load15,
        pass: r.pass,
      })),
      unreadPass: second.unread.ledger.pass,
      unreadMarked: second.unread.ledger.repairs.some(r => r.unreadable === true),
      writeErrorCode: second.writeFail.writeError?.code,
      writeFailPass: second.writeFail.ledger.pass,
      writeFailMarked: second.writeFail.ledger.ledgerWriteFailed === true,
      mutatedPass: second.mutated.ledger.pass,
      repeatedAppended: secondDelta === firstDelta && afterSecond.startsWith(afterFirst),
    });

    return { ok: true };
  },
}];
