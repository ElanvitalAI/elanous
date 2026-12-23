import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { handleHostRegistryPost } from '../nexus/world/hosts-api.js';
import { STATIC_LEASE_POLICY_FILE } from '../secret/static-lease.js';
import { resourceLedgerPath } from './resource-ledger.js';
import { registerHostSubcommands } from './host-registry-cli.js';
import { writeHost } from './host-registry.js';

test('CLI JSON and API report a cleanup failure instead of successful retirement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'retire-surfaces-')); const host = `sim-${randomUUID()}`;
  const previous = getElanousConfigDirOverride(); const source = getElanousConfigDirOverrideSource();
  const state = process.env.ELANOUS_STATE_DIR; const exit = process.exitCode; const log = console.log;
  try {
    setElanousConfigDir(root); process.env.ELANOUS_STATE_DIR = root;
    expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath: resourceLedgerPath(root) }).result).toBe('applied');
    writeFileSync(join(root, STATIC_LEASE_POLICY_FILE), '{', { mode: 0o600 });
    const response = await handleHostRegistryPost(new Request(`http://${host}/`, { method: 'POST', body: JSON.stringify({ op: 'retire', host, reason: 'fixture' }) }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'host-registry-write-failed' });
    const lines: string[] = []; console.log = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
    const program = new Command(); registerHostSubcommands(program); process.exitCode = 0;
    await program.parseAsync(['node', 'fixture', 'host', 'retire', host, '--by', 'GUARDIAN', '--reason', 'fixture', '--json']);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(lines.join('\n')) as unknown).toMatchObject({ result: 'error' });
  } finally {
    console.log = log; process.exitCode = exit ?? 0;
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
  }
});
