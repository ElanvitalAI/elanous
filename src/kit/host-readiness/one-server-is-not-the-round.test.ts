// READINESS-ONE-SERVER-IS-NOT-THE-ROUND: the judge of a readiness round reads the sweep's report. One server whose repair could not be confirmed, or a note
// beside a written row that failed, is that server's alone; a row that could not be written still fails the round.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyStep } from '../../../graphs/loop-agents/guardian/nodes/host-readiness-report.js';
import { KEPT_TAG } from './live.js';

const report = (root: string, more: Record<string, unknown>) => {
  mkdirSync(join(root, 'host-readiness'), { recursive: true });
  writeFileSync(join(root, 'host-readiness', 'last.json'), JSON.stringify({ at: new Date().toISOString(), measured: 3, written: 2, changed: ['a', 'b'], writeFailed: [],
    results: [{ host: 'a', outcome: 'ready', failed: [] }, { host: 'b', outcome: 'ready', failed: [] }, { host: 'c', outcome: 'not-ready', failed: ['disk'], why: 'failed: disk', actions: ['fixed-kit:applied', 'verification:failed'] }], ...more }));
};
const since = () => Date.now() - 60_000;

test('a server whose repair could not be confirmed is named, and the round is not failed for the others', () => {
  const root = mkdtempSync(join(tmpdir(), 'hr-one-server-'));
  try {
    report(root, {});
    const v = verifyStep(root, since());
    expect(v).toMatchObject({ outcome: 'ok', measured: 3, ready: 2 });
    expect(String(v.attention)).toContain('c: repair not confirmed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed note beside a written row is named with its reason and does not fail the round', () => {
  const root = mkdtempSync(join(tmpdir(), 'hr-side-'));
  try {
    report(root, { results: [{ host: 'a', outcome: 'ready', failed: [] }], measured: 1, sideFailed: ['a: capability gap handoff unavailable (inbox is locked)'] });
    const v = verifyStep(root, since());
    expect(v.outcome).toBe('ok');
    expect(String(v.attention)).toContain('inbox is locked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a row that could not be written still fails the round, and so does a round in which no server answered', () => {
  const root = mkdtempSync(join(tmpdir(), 'hr-row-'));
  try {
    report(root, { writeFailed: ['a: ledger lock busy'] });
    expect(verifyStep(root, since())).toMatchObject({ outcome: 'fail' });
    report(root, { measured: 0, results: [{ host: 'a', outcome: 'unreachable', failed: [], why: 'no answer' }] });
    expect(verifyStep(root, since())).toMatchObject({ outcome: 'fail' });
    expect(KEPT_TAG).toBe('repair:kept-as-it-is');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
