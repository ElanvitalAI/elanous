import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveOrganMail } from './coordinator-mail.js';

test('live mail path probe uses the fleet placement timeout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'organ-mail-probe-'));
  const previousPath = process.env.PATH;
  try {
    const ssh = join(dir, 'ssh');
    writeFileSync(ssh, '#!/bin/sh\nexit 0\n');
    chmodSync(ssh, 0o755);
    process.env.PATH = `${dir}:${previousPath ?? ''}`;
    expect(liveOrganMail().probeHostPaths?.('example-host', ['/example'])).toBe(true);
    writeFileSync(ssh, '#!/bin/sh\nexit 1\n');
    expect(liveOrganMail().probeHostPaths?.('example-host', ['/example'])).toBe(false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
