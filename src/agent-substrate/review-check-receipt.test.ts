import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReviewPrompt } from './pr-review-prompt.js';
import { checkReceiptNote } from './review-check-receipt.js';

const root = mkdtempSync(join(tmpdir(), 'check-receipt-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const HEAD = 'a'.repeat(40);
let clock = 1_800_000_000;
function receipt(state: string, lane: 'PREGATE-GREEN' | 'PREGATE-RED', head: string, extra: Record<string, unknown>) {
  const dir = join(root, state, 'RES', 'evidence', lane, `77-${head.slice(0, 12)}-host${clock}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify({ pr: 77, head, host: `host${clock}`, focused: ['src/a.test.ts'], steps: [{ name: 'focused', exit: lane === 'PREGATE-RED' ? 1 : 0 }], ...extra }));
  utimesSync(file, clock, clock); clock += 60;
}
const note = (state: string, head = HEAD) => checkReceiptNote(77, head, join(root, state));

test('the receipt of this head is told: the files, the host, and a failure main has too', () => {
  receipt('green', 'PREGATE-GREEN', HEAD, { status: 'LIGHT_PASS_NOT_FULL_GATE', focusedBaseline: { newRed: [], preexisting: ['src/a.test.ts > old one'] } });
  const said = note('green')!;
  expect(said).toContain('on this exact head (aaaaaaaaaaaa) on host');
  expect(said).toContain('- ran: src/a.test.ts');
  expect(said).toContain('not passing (main fails it too): src/a.test.ts > old one');
  const input = { prDiff: 'diff --git a/a.ts b/a.ts\n', phaseIntent: 'x', checkReceipt: said };
  expect(buildReviewPrompt(input)).toContain(`## Checks already run on this head\n${said}`);
  expect(buildReviewPrompt({ ...input, checkReceipt: undefined })).not.toContain('## Checks already run');
});
test('another head, another PR and no evidence folder say nothing', () => {
  expect(note('green', 'b'.repeat(40))).toBeUndefined();
  expect(checkReceiptNote(78, HEAD, join(root, 'green'))).toBeUndefined();
  expect(note('none')).toBeUndefined();
});
test('a later failed run replaces an earlier pass, and never tells the reviewer to stay silent', () => {
  receipt('mixed', 'PREGATE-GREEN', HEAD, { status: 'LIGHT_PASS_NOT_FULL_GATE' });
  expect(note('mixed')).toContain(': passed.');
  receipt('mixed', 'PREGATE-RED', HEAD, { focusedBaseline: { newRed: ['src/a.test.ts > broken'], preexisting: [] } });
  const said = note('mixed')!;
  expect(said).toContain(': FAILED.');
  expect(said).toContain('- failed step: focused');
  expect(said).toContain('- not passing: src/a.test.ts > broken');
  expect(said).not.toContain('Do not report');
});
test('the newest receipt cannot be read: the older pass is not told in its place', () => {
  receipt('torn', 'PREGATE-GREEN', HEAD, { status: 'LIGHT_PASS_NOT_FULL_GATE' });
  expect(note('torn')).toContain(': passed.');
  receipt('torn', 'PREGATE-RED', HEAD, {});
  const dir = join(root, 'torn', 'RES', 'evidence', 'PREGATE-RED');
  const file = join(dir, readdirSync(dir)[0]!, 'receipt.json');
  writeFileSync(file, '{"pr": 77, "head"'); utimesSync(file, clock, clock);
  expect(note('torn')).toBeUndefined();
});
test('a gate that recorded no end of its tests does not say that they ran, and every failure is named', () => {
  receipt('early', 'PREGATE-RED', HEAD, { steps: [{ name: 'merge', exit: 1 }] });
  expect(note('early')).toContain('- the receipt does not say whether it ran: src/a.test.ts');
  receipt('many', 'PREGATE-RED', HEAD, { focusedBaseline: { newRed: Array.from({ length: 45 }, (_, i) => `src/a.test.ts > case ${i}`), preexisting: [] } });
  expect(note('many')!.match(/- not passing: /g)).toHaveLength(45);
});
