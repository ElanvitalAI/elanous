import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyCloudRequest } from './cloud-request.js';

const original = process.env.ELANOUS_RUNTIME_ROOT;
const roots: string[] = [];
afterEach(() => {
  if (original === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
  else process.env.ELANOUS_RUNTIME_ROOT = original;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('malformed and incomplete policies fail closed instead of suppressing cards', () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-policy-'));
  roots.push(root);
  const directory = join(root, 'graphs', 'policies');
  mkdirSync(directory, { recursive: true });
  process.env.ELANOUS_RUNTIME_ROOT = root;
  for (const text of ['{', '{}', '{"cloudRequest":{"names":[],"negations":[],"outsideAccess":[],"offer":""}}']) {
    writeFileSync(join(directory, 'app-rules.json'), text);
    expect(() => classifyCloudRequest('AWS')).toThrow();
  }
});

test('repeated independent calls preserve the same classification', async () => {
  const before = classifyCloudRequest('Use AWS');
  const repeated = await Promise.all([Promise.resolve().then(() => classifyCloudRequest('Use AWS')), Promise.resolve().then(() => classifyCloudRequest('Use AWS'))]);
  expect(before.requested).toBe(true);
  expect(repeated).toEqual([before, before]);
  expect(classifyCloudRequest('Use AWS')).toEqual(before);
  expect(classifyCloudRequest('server').requested).toBe(false);
  expect(classifyCloudRequest('').requested).toBe(false);
});
