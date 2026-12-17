import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger, type RaiseInput } from '../../../decisions/decision-ledger.js';
import type { SimWorldScenario } from '../types.js';

// The ledger lock's bounds (decision-ledger.ts locked()): a waiter gives up after LOCK_WAIT_MS; only a dead owner whose lock is
// older than RECLAIM_AFTER_MS is reclaimed — a live owner is never robbed.
const LOCK_WAIT_MS = 10_000;
const RECLAIM_AFTER_MS = 30_000;
const versions = () => ({ released: '0.4.18', dev: '0.4.19-dev.0', codename: null });
const input: RaiseInput = {
  title: 'Lock hold fixture', category: 'other', scqa: { s: 'fixture', c: 'fixture' },
  options: [{ key: 'a', label: 'A', consequence: 'A' }, { key: 'b', label: 'B', consequence: 'B' }],
  recommendation: { option: 'a', why: 'fixture' }, raisedBy: { agent: 'OP', track: 'S' },
};
const moduleUrl = new URL('../../../decisions/decision-ledger.ts', import.meta.url).href;

/** A seat writer in its own process: the contender the lock must not starve. */
function seatWriter(stateDir: string, title: string): { status: number | null; ms: number } {
  const source = `import { DecisionLedger } from ${JSON.stringify(moduleUrl)};
new DecisionLedger({ stateDir: process.argv[1] }).recordSeatDecision({ seat: 'OP', title: process.argv[2], decision: 'done', delegation: 'sim' });`;
  const started = Date.now();
  const run = spawnSync(process.execPath, ['-e', source, stateDir, title], { encoding: 'utf8', timeout: LOCK_WAIT_MS + 5_000 });
  return { status: run.status, ms: Date.now() - started };
}

const lines = (path: string) => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DECISIONS-DECIDE-LOCK-HOLD',
  title: 'decide holds the ledger lock only for its append, waits within the bound, and a dead holder is reclaimed without losing a row',
  async run(ctx) {
    // ① hold: the bus and the notice run after the append, so a separate-process writer finishes while they are still running.
    const holdDir = join(ctx.universeRoot, 'hold');
    const lockSeen: boolean[] = [];
    let contender: { status: number | null; ms: number } | undefined;
    // With no other writer yet, decide entry through bus entry encloses acquisition, append and release.
    // This conservative upper bound must leave time for a waiter before its timeout.
    let decideStarted = 0;
    let holdUpperMs = Infinity;
    let lockedDuringDecision = false;
    const hold = new DecisionLedger({ stateDir: holdDir, resolveVersion: () => {
      if (decideStarted) lockedDuringDecision = existsSync(`${hold.path}.lock`);
      return versions();
    },
      pointToBus: () => {
        holdUpperMs = performance.now() - decideStarted;
        lockSeen.push(existsSync(`${hold.path}.lock`));
        contender = seatWriter(holdDir, 'during bus');
      },
      postDecisionNotice: () => { lockSeen.push(existsSync(`${hold.path}.lock`)); return 1; },
    });
    const held = hold.raise(input);
    decideStarted = performance.now();
    hold.decide(held.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' });
    const holdRows = lines(hold.path);

    // ② wait bound: a live owner (this process) keeps an old lock — decide gives up at the bound and changes nothing.
    const waitDir = join(ctx.universeRoot, 'wait');
    const wait = new DecisionLedger({ stateDir: waitDir, resolveVersion: versions, pointToBus: () => {}, postDecisionNotice: () => 1 });
    const waiting = wait.raise(input);
    const waitBefore = readFileSync(wait.path, 'utf8');
    const waitLock = `${wait.path}.lock`;
    writeFileSync(waitLock, String(process.pid));
    const old = (Date.now() - 2 * RECLAIM_AFTER_MS) / 1000;
    utimesSync(waitLock, old, old);
    const waitStarted = Date.now();
    let waitError = '';
    try { wait.decide(waiting.id, 'a', { kind: 'human' }); } catch (error) { waitError = String(error); }
    const waitMs = Date.now() - waitStarted;
    const liveLockKept = existsSync(waitLock) && readFileSync(waitLock, 'utf8') === String(process.pid);
    const waitUnchanged = readFileSync(wait.path, 'utf8') === waitBefore && wait.show(waiting.id).status === 'open';

    // ③ recovery: an old lock of a dead owner is reclaimed; every row written before stays, and both writers land.
    const deadDir = join(ctx.universeRoot, 'dead');
    const dead = new DecisionLedger({ stateDir: deadDir, resolveVersion: versions, pointToBus: () => {}, postDecisionNotice: () => 1 });
    const first = dead.raise(input);
    const second = dead.raise({ ...input, title: 'second' });
    const before = readFileSync(dead.path, 'utf8');
    const gone = spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' });
    const deadPid = Number(gone.stdout.trim());
    const deadLock = `${dead.path}.lock`;
    writeFileSync(deadLock, String(deadPid));
    utimesSync(deadLock, old, old);
    const recovered = dead.decide(first.id, 'b', { kind: 'human' });
    const deadWriter = seatWriter(deadDir, 'after reclaim');
    const after = readFileSync(dead.path, 'utf8');
    const chain = dead.verifyChain();

    const evidence = {
      hold: { lockedDuringDecision, holdUpperMs, lockSeen, contender, rows: holdRows.length },
      wait: { waitError, waitMs, liveLockKept, waitUnchanged },
      dead: { deadPid, recovered: recovered.status, writer: deadWriter, preserved: after.startsWith(before), rows: lines(dead.path).length,
        second: dead.show(second.id).status, lockLeft: existsSync(deadLock), chain: chain.ok },
    };
    ctx.recorder.event('decisions.lock-hold', evidence);
    const ok = lockedDuringDecision && holdUpperMs < LOCK_WAIT_MS
      && lockSeen.join() === 'false,false' && contender?.status === 0 && contender.ms < LOCK_WAIT_MS && holdRows.length === 3
      && waitError.includes('decision ledger lock timeout') && waitMs >= LOCK_WAIT_MS && waitMs < LOCK_WAIT_MS + 3_000
      && liveLockKept && waitUnchanged
      && Number.isSafeInteger(deadPid) && deadPid > 0 && recovered.status === 'decided' && deadWriter.status === 0
      && evidence.dead.preserved && evidence.dead.rows === 4 && evidence.dead.second === 'open' && !evidence.dead.lockLeft && chain.ok;
    return ok ? { ok: true } : { ok: false, reason: 'decisions-lock-hold', diff: JSON.stringify(evidence) };
  },
}];
