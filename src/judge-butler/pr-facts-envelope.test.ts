import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { makeInputFp, prFactsJobInput, prFactsJobParams, readVerifiedEnvelope, writeEnvelope, type PrFactsEnvelope, type PrFactsInput } from '../kit/pr-facts/envelope.js';

test('PR facts envelope checks its identity, current inputs, reasons and result', () => {
  const home = mkdtempSync(`${tmpdir()}/pr-facts-`);
  try {
    const input: PrFactsInput = { pr: 42, head: 'a'.repeat(40), old: null, policyHash: 'd'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40) };
    expect(prFactsJobInput(prFactsJobParams(input))).toEqual(input);
    // SMART-RECEIPT-ONE: the job identity is the rule hash ⊕ the measured main — a new build (rail install) is the same job.
    expect(prFactsJobParams({ ...input, build: 'e'.repeat(40) }).policy).toBe(prFactsJobParams(input).policy);
    expect(prFactsJobParams({ ...input, main: 'e'.repeat(40) }).policy).not.toBe(prFactsJobParams(input).policy);
    expect(readVerifiedEnvelope(home, { ...input, build: 'e'.repeat(40) })).toEqual({ status: 'miss' });
    expect(readVerifiedEnvelope(home, input)).toEqual({ status: 'miss' });
    const envelope: PrFactsEnvelope = { ...input, schema: 1, kind: 'pr-facts', inputFp: makeInputFp(input),
      host: 'worker', jobKey: 'pr-facts-key', attempt: 1, result: { ownChangeOk: true, ownScenes: [], diffScenes: [] },
      reasons: ['Measured the PR diff'], at: '2026-12-07T00:00:00Z' };
    const path = writeEnvelope(home, envelope);
    expect(readVerifiedEnvelope(home, input)).toEqual({ status: 'hit', envelope });
    for (const [why, changes] of [
      ['inputFp', { inputFp: 'bad' }],
      ['policyHash', { policyHash: 'bad' }],
      ['build', { build: 'bad' }],
      ['reasons', { reasons: [] }],
      ['result', { result: { ownChangeOk: true, ownScenes: [] } }],
      ['schema', { attempt: 0 }],
    ] as const) {
      writeFileSync(path, JSON.stringify({ ...envelope, ...changes }));
      expect(readVerifiedEnvelope(home, input)).toEqual({ status: 'reject', why });
    }
    writeFileSync(path, '{');
    expect(readVerifiedEnvelope(home, input)).toEqual({ status: 'reject', why: 'unreadable' });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
