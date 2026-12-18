import { describe, expect, test } from 'bun:test';
import { runHqToolDoor } from './hq-tool-door.js';

const env = { ELANOUS_TRACK: 'HAND-17', ELANOUS_REMOTE_HOST: 'msb1' };
const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const finding = '  first line\nsecond  line  ';
const row = (h: string, must: string[]) => JSON.stringify({ phase: 'result', meta: { pr: 123, head: h, reviewed: true, must } });
const b64 = (args: unknown) => Buffer.from(JSON.stringify(args)).toString('base64');
const call = (args: unknown, reviewLedger = () => [row(head, [finding]), row(other, ['wrong head'])].join('\n')) =>
  runHqToolDoor('review_findings', { argsB64: b64(args) }, { env, reviewLedger });

describe('remote review findings door', () => {
  test('returns verbatim findings for the exact PR and head', async () => {
    expect(await call({ pr: 123, head })).toEqual({ answer: { ok: true, result: { pr: 123, head, findings: [finding] } }, exit: 0 });
  });
  test('does not substitute another head or accept a short SHA', async () => {
    expect((await call({ pr: 123, head: 'c'.repeat(40) })).answer.ok).toBe(false);
    expect((await call({ pr: 123, head: head.slice(0, 12) })).exit).toBe(2);
  });
  test('reads valid JSON with whitespace and rejects uppercase SHA', async () => {
    const spaced = JSON.stringify({ phase: 'result', meta: { pr: 123, head, reviewed: true, must: [finding] } }).replace('"pr":123', '"pr": 123');
    expect((await call({ pr: 123, head }, () => spaced)).answer).toEqual({ ok: true, result: { pr: 123, head, findings: [finding] } });
    expect((await call({ pr: 123, head: head.toUpperCase() })).exit).toBe(2);
  });
  test('latest clean review suppresses stale findings', async () => {
    const result = await call({ pr: 123, head }, () => [row(head, [finding]), row(head, [])].join('\n'));
    expect(result.answer.ok).toBe(false);
  });
  test('requires the remote wrapper and rejects invalid PRs', async () => {
    const unauthorized = await runHqToolDoor('review_findings', { argsB64: b64({ pr: 123, head }) }, { env: {} });
    expect(unauthorized.exit).toBe(2);
    for (const pr of [0, -1, 1.5, '123', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await call({ pr, head })).exit).toBe(2);
    }
  });
  test('reports unreadable ledger rather than fabricating empty findings', async () => {
    const result = await call({ pr: 123, head }, () => { throw new Error('unreadable'); });
    expect(result.answer).toEqual({ ok: false, error: 'review_findings: unreadable' });
  });
});
