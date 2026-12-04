import { expect, test } from 'bun:test';
import { runBodyCrash, runDocumentBodyGithubDown } from './elan-document-body-github-down.js';

test('ELAN-DOCUMENT-BODY-GITHUB-DOWN: the document body delivers its envelope; GitHub is never asked', async () => {
  const r = await runDocumentBodyGithubDown();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
  expect(r.observed.github).toEqual([]);
}, 20_000);

test('ELAN-BODY-CRASH: a body killed mid-work is not done and leaves no envelope · the next body delivers', async () => {
  const r = await runBodyCrash();
  expect([r.ok, r.reason ?? '']).toEqual([true, '']);
}, 30_000);
