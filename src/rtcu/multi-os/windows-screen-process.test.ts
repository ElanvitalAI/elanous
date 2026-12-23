import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeHost } from '../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { measureWindowsScreenInChild } from './windows-screen-process.js';

test('the whole look times out without blocking the daemon', async () => {
  const root = mkdtempSync(join(tmpdir(), 'windows-look-'));
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  mkdirSync(state); mkdirSync(bin);
  const fake = join(bin, 'ssh');
  writeFileSync(fake, `#!/bin/sh\ncase "$*" in\n  *"list' '-a"*) sleep 3; echo '[{"uuid":"guest-id","name":"Guest","status":"running"}]' ;;\n  *) while :; do sleep 1; done ;;\nesac\n`);
  chmodSync(fake, 0o700);
  const previousPath = process.env.PATH, previousState = process.env.ELANOUS_STATE_DIR;
  process.env.PATH = `${bin}:${previousPath ?? ''}`;
  process.env.ELANOUS_STATE_DIR = state;
  try {
    expect(writeHost({ op: 'add', host: 'sim-guest', health: 'ready', by: 'GUARDIAN', reason: 'simulation', kind: 'host',
      addTags: ['os:macos', 'prl-vm:guest-id'] }, { ledgerPath: resourceLedgerPath(state) }).result).toBe('applied');
    const start = Date.now();
    const look = measureWindowsScreenInChild();
    let tick = false;
    await new Promise(resolve => setTimeout(() => { tick = true; resolve(undefined); }, 50));
    expect(tick).toBe(true);
    expect(await look).toEqual({ measured: false, reason: 'The Windows screen look timed out.' });
    expect(Date.now() - start).toBeLessThan(20000);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
  }
}, 25000);
