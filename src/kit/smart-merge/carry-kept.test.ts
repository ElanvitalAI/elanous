import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryProofKept, forgetCarryBooks } from './carry-kept.js';
import type { CarryProof } from './delta.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const homes: string[] = [];
const home = () => { const dir = mkdtempSync(join(tmpdir(), 'carry-kept-')); homes.push(dir); return dir; };
afterEach(() => { forgetCarryBooks(); for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function asked(answers: Record<string, CarryProof>) {
  const calls: string[] = [];
  return { calls, prove: (_repo: string, from: string, to: string) => { calls.push(`${from[0]}${to[0]}`); return answers[`${from[0]}${to[0]}`]!; } };
}

test('a pair is asked once, also by the next process, with the same answer', () => {
  const dir = home(), git = asked({ ab: { ok: true, merges: 2 }, ac: { ok: false, reason: 'PR-own change differs' } });
  const first = [carryProofKept(dir, 'r', A, B, git.prove), carryProofKept(dir, 'r', A, C, git.prove)];
  forgetCarryBooks();
  expect([carryProofKept(dir, 'r', A, B, git.prove), carryProofKept(dir, 'r', A, C, git.prove)]).toEqual(first);
  expect(git.calls).toEqual(['ab', 'ac']);
});

test('an answer that could not be read is not kept', () => {
  const dir = home(), git = asked({ ab: { ok: false, reason: 'unreadable head or main' } });
  carryProofKept(dir, 'r', A, B, git.prove); carryProofKept(dir, 'r', A, B, git.prove);
  expect(git.calls).toEqual(['ab', 'ab']);
});

test('a cut line, a short name and a home that cannot be written ask git and never throw', () => {
  const dir = home(), git = asked({ ab: { ok: true, merges: 0 }, ac: { ok: true, merges: 1 } });
  carryProofKept(dir, 'r', A, B, git.prove);
  appendFileSync(join(dir, 'carry-answers.v1.jsonl'), `["${A}","${C}",tr\n`);
  forgetCarryBooks();
  expect(carryProofKept(dir, 'r', A, C, git.prove)).toEqual({ ok: true, merges: 1 });
  expect(carryProofKept(dir, 'r', A, B, git.prove)).toEqual({ ok: true, merges: 0 });
  expect(git.calls).toEqual(['ab', 'ac']);
  carryProofKept(dir, 'r', A.slice(0, 7), B, git.prove); carryProofKept(dir, 'r', A.slice(0, 7), B, git.prove);
  expect(git.calls.slice(2)).toEqual(['ab', 'ab']);
  expect(carryProofKept(join(dir, 'carry-answers.v1.jsonl', 'below-a-file'), 'r', A, B, git.prove)).toEqual({ ok: true, merges: 0 });
  expect(readFileSync(join(dir, 'carry-answers.v1.jsonl'), 'utf8')).toContain(C);
});
