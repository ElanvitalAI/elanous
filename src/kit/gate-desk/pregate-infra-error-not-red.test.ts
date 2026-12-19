// PREGATE-INFRA-ERROR-NOT-RED (OP 12-16 · #46892 · #46929 · #46933 · #46913): a pregate whose only failing step measured nothing
// (slot refused · killed compiler · ratchet runner cut at its cap) is an infra outcome — no RED lane dir · desk re-queues elsewhere.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInfraOutcome } from './index.js';
import { loadPregateRatchet, pregateUnmeasuredWhy, runPregateLightJob } from './live.js';

const HEAD = 'c'.repeat(40);
// Source: 12-16 minim5 changed-tsc.raw (#46892 0646b041 · orphan ledger lock).
const SLOT_REFUSED = [
  'TSC_SLOT waiting kind=affected owner=pregate:621e14d49e95 why="ledger lock busy"',
  'TSC_SLOT refused kind=affected owner=pregate:621e14d49e95 reason=no-free-slot why="ledger lock busy" waited=601s',
  '[tsc-gate] tsgo 못 잼(tsgo slot 없음 — no-free-slot: ledger lock busy) → tsc 로 확정한다.',
].join('\n');
const RATCHET_CAP_SEC = loadPregateRatchet()!.timeoutSec; // Source: graphs/policies/pregate-light.yaml ratchet.timeout_sec

type Step = { name: string; exit: number; signal?: string; sec?: number };
const ok = (name: string): Step => ({ name, exit: 0 });

test('slot refusal with no TS diagnostic is unmeasured · a TS error keeps the RED', () => {
  const steps = [ok('diff-check'), ok('focused'), { name: 'changed-tsc', exit: 1 }];
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', SLOT_REFUSED, RATCHET_CAP_SEC)).toContain('no-free-slot');
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', `${SLOT_REFUSED}\nsrc/a.ts(3,1): error TS7053: Element implicitly has an 'any' type`, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy(steps, 'changed-tsc', 'src/a.ts(3,1): error TS2322: x', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), { name: 'changed-tsc', exit: 1, signal: 'SIGKILL' }], 'changed-tsc', '', RATCHET_CAP_SEC)).toContain('SIGKILL');
});

test('ratchet runner cut (kill signal) is unmeasured · a ratchet assertion is RED', () => {
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC, signal: 'SIGKILL' }], 'ratchet', '', RATCHET_CAP_SEC)).toContain('killed');
  // r1 #46939: an assertion failure that rounds to the wall — without the kill signal it is RED.
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC - 1 }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), ok('changed-tsc'), { name: 'ratchet', exit: 1, sec: 73 }], 'ratchet', '', RATCHET_CAP_SEC)).toBeNull();
});

test('another failing step keeps the RED (focused failed, then the slot refused)', () => {
  const steps = [ok('diff-check'), { name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 1 }];
  expect(pregateUnmeasuredWhy(steps, 'focused', SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused'), { name: 'changed-tsc', exit: 1 }, { name: 'ratchet', exit: 1, sec: RATCHET_CAP_SEC }], 'changed-tsc', SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
  expect(pregateUnmeasuredWhy([ok('focused')], null, SLOT_REFUSED, RATCHET_CAP_SEC)).toBeNull();
});

test('runPregateLightJob: an unmeasured run is an infra outcome and seals no RED lane dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-infra-'));
  try {
    const job = { schema: 1, key: 'pregate-infra', kind: 'pregate-light', by: 'test', params: { pr: '46892', head: HEAD }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'minim5' };
    const payload = { head: HEAD, grade: 'L2', focused: ['src/a.test.ts'], steps: [ok('diff-check'), ok('focused'), { name: 'changed-tsc', exit: 1 }], focusedRaw: '1 pass', changedTscRaw: SLOT_REFUSED, failure: 'changed-tsc', failureTail: SLOT_REFUSED };
    const result = runPregateLightJob(job, { stateRoot: dir, seatState: dir, timeoutMs: 1_000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    expect('failed' in result && result.failed).toBe(true);
    const why = (result as { why: string }).why;
    expect(why.startsWith('infra pregate-unmeasured on minim5')).toBe(true);
    expect(isInfraOutcome({ status: 'failed', result: { rc: null, why } })).toBe(true);
    expect(existsSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `46892-${HEAD.slice(0, 12)}-minim5`))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
