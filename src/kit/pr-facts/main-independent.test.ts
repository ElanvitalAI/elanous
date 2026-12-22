import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { launchKey, parseJobKinds } from '../gate-desk/index.js';
import { prFactsJobParams } from './envelope.js';

test('main movement keeps the job key, but a head or judging rule change changes it', () => {
  const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
  const kind = kinds.kinds.get('pr-facts')!;
  const input = { pr: 42, head: 'a'.repeat(40), old: null, policyHash: 'f'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40) };
  const key = (i: typeof input) => launchKey(kind, prFactsJobParams(i));
  expect(key({ ...input, main: 'd'.repeat(40) })).toBe(key(input));
  expect(key({ ...input, head: 'e'.repeat(40) })).not.toBe(key(input));
  expect(key({ ...input, policyHash: 'a'.repeat(64) })).not.toBe(key(input));
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore } from '../gate-desk/index.js';
import { createPrFactsPort } from './port.js';

test('repeated main movements do not cancel queued work; head movement supersedes once', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-facts-main-independent-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    let main = 'c'.repeat(40);
    const port = createPrFactsPort({ home: join(root, 'home'), inputs: () => ({ main, build: 'b'.repeat(40), policyHash: 'f'.repeat(64) }),
      desk: () => ({ store, kinds }), by: 'test', prefetchMax: 100, log: () => {} });
    const a = 'a'.repeat(40), b = 'e'.repeat(40);
    port(42, a, null, false);
    for (const ref of ['d', 'e', 'f']) { main = ref.repeat(40); port(42, a, null, false); }
    expect(store.list().map(j => j.status)).toEqual(['queued']);
    port(42, b, null, false); port(42, b, null, false);
    expect(store.list().map(j => j.status).sort()).toEqual(['cancelled', 'queued']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
