import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, submit } from '../gate-desk/index.js';
import { loadJobKinds } from '../gate-desk/live.js';
import { makeInputFp, prFactsJobParams, writeEnvelope, type PrFactsInput } from './envelope.js';
import { createPrFactsPort } from './port.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'decision-envelope-')); dirs.push(root);
  const input: PrFactsInput = { pr: 123, head: 'a'.repeat(40), old: null, build: 'b'.repeat(40), main: 'c'.repeat(40), policyHash: 'd'.repeat(64) };
  const store = fileDeskStore(join(root, 'desk'));
  const kinds = loadJobKinds();
  const job = submit(store, kinds, { kind: 'pr-facts', by: 'test', params: prFactsJobParams(input) }, Date.now()).job;
  store.write({ ...job, status: 'done', attempt: 2, host: 'worker', result: { rc: 0 } });
  const envelope = { ...input, schema: 1 as const, kind: 'pr-facts' as const, jobKey: job.key, attempt: 2, host: 'worker',
    inputFp: makeInputFp(input), result: { ownChangeOk: true, ownScenes: [], diffScenes: [] }, reasons: ['measured'], at: '2026-12-08T00:00:00Z' };
  const path = writeEnvelope(root, envelope);
  const observations: string[] = [];
  const port = createPrFactsPort({ home: root, inputs: () => input, desk: () => ({ store, kinds }), by: 'test', prefetchMax: 0,
    log: outcome => observations.push(outcome) });
  return { envelope, path, port, observations, store, job, input };
}

test('current successful lease result is consumed', () => {
  const f = fixture();
  expect(f.port(f.input.pr, f.input.head, f.input.old, false)).toEqual(f.envelope.result);
  expect(f.observations).toEqual(['hit']);
});

for (const [field, value, why] of [
  ['inputFp', 'wrong', 'inputFp'], ['policyHash', 'wrong', 'policyHash'], ['build', 'e'.repeat(40), 'inputFp'], // SMART-RECEIPT-ONE: another build is fine — a build that is not the one its fingerprint names is not
  ['attempt', 1, 'generation'], ['reasons', [], 'reasons'], ['reasons', ['   '], 'reasons'],
] as const) {
  test(`rejects ${field} independently`, () => {
    const f = fixture();
    writeFileSync(f.path, JSON.stringify({ ...f.envelope, [field]: value }));
    expect(f.port(f.input.pr, f.input.head, f.input.old, false)).toBeUndefined();
    expect(f.observations).toEqual([`reject:${why}`]);
  });
}

test('missing, failed, or mismatched job cannot authorize an envelope', () => {
  const f = fixture();
  for (const job of [null, { ...f.job, status: 'failed' as const, attempt: 2, host: 'worker', result: { rc: 1 } },
    { ...f.job, status: 'done' as const, attempt: 2, host: 'other', result: { rc: 0 } }]) {
    if (job) f.store.write(job); else f.store.remove(f.job.key);
    expect(f.port(f.input.pr, f.input.head, f.input.old, false)).toBeUndefined();
    expect(f.observations.pop()).toBe('reject:generation');
  }
});
