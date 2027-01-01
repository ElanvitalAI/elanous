import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grokLoginProbe, grokVersionReady, loadGrokCliPolicy } from './cli-policy.js';

function runProbeWithAuth(auth: unknown): { stdout: string; status: number | null } {
  const root = mkdtempSync(join(tmpdir(), 'grok-cli-policy-'));
  try {
    const home = join(root, 'home');
    const bin = join(root, 'bin');
    mkdirSync(join(home, '.grok'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, 'grok'),
      `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('grok 1.0.112'); process.exit(0); }
console.log('OK');
`,
      { mode: 0o700 },
    );
    chmodSync(join(bin, 'grok'), 0o700);
    if (auth !== undefined) {
      writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify(auth), { mode: 0o600 });
    }
    const r = spawnSync('/bin/sh', ['-c', grokLoginProbe()], {
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 15_000,
    });
    return { stdout: r.stdout, status: r.status };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('grokLoginProbe rejects whitespace-only or non-string keys as not signed in', () => {
  const { authKey } = loadGrokCliPolicy();
  for (const badKey of ['   ', '', 123, {}]) {
    const res = runProbeWithAuth({ [authKey]: { key: badKey } });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('brain_login=grok-not-signed-in');
    expect(res.stdout).toContain('brain_auth=missing');
  }
});

test('grokLoginProbe accepts non-empty string canonical key', () => {
  const { authKey } = loadGrokCliPolicy();
  const res = runProbeWithAuth({ [authKey]: { key: 'synthetic-token' } });
  expect(res.status).toBe(0);
  expect(res.stdout).toContain('brain_login=ok');
  expect(res.stdout).toContain('brain_auth=ok');
});

test('the version line of today\'s grok counts; an older one, a test version and other words do not', () => {
  for (const ok of ['grok 1.0.122 (6601fc1d2a9d)', 'grok 1.0.112 (c886b8920efa) [stable]\n', 'grok 1.0.112']) expect(grokVersionReady(ok, '1.0.112')).toBe(true);
  for (const no of ['grok 1.0.104 (c886b8920efa) [stable]', 'grok 1.0.122-beta.1 (6601fc1d2a9d)', 'grok 1.0.122 is not installed', '']) expect(grokVersionReady(no, '1.0.112')).toBe(false);
});
