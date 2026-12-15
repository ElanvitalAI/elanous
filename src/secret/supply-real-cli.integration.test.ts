import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../..');
const entry = join(repo, 'src/index.ts');

test('real CLI supplies an isolated default file vault with TTL and refuses disallowed target without leaking values', () => {
  const home = mkdtempSync(join(tmpdir(), 'supply-real-home-'));
  const vault = join(home, '.elanous');
  const target = join(vault, 'fresh-target');
  const refused = join(vault, 'refused-target');
  const canary = `synthetic-${crypto.randomUUID()}`;
  // Do not inherit instance overrides or credentials from the invoking environment.
  const env = { HOME: home, PATH: process.env.PATH!, TMPDIR: home, LANG: 'en_US.UTF-8', TEST_CANARY: canary };
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  try {
    mkdirSync(target, { recursive: true });
    mkdirSync(refused);
    const seed = run('-e', `import { writeCredentialSlotBatchRaw } from './src/nexus/config/secrets/file-backend.ts'; writeCredentialSlotBatchRaw({ 'cred:openrouter.api_key': process.env.TEST_CANARY! });`, );
    // The writer gets its synthetic value through stdin-independent child environment, never argv.
    expect(seed.status).toBe(0);
    writeFileSync(join(vault, 'secret-supply-policy.json'), JSON.stringify({ version: 1, allow: [{ item: 'cred:openrouter.api_key', targets: ['config-dir'] }] }), { mode: 0o600 });
    const issued = run(entry, 'secret', 'supply', 'cred:openrouter.api_key', '--to', target, '--ttl', '30m', '--json');
    expect(issued.stdout + issued.stderr).not.toContain(canary);
    expect(issued.status).toBe(0);
    const result = JSON.parse(issued.stdout);
    expect(result).toMatchObject({ ok: true, via: 'static-lease' });
    const meta = JSON.parse(readFileSync(join(target, 'secrets-lease/meta/openrouter_api_key.json'), 'utf8'));
    const actualTtl = Date.parse(meta.expiresAt) - Date.parse(meta.issuedAt);
    expect(actualTtl).toBeGreaterThanOrEqual(30 * 60_000);
    expect(actualTtl).toBeLessThan(30 * 60_000 + 5_000);
    const copy = join(target, 'secrets-lease/copies/openrouter_api_key');
    expect(readFileSync(copy, 'utf8') === `${canary}\n`).toBe(true);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    writeFileSync(join(vault, 'secret-supply-policy.json'), JSON.stringify({ version: 1, allow: [] }), { mode: 0o600 });
    const denied = run(entry, 'secret', 'supply', 'cred:openrouter.api_key', '--to', refused, '--ttl', '30m', '--json');
    expect(denied.stdout + denied.stderr).not.toContain(canary);
    expect(denied.status).toBe(1);
    expect(JSON.parse(denied.stdout)).toMatchObject({ ok: false, reason: 'item-not-allowed' });
    expect(existsSync(join(refused, 'secrets-lease'))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 180_000);
