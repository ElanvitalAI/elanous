import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bucketRun, notInBucket } from './bucket-run.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('an object that is not there yet is told apart from a bucket that cannot be read', () => {
  // The words of gcloud 1 January 2027, when the first history file was asked for.
  expect(notInBucket('ERROR: (gcloud.storage.cat) The following URLs matched no objects or files:\ngs://b/history/manifest-9.json')).toBe(true);
  expect(notInBucket('ERROR: (gcloud.storage.ls) One or more URLs matched no objects.')).toBe(true);
  expect(notInBucket('ERROR: gs://b/x not found: 404.')).toBe(true);
  expect(notInBucket('ERROR: Your current active account does not have any valid credentials')).toBe(false);
  expect(notInBucket('ERROR: 403 does not have storage.objects.get access')).toBe(false);
  expect(notInBucket(undefined)).toBe(false);
});

test.skipIf(process.platform === 'win32')('the body of the lock reaches gcloud on stdin, as the uploading account', () => {
  const bin = mkdtempSync(join(tmpdir(), 'bucket-run-')); roots.push(bin);
  writeFileSync(join(bin, 'gcloud'), '#!/bin/sh\necho "$CLOUDSDK_CONFIG|$*|$(/bin/cat)"\n'); chmodSync(join(bin, 'gcloud'), 0o755);
  const run = bucketRun({ args: ['--account=ops'], env: { CLOUDSDK_CONFIG: '/ops', PATH: bin } });
  expect(run(['storage', 'cp', '-', 'gs://b/lock'], '{"owner":"publish"}').trim()).toBe('/ops|storage cp --account=ops - gs://b/lock|{"owner":"publish"}');
});

test.skipIf(process.platform === 'win32')('a refusal of gcloud is said in its own words', () => {
  const bin = mkdtempSync(join(tmpdir(), 'bucket-run-')); roots.push(bin);
  writeFileSync(join(bin, 'gcloud'), '#!/bin/sh\necho "no valid credentials" >&2\nexit 1\n'); chmodSync(join(bin, 'gcloud'), 0o755);
  expect(() => bucketRun({ args: [], env: { PATH: bin } })(['storage', 'ls'])).toThrow('no valid credentials');
});
