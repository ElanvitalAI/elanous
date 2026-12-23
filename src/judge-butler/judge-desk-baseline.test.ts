// JUDGE-READS-DESK-BASELINE — a passing desk receipt whose failures are all main's is judged by its own comparison.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPregateReceipt } from '../kit/receipt/index.js';
import { judgeCell, type PrFacts } from './done-when.js';

const head = 'a'.repeat(40), PR = 40324;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const passing = { status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'changed-tsc', exit: 0 }, { name: 'focused', exit: 0, rawExit: 1, baseline: 'preexisting-only' }] };
const others = ['src/x.test.ts > main is red here'];

/** The receipt as the desk wrote it → the shared reader → the judge. */
function judge(focusedBaseline: unknown, extra: Record<string, unknown> = passing) {
  const root = mkdtempSync(join(tmpdir(), 'judge-desk-baseline-'));
  roots.push(root);
  const dir = join(root, extra.status === 'RED' ? 'PREGATE-RED' : 'PREGATE-GREEN', `${PR}-${head.slice(0, 12)}-host`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: PR, head, host: 'host', mode: 'light', grade: 'L2', focused: ['src/x.test.ts'], focusedBaseline, ...extra }));
  const r = readPregateReceipt(dir, { red: extra.status === 'RED', expectedPr: PR })!;
  const facts = new Map([[PR, { pr: PR, merged: true, binding: { declared: ['C'], title: [], branch: [], pipeline: [], selfDeclared: true }, landedHead: head, files: ['src/x.ts'], securityFindings: [],
    receipt: { head, dir, focusedFiles: 1, focused: { pass: 9, fail: 1 }, focusedExit: r.focusedExit, ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}) } } as unknown as PrFacts]]);
  return judgeCell({ id: 'C', status: 'yellow', evidence: `#${PR}` }, facts);
}

test('every failure is also on main (desk names) → the focused stage does not hold the cell', () => {
  expect(judge({ newRed: [], preexisting: others, mainSha: 'b'.repeat(40) })).toMatchObject({ kind: 'sign', why: expect.stringContaining('preexisting-only') });
});

test('a focused RED with no comparison is still read as having no baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-desk-baseline-'));
  roots.push(root);
  const dir = join(root, 'PREGATE-RED', `${PR}-${head.slice(0, 12)}-host`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: PR, head, host: 'host', status: 'RED', focused: ['src/x.test.ts'], steps: [{ name: 'focused', exit: 1 }] }));
  expect(readPregateReceipt(dir, { red: true, expectedPr: PR })!.focusedBaseline).toBeUndefined();
});

test('a focused RED whose every failure is also on main keeps that comparison', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-desk-baseline-'));
  roots.push(root);
  const dir = join(root, 'PREGATE-RED', `${PR}-${head.slice(0, 12)}-host`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: PR, head, host: 'host', status: 'RED', focused: ['src/x.test.ts'], focusedBaseline: { mine: 1, onMain: 1, newFailures: [] }, steps: [{ name: 'focused', exit: 1 }] }));
  expect(readPregateReceipt(dir, { red: true, expectedPr: PR })!.focusedBaseline).toEqual({ mine: 1, onMain: 1, newFailures: [] });
});

test('a new failure still holds the cell and is named', () => {
  const v = judge({ newRed: ['src/x.test.ts > broken by this PR'], preexisting: others }, { status: 'RED', failure: 'focused', steps: [{ name: 'focused', exit: 1 }] });
  expect(v).toMatchObject({ kind: 'missing', why: expect.stringContaining('baseline new 1 (src/x.test.ts > broken by this PR)') });
});

test.each([
  ['no comparison', undefined],
  ['errored', { error: 'timeout', newRed: [], preexisting: others }],
  ['partly unknown', { newRed: [], preexisting: others, unknown: ['src/y.test.ts > ?'] }],
  ['no failure recorded on main', { newRed: [], preexisting: [] }],
  ['main side missing', { newRed: [] }],
  ['malformed', { newRed: [], preexisting: [1] }],
  ['both spellings, and they disagree', { mine: 1, onMain: 1, newFailures: [], newRed: ['src/x.test.ts > new'], preexisting: others }],
  ['both spellings agree, but it errored', { mine: 1, onMain: 1, newFailures: [], newRed: [], preexisting: others, error: 'timeout' }],
  ['both spellings agree, but partly unknown', { mine: 1, onMain: 1, newFailures: [], newRed: [], preexisting: others, unknown: ['src/y.test.ts > ?'] }],
  ['both spellings, one unreadable', { mine: 1, onMain: 1, newFailures: [], newRed: 'none', preexisting: others }],
])('%s → still held', (_name, baseline) => {
  expect(judge(baseline).kind).toBe('missing');
});

test('0 new in the focused stage of a receipt that is RED elsewhere → still held', () => {
  expect(judge({ newRed: [], preexisting: others }, { status: 'RED', failure: 'ratchet', steps: [{ name: 'focused', exit: 0 }, { name: 'ratchet', exit: 1 }] }).kind).toBe('missing');
});

test('0 new with unmeasured focused (exit: null or missing) when another stage failed → comparison stays hidden', () => {
  const readBaseline = (focusedBaseline: unknown, steps: unknown[]) => {
    const root = mkdtempSync(join(tmpdir(), 'judge-desk-baseline-'));
    roots.push(root);
    const dir = join(root, 'PREGATE-RED', `${PR}-${head.slice(0, 12)}-host`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: PR, head, host: 'host', status: 'RED', failure: 'ratchet', focused: ['src/x.test.ts'], focusedBaseline, steps }));
    return readPregateReceipt(dir, { red: true, expectedPr: PR })!.focusedBaseline;
  };
  for (const focusedStep of [{ name: 'focused', exit: null }, { name: 'focused' }, { name: 'focused', exit: 0 }]) {
    const steps = [focusedStep, { name: 'ratchet', exit: 1 }];
    expect(readBaseline({ newRed: [], preexisting: others }, steps)).toBeUndefined();
    expect(readBaseline({ mine: 1, onMain: 1, newFailures: [] }, steps)).toBeUndefined();
    expect(readBaseline({ mine: 1, onMain: 1, newFailures: [], newRed: [], preexisting: others }, steps)).toBeUndefined();
  }
  expect(judge({ newRed: [], preexisting: others }, { status: 'RED', failure: 'ratchet', steps: [{ name: 'focused', exit: null }, { name: 'ratchet', exit: 1 }] }).kind).toBe('missing');
  expect(judge({ newRed: [], preexisting: others }, { status: 'RED', failure: 'ratchet', steps: [{ name: 'focused' }, { name: 'ratchet', exit: 1 }] }).kind).toBe('missing');
});

test('both spellings that agree, as the desk writes them now → read', () => {
  expect(judge({ mine: others.length, onMain: others.length, newFailures: [], newRed: [], preexisting: others }).kind).toBe('sign');
});
