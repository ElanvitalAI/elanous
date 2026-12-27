import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSshRunner } from './lease.js';

const root = mkdtempSync(join(tmpdir(), 'hq-hostkey-'));
const oldPath = process.env.PATH;
afterEach(() => { process.env.PATH = oldPath; rmSync(root, { recursive: true, force: true }); });

test('lease SSH explicitly rejects untrusted host keys', () => {
  const log = join(root, 'args');
  const ssh = join(root, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nexit 255\n`);
  chmodSync(ssh, 0o755);
  process.env.PATH = `${root}:${oldPath}`;
  expect(defaultSshRunner('standby', 'true').status).toBe(255);
  expect(readFileSync(log, 'utf8').split('\n')).toContain('StrictHostKeyChecking=yes');
});
