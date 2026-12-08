import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { federationLintLive } from '../cli/federation-cli.js';

test('live federation lint detects missing and stale remote host inventories regardless of ordering', async () => {
  const root = mkdtempSync(join(tmpdir(), 'federation-host-lint-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    mkdirSync(join(root, 'els'));
    const declaration = join(root, 'federation.yaml');
    writeFileSync(declaration, 'version: 1\nhosts:\n  alpha: { ssh: alpha }\n  beta: { ssh: beta }\nseats: {}\nspaces: {}\n');
    const path = join(root, 'els', 'hosts.json');
    const findings = async () => (await federationLintLive(declaration)).filter(f => f.code === 'remote-host-inventory');
    expect(await findings()).toHaveLength(1);
    writeFileSync(path, JSON.stringify({ hosts: [] }));
    expect(await findings()).toHaveLength(1);
    const host = (name: string) => ({ name, baseUrl: `http://${name}.tailnet:8790` });
    writeFileSync(path, JSON.stringify({ hosts: [host('alpha'), host('stale')] }));
    expect(await findings()).toHaveLength(1);
    writeFileSync(path, JSON.stringify({ hosts: [host('beta'), host('alpha')] }));
    expect(await findings()).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
