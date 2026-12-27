// FLOW-ASK-NAMES-NO-COMMIT — the words the audit sends, read by the rail that answers them.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askedNow } from '../../loops/rail-landing.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../loops/trigger-events.js';
import { installAsk } from './live.js';

test('the audit asks for everything new: the install may take any green commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-ask-')), at = new Date('2026-12-25T00:00:00.000Z');
  try {
    const argv = installAsk('OP', 'gate 머지 f99833b86eba 미설치');
    expect(argv.slice(0, 5)).toEqual(['loop', 'trigger', 'emit', 'rail.now', '--data']);
    const data = Object.fromEntries(argv.slice(5, -1).map(w => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));
    appendTriggerEvent(triggerEventLedgerPath(root), 'rail.now', data, at);
    const ask = askedNow(root, 'a'.repeat(40), +at + 1000);
    expect(ask?.actor).toBe('OP'); expect(ask?.sha).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an ask ends with an install that holds its commit; one for a newer commit stays open', () => {
  const root = mkdtempSync(join(tmpdir(), 'install-ask-')), min = (m: number) => new Date(Date.UTC(2026, 11, 27, 8, m));
  const [asked, built, newer] = ['a', 'b', 'c'].map(c => c.repeat(40)) as [string, string, string];
  const emit = (data: Record<string, string>, m: number) => appendTriggerEvent(triggerEventLedgerPath(root), 'rail.now', data, min(m));
  try {
    for (const dir of ['land-rail', 'stage-ledger']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'land-rail/installable-main.json'), JSON.stringify({ passed: [asked, built, newer] }));
    emit({ actor: 'OP', why: 'x', expected_sha: asked }, 7);
    emit({ actor: 'graph:rail-on-landing/GUARDIAN', why: 'x', approved_sha: asked }, 8);   // delivered, and never run under its own name
    const later = 7 + 6 * 60;
    expect(askedNow(root, built, +min(later))?.sha).toBe(asked);                             // no install since: the delivered ask waits on
    const row = { stage: 'rail', id: 'r', actor: 'OP', path: 'rail', subject: 'hq' };
    writeFileSync(join(root, 'stage-ledger/rail.jsonl'), [
      { ...row, phase: 'request', at: min(60).toISOString(), reason: 'install', meta: { kind: 'rail', host: 'hq', door: 'test', target: built } },
      { ...row, phase: 'result', at: min(80).toISOString(), outcome: 'done', reason: 'rc=0', meta: { rc: 0 } },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    expect(askedNow(root, built, +min(later))).toBeNull();
    emit({ actor: 'OP', why: 'x', expected_sha: newer }, 50);
    emit({ actor: 'graph:rail-on-landing/GUARDIAN', why: 'x', approved_sha: newer }, 51);
    expect(askedNow(root, built, +min(later))?.sha).toBe(newer);                             // the installed build does not hold it
  } finally { rmSync(root, { recursive: true, force: true }); }
});
