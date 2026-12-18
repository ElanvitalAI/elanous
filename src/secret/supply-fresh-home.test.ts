import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueStaticLease, readStaticLeaseRecords } from './static-lease.js';
import { resolveStaticLeaseCopy, staticLeaseCopyPath, staticLeaseMetaPath } from './static-lease-consumer.js';
import { spawnSync } from 'node:child_process';
import { readSupplyLedger, supply, SUPPLY_POLICY_FILE } from './supply.js';

test('CLI command subprocess delegates a synthetic key without exposing it on stdout or stderr', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-supply-cli-'));
  try {
    const home = join(root, 'home');
    const issuer = join(root, 'issuer');
    const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true });
    mkdirSync(issuer, { recursive: true });
    writeFileSync(join(issuer, SUPPLY_POLICY_FILE), JSON.stringify({ version: 1, allow: [{ item: 'cred:openrouter.api_key', targets: ['config-dir'] }] }), { mode: 0o600 });
    const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./supply-fresh-home-cli-fixture.ts', import.meta.url)), 'supply', 'cred:openrouter.api_key', '--to', target, '--ttl', '2m', '--json'], {
      env: { ...process.env, HOME: home, FIXTURE_HOME: home, FIXTURE_ISSUER: issuer }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, item: 'cred:openrouter.api_key', via: 'static-lease' });
    const ledger = readSupplyLedger(issuer);
    expect(ledger.at(-1)).toMatchObject({ action: 'supply', item: 'cred:openrouter.api_key' });
    expect(readFileSync(staticLeaseCopyPath(target, 'openrouter_api_key'), 'utf8').trim()).toBe('synthetic-canary-not-a-real-credential');
    expect(stdout + stderr).not.toContain('synthetic-canary-not-a-real-credential');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fresh HOME config-dir: supply delegates one synthetic key without logging its value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-supply-'));
  try {
    const home = join(root, 'home');
    const issuer = join(root, 'issuer');
    const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true });
    mkdirSync(issuer, { recursive: true });
    writeFileSync(join(issuer, SUPPLY_POLICY_FILE), JSON.stringify({ version: 1, allow: [{ item: 'cred:openrouter.api_key', targets: ['config-dir'] }] }), { mode: 0o600 });
    const canary = 'synthetic-canary-not-a-real-credential';
    const events: unknown[] = [];
    const result = await supply({ item: 'cred:openrouter.api_key', to: target, ttlMs: 120_000 }, {
      configDir: issuer,
      who: () => 'synthetic-test',
      delegates: {
        oauthIssue: async () => { throw new Error('unexpected OAuth'); },
        oauthRevoke: async () => false,
        staticRevoke: async () => false,
        staticIssue: async (item, to, ttlMs) => {
          const lease = await issueStaticLease({ id: item, to, ...(ttlMs === undefined ? {} : { ttlMs }) }, {
            configDir: () => issuer,
            knownConfigRoots: () => [home],
            readSourceValue: async () => canary,
            log: (_category, event, data) => { events.push({ event, data }); },
          });
          if (lease.ok) {
            expect(lease.record.envName).toBe('OPENROUTER_API_KEY');
            expect(lease.record.ttlMs).toBe(120_000);
          }
          return lease.ok ? { ok: true, leaseId: lease.record.leaseId, expiresAt: Date.parse(lease.record.expiresAt) } : { ok: false, reason: lease.reason };
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`supply refused: ${result.reason} ${result.detail}`);
    expect(result.via).toBe('static-lease');
    const copy = staticLeaseCopyPath(target, 'openrouter_api_key');
    expect(readFileSync(copy, 'utf8').trim()).toBe(canary);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    expect(JSON.stringify([result, events, readSupplyLedger(issuer)])).not.toContain(canary);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('fresh HOME failure paths and concurrent same-slot requests do not output synthetic value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-failures-'));
  const canary = 'synthetic-canary-not-a-real-credential';
  try {
    const home = join(root, 'home'); const issuer = join(root, 'issuer'); const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true }); mkdirSync(issuer, { recursive: true });
    writeFileSync(join(issuer, SUPPLY_POLICY_FILE), JSON.stringify({ version: 1, allow: [{ item: 'openrouter', targets: ['config-dir'] }] }), { mode: 0o600 });
    const run = async (item: string, to = target, extra: Record<string, string> = {}) => {
      const p = Bun.spawn([process.execPath, fileURLToPath(new URL('./supply-fresh-home-cli-fixture.ts', import.meta.url)), 'supply', item, '--to', to, '--json'], {
        env: { PATH: process.env.PATH, HOME: home, FIXTURE_HOME: home, FIXTURE_ISSUER: issuer, ...extra }, stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect(out + err).not.toContain(canary);
      return { out, err, code };
    };
    const emptyCli = await run('');
    expect(emptyCli.code).toBe(1);
    expect(JSON.parse(emptyCli.out)).toMatchObject({ ok: false, reason: 'invalid-item' });
    const empty = await supply({ item: '', to: target }, { configDir: issuer, delegates: {
      oauthIssue: async () => { throw new Error('unexpected'); }, oauthRevoke: async () => false,
      staticIssue: async () => { throw new Error('unexpected'); }, staticRevoke: async () => false,
    } });
    expect(empty).toMatchObject({ ok: false, reason: 'invalid-item' });
    expect(JSON.stringify(empty)).not.toContain(canary);
    const denied = await run('unlisted'); expect(JSON.parse(denied.out).reason).toBe('item-not-allowed');
    const outside = join(root, 'outside'); mkdirSync(outside);
    expect(JSON.parse((await run('openrouter', outside)).out).detail).toContain('config-dir-outside-roots');
    const read = await run('openrouter', target, { FIXTURE_READ_FAILURE: '1' });
    expect(read.code).not.toBe(0); expect(JSON.parse(read.out).reason).toBe('delegate-refused');
    writeFileSync(join(target, 'secrets-lease'), 'blocked');
    const write = await run('openrouter'); expect(write.code).not.toBe(0); expect(JSON.parse(write.out).detail).toContain('write-failed');
    rmSync(join(target, 'secrets-lease'));
    const results = await Promise.all([run('openrouter'), run('openrouter')]);
    for (const r of results) { expect(r.code).toBe(0); expect(JSON.parse(r.out).ok).toBe(true); }
    const meta = JSON.parse(readFileSync(staticLeaseMetaPath(target, 'openrouter_api_key'), 'utf8'));
    expect(results.map(r => JSON.parse(r.out).leaseId)).toContain(meta.leaseId);
    expect(readFileSync(staticLeaseCopyPath(target, 'openrouter_api_key'), 'utf8').trim()).toBe(canary);
    expect(JSON.stringify(meta)).not.toContain(canary);
    const logs: unknown[] = [];
    expect(() => resolveStaticLeaseCopy('openrouter_api_key', {
      roots: [target], cacheFilePath: join(home, 'legacy'),
      readFile: () => { throw new Error(canary); }, log: (_c, _e, data) => logs.push(data),
    })).toThrow();
    expect(JSON.stringify(logs)).not.toContain(canary);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('config-dir metadata write failure is refused without a lease record or secret output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-meta-write-'));
  const canary = 'synthetic-canary-not-a-real-credential';
  try {
    const issuer = join(root, 'issuer'); const target = join(root, 'home', '.elanous');
    mkdirSync(issuer, { recursive: true }); mkdirSync(target, { recursive: true });
    // A regular file in place of the metadata directory deterministically fails even as root.
    mkdirSync(join(target, 'secrets-lease'), { recursive: true });
    writeFileSync(join(target, 'secrets-lease', 'meta'), 'blocked');
    const events: unknown[] = [];
    const result = await issueStaticLease({ id: 'cred:openrouter.api_key', to: target }, {
      configDir: () => issuer, knownConfigRoots: () => [root], readSourceValue: async () => canary,
      log: (_category, event, data) => { events.push({ event, data }); },
    });
    expect(result).toMatchObject({ ok: false, reason: 'write-failed' });
    expect(readStaticLeaseRecords(issuer)).toHaveLength(0);
    expect(JSON.stringify([result, events])).not.toContain(canary);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config-dir copy read failure fails closed without leaking the value or falling back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-copy-read-'));
  const canary = 'synthetic-canary-not-a-real-credential';
  try {
    const issuer = join(root, 'issuer'); const target = join(root, 'home', '.elanous');
    mkdirSync(issuer, { recursive: true }); mkdirSync(target, { recursive: true });
    const result = await issueStaticLease({ id: 'cred:openrouter.api_key', to: target }, {
      configDir: () => issuer, knownConfigRoots: () => [root], readSourceValue: async () => canary, log: () => {},
    });
    expect(result.ok).toBe(true);
    const copy = staticLeaseCopyPath(target, 'openrouter_api_key');
    const events: unknown[] = [];
    let error: unknown;
    try {
      resolveStaticLeaseCopy('openrouter_api_key', {
        roots: [target], cacheFilePath: join(root, 'fallback'),
        readFile: (path) => { if (path === copy) throw new Error(canary); return readFileSync(path, 'utf8'); },
        log: (_category, event, data) => { events.push({ event, data }); },
      });
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect((error as { reason?: string }).reason).toBe('invalid');
    expect(String(error) + JSON.stringify(events)).not.toContain(canary);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('empty source key is refused without producing a copy or leaking logs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-empty-key-'));
  try {
    const target = join(root, 'home', '.elanous');
    mkdirSync(target, { recursive: true });
    const events: unknown[] = [];
    const result = await issueStaticLease({ id: 'cred:kis.app_key', to: target }, {
      configDir: () => join(root, 'issuer'), knownConfigRoots: () => [root],
      readSourceValue: async () => '', log: (_category, event, data) => events.push({ event, data }),
    });
    expect(result).toMatchObject({ ok: false, reason: 'source-missing' });
    expect(() => readFileSync(staticLeaseCopyPath(target, 'kis_app_key'), 'utf8')).toThrow();
    expect(JSON.stringify([result, events])).not.toContain('synthetic-canary-not-a-real-credential');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('TTL remains enforced by a restarted consumer without environment fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-restart-'));
  try {
    const home = join(root, 'home'); const issuer = join(root, 'issuer'); const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true }); mkdirSync(issuer, { recursive: true });
    const now = Date.now();
    const lease = await issueStaticLease({ id: 'cred:kis.app_key', to: target, ttlMs: 60000 }, {
      configDir: () => issuer, knownConfigRoots: () => [home], now: () => now,
      readSourceValue: async () => 'synthetic-restart-canary', log: () => {},
    });
    expect(lease.ok).toBe(true);
    if (!lease.ok) return;
    expect(lease.record.envName).toBe('KIS_APP_KEY');
    const modulePath = fileURLToPath(new URL('./static-lease-consumer.ts', import.meta.url));
    const script = `import { resolveStaticLeaseCopy } from ${JSON.stringify(modulePath)}; try { const x = resolveStaticLeaseCopy('kis_app_key', {roots: [process.env.TARGET], cacheFilePath: process.env.TARGET + '/legacy', now: () => Number(process.env.CLOCK), log: () => {}}); console.log(x ? 'live' : 'missing'); } catch (e) { console.log(e.reason); }`;
    const run = async (clock: number) => {
      const p = Bun.spawn([process.execPath, '-e', script], { env: { PATH: process.env.PATH, HOME: home, TARGET: target, CLOCK: String(clock), KIS_APP_KEY: 'synthetic-env-fallback' }, stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect(code).toBe(0); expect(out + err).not.toContain('synthetic-restart-canary'); expect(out + err).not.toContain('synthetic-env-fallback'); return out.trim();
    };
    expect(await run(now + 1000)).toBe('live');
    expect(await run(now + 60001)).toBe('expired');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('fresh HOME CLI supplies allowlisted cred slot with requested TTL and no value output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-cred-'));
  try {
    const home = join(root, 'home'); const issuer = join(root, 'issuer'); const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true }); mkdirSync(issuer, { recursive: true });
    writeFileSync(join(issuer, SUPPLY_POLICY_FILE), JSON.stringify({ version: 1, allow: [{ item: 'cred:kis.app_key', targets: ['config-dir'] }] }), { mode: 0o600 });
    const before = Date.now();
    const p = Bun.spawn([process.execPath, fileURLToPath(new URL('./supply-fresh-home-cli-fixture.ts', import.meta.url)), 'supply', 'cred:kis.app_key', '--to', target, '--ttl', '2m', '--json'], {
      env: { PATH: process.env.PATH, HOME: home, FIXTURE_HOME: home, FIXTURE_ISSUER: issuer }, stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const receipt = JSON.parse(out);
    expect(code).toBe(0); expect(receipt.ok).toBe(true); expect(receipt.expiresAt).toBeGreaterThanOrEqual(before + 120000);
    expect(receipt.expiresAt).toBeLessThanOrEqual(Date.now() + 120000);
    const { readStaticLeaseRecords } = await import('./static-lease.js');
    const records = readStaticLeaseRecords(issuer);
    expect(records).toHaveLength(1); expect(records[0]).toMatchObject({ envName: 'KIS_APP_KEY', ttlMs: 120000 });
    expect(readFileSync(staticLeaseCopyPath(target, 'kis_app_key'), 'utf8').trim()).toBe('synthetic-canary-not-a-real-credential');
    expect(out + err + JSON.stringify(records)).not.toContain('synthetic-canary-not-a-real-credential');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI refuses malformed, unlisted and outside-root requests without exposing values', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-supply-deny-'));
  try {
    const home = join(root, 'home');
    const issuer = join(root, 'issuer');
    const target = join(home, '.elanous');
    mkdirSync(target, { recursive: true });
    mkdirSync(issuer, { recursive: true });
    writeFileSync(join(issuer, SUPPLY_POLICY_FILE), JSON.stringify({ version: 1, allow: [{ item: 'cred:openrouter.api_key', targets: ['config-dir'] }] }), { mode: 0o600 });
    for (const [item, to, reason] of [
      ['cred:', target, 'invalid-item'],
      ['cred:other.api_key', target, 'item-not-allowed'],
      ['cred:openrouter.api_key', join(root, 'outside'), 'delegate-refused'],
    ]) {
      const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./supply-fresh-home-cli-fixture.ts', import.meta.url)), 'supply', item, '--to', to, '--json'], {
        env: { ...process.env, HOME: home, FIXTURE_HOME: home, FIXTURE_ISSUER: issuer }, stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect(code).toBe(1);
      const result = JSON.parse(stdout);
      expect(result).toMatchObject({ ok: false, reason });
      if (reason === 'delegate-refused') expect(result.detail).toContain('config-dir-outside-roots');
      expect(stdout + stderr + JSON.stringify(readSupplyLedger(issuer))).not.toContain('synthetic-canary-not-a-real-credential');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing target and empty source fail closed without printing the canary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-fail-'));
  try {
    const issuer = join(root, 'issuer'); const home = join(root, 'home'); const target = join(home, 'target');
    mkdirSync(issuer); mkdirSync(home);
    const logs: unknown[] = [];
    const deps = { configDir: () => issuer, knownConfigRoots: () => [home], readSourceValue: async () => '', log: (_c: string, e: string, d: unknown) => { logs.push({ e, d }); } };
    const missing = await issueStaticLease({ id: 'cred:openrouter.api_key', to: target }, deps);
    expect(missing).toMatchObject({ ok: false, reason: 'config-dir-missing' });
    mkdirSync(target);
    const empty = await issueStaticLease({ id: 'cred:openrouter.api_key', to: target }, deps);
    expect(empty).toMatchObject({ ok: false, reason: 'source-missing' });
    expect(readStaticLeaseRecords(issuer)).toHaveLength(0);
    expect(JSON.stringify([missing, empty, logs])).not.toContain('synthetic-canary-not-a-real-credential');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent same slot retains coherent last copy and metadata; restart enforces TTL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fresh-home-race-'));
  try {
    const issuer = join(root, 'issuer'); const target = join(root, 'target');
    mkdirSync(issuer); mkdirSync(target);
    const canary = 'synthetic-canary-not-a-real-credential';
    const now = Date.now();
    const deps = { configDir: () => issuer, knownConfigRoots: () => [root], now: () => now, readSourceValue: async () => canary, log: () => {} };
    const results = await Promise.all(Array.from({ length: 8 }, () => issueStaticLease({ id: 'cred:openrouter.api_key', to: target, ttlMs: 60_000 }, deps)));
    expect(results.every((r) => r.ok)).toBe(true);
    const copy = staticLeaseCopyPath(target, 'openrouter_api_key');
    const meta = JSON.parse(readFileSync(join(target, 'secrets-lease/meta/openrouter_api_key.json'), 'utf8'));
    expect(results.some((r) => r.ok && r.record.leaseId === meta.leaseId)).toBe(true);
    expect(readFileSync(copy, 'utf8').trim()).toBe(canary);
    expect(resolveStaticLeaseCopy('openrouter_api_key', { roots: [target], cacheFilePath: copy, now: () => now + 1 })?.value).toBe(canary);
    const script = `import { resolveStaticLeaseCopy } from './src/secret/static-lease-consumer.ts'; try { resolveStaticLeaseCopy('openrouter_api_key', { roots: [process.env.TARGET!], cacheFilePath: process.env.COPY!, now: () => Number(process.env.NOW) }); process.exit(3); } catch (e) { if ((e as any).reason !== 'expired') process.exit(4); }`;
    const child = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { ...process.env, TARGET: target, COPY: copy, NOW: String(now + 60_001) }, encoding: 'utf8' });
    expect(child.status).toBe(0);
    expect(child.stdout + child.stderr + JSON.stringify(results) + JSON.stringify(readStaticLeaseRecords(issuer)) + JSON.stringify(meta)).not.toContain(canary);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
