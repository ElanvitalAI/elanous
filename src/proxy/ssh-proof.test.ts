import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { receiveProxySshCall, revokeProxySshGrant, signProxySshCall } from './ssh-proof.js';
import { defaultProcLookup, readProxyGrant, revokeProxyGrant, writeProxyGrant } from './proxy-identity.js';

test('receiver rejects previously accepted SSH proofs after remote grant revocation', () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-inflight-revoke-'));
  try {
    const sender = join(root, 'sender');
    const receiver = join(root, 'receiver');
    const senderDir = join(sender, 'proxy');
    mkdirSync(senderDir, { recursive: true });
    mkdirSync(receiver, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(senderDir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(receiver, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const runtime = defaultProcLookup()(process.pid);
    expect(runtime).toBeDefined();
    const now = Date.now();
    writeProxyGrant(sender, runtime!, now);
    const grantId = readProxyGrant(sender).grant!.grantId;
    const args = ['land', 'unhold', '987654321'];
    const token = signProxySshCall(senderDir, args, now, grantId);
    const accepted = receiveProxySshCall(receiver, token, args, now + 1);
    expect(accepted?.grantId).toBe(grantId);
    revokeProxyGrant(sender);
    // Sender-side revocation alone cannot reach the receiver.
    expect(receiveProxySshCall(receiver, token, args, now + 2, accepted?.id)?.grantId).toBe(grantId);
    // The authenticated remote revoke persists at the receiver and invalidates that proof immediately.
    revokeProxySshGrant(receiver, grantId, now + 3);
    expect(receiveProxySshCall(receiver, token, args, now + 4, accepted?.id)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent SSH proof acceptance linearizes after grant revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proxy-revoke-race-'));
  let db: Database | undefined;
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(dir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const grantId = 'race-grant';
    const args = ['proxy', 'status'];
    const now = Date.now();
    const token = signProxySshCall(dir, args, now, grantId);
    const started = join(dir, 'receiver-started');
    db = new Database(join(dir, 'ssh-replay.sqlite'));
    db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE revoked_grants (grant_id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL); CREATE TABLE used (id TEXT PRIMARY KEY, expires INTEGER NOT NULL); BEGIN IMMEDIATE');
    // Receiver child through simCli's explicit child-process mode: it signals start, then blocks
    // inside receiveProxySshCall's BEGIN IMMEDIATE on the write lock this test holds below.
    const receiver = join(dir, 'receiver.ts');
    const proofModule = new URL('./ssh-proof.ts', import.meta.url).pathname;
    writeFileSync(receiver, `import { writeFileSync } from 'node:fs';\nimport { receiveProxySshCall } from ${JSON.stringify(proofModule)};\nwriteFileSync(process.env.TEST_STARTED!, '1');\nconst accepted = receiveProxySshCall(process.env.TEST_DIR!, process.env.TEST_TOKEN!, JSON.parse(process.env.TEST_ARGS!), Number(process.env.TEST_NOW));\nconsole.log(accepted === null ? 'rejected' : 'accepted');\n`);
    const child = simCli(args, {
      mode: 'spawn', entrypoint: receiver, injectTestFlag: false, allowPaths: [['proxy', 'status']],
      stateRoot: dir, cwd: process.cwd(), timeoutMs: 15_000,
      env: { TEST_STARTED: started, TEST_DIR: dir, TEST_TOKEN: token, TEST_ARGS: JSON.stringify(args), TEST_NOW: String(now) },
    });
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try { readFileSync(started); break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 10)); }
    }
    expect(() => readFileSync(started)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    db.query('INSERT INTO revoked_grants (grant_id, revoked_at) VALUES (?, ?)').run(grantId, now + 1);
    db.exec('COMMIT');
    db.close();
    db = undefined;
    const out = await child;
    expect(out.exitCode).toBe(0);
    expect(out.stderr).toBe('');
    expect(out.stdout.trim()).toBe('rejected');
  } finally {
    if (db) { try { db.exec('ROLLBACK'); } catch {} db.close(); }
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test('an SSH proxy proof authorizes one exact HQ invocation until expiry or key revocation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proxy-ssh-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const verifyKey = join(dir, 'ssh-verify.pem');
    writeFileSync(verifyKey, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const args = ['proxy', 'status', 'CLAUDE-OP', '--json'];
    const issued = 1_000_000;
    expect(() => signProxySshCall(dir, args, issued, '')).toThrow('Invalid SSH proxy grant id');
    const token = signProxySshCall(dir, args, issued, 'test-grant');
    expect(receiveProxySshCall(dir, 'CLAUDE-OP', args, 1_000_100)).toBeNull();
    expect(receiveProxySshCall(dir, token, ['proxy', 'revoke'], 1_000_100)).toBeNull();
    expect(receiveProxySshCall(dir, token.slice(0, -4), args, 1_000_100)).toBeNull();
    expect(receiveProxySshCall(dir, token, args, 1_030_000)).toBeNull();
    const accepted = receiveProxySshCall(dir, token, args, 1_000_100);
    expect(accepted?.expires).toBe(1_030_000);
    expect(receiveProxySshCall(dir, token, args, 1_000_100)).toBeNull();
    expect(receiveProxySshCall(dir, token, args, 1_000_101, accepted?.id)?.issued).toBe(1_000_000);
    unlinkSync(verifyKey);
    expect(receiveProxySshCall(dir, token, args, 1_000_102, accepted?.id)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('accepting a new proof purges expired replay records but keeps unexpired records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proxy-replay-expiry-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(dir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const args = ['proxy', 'status'];
    const old = signProxySshCall(dir, args, 1_000_000, 'test-grant');
    const live = signProxySshCall(dir, args, 1_000_010, 'test-grant');
    const oldProof = receiveProxySshCall(dir, old, args, 1_000_000)!;
    const liveProof = receiveProxySshCall(dir, live, args, 1_000_010)!;
    expect(receiveProxySshCall(dir, old, args, oldProof.expires)).toBeNull();
    const fresh = signProxySshCall(dir, args, oldProof.expires, 'test-grant');
    expect(receiveProxySshCall(dir, fresh, args, oldProof.expires)).not.toBeNull();
    const db = new Database(join(dir, 'ssh-replay.sqlite'), { readonly: true });
    try {
      const ids = (db.query('SELECT id FROM used').all() as { id: string }[]).map((row) => row.id);
      expect(ids).not.toContain(oldProof.id);
      expect(ids).toContain(liveProof.id);
    } finally { db.close(); }
    expect(receiveProxySshCall(dir, live, args, oldProof.expires)).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Opt in only for the isolated process-tree check; never touches production proxy keys or state.
(process.env.ELANOUS_TEST_LOCAL_SSH === '1' ? test : test.skip)('simulated CLI child authenticates across process trees and audits isolated authority', async () => {
  const home = mkdtempSync(join(tmpdir(), 'proxy-real-ssh-'));
  try {
    const dir = join(home, '.elanous', 'proxy');
    mkdirSync(dir, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(dir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const args = ['proxy', 'status', 'CLAUDE-OP'];
    const script = join(home, 'remote.ts');
    const verifier = new URL('./proxy-identity.ts', import.meta.url).pathname;
    writeFileSync(script, `
      import { mock } from 'bun:test';
      import { userInfo } from 'node:os';
      const identity = userInfo();
      mock.module('node:os', () => ({ userInfo: () => ({ ...identity, homedir: ${JSON.stringify(home)} }) }));
      const { proxyAuthority } = await import(${JSON.stringify(verifier)});
      const result = proxyAuthority({ op: 'els-close-unowned', stateRoot: ${JSON.stringify(join(home, '.elanous'))}, notify: () => {}, log: () => {} });
      console.log(JSON.stringify(result));
    `);
    // Use simCli's explicit child-process mode rather than a test-owned direct spawn.
    const run = async (token: string) => {
      const out = await simCli(args, {
        mode: 'spawn', entrypoint: script, injectTestFlag: false, allowPaths: [['proxy', 'status']],
        stateRoot: join(home, '.elanous'), cwd: home,
        env: { PATH: `${home}:/usr/bin:/bin`, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous'),
          ELANOUS_CONFIG_DIR: join(home, '.elanous'), ELANOUS_TEST: '1', ELANOUS_PROXY_SSH_PROOF: token },
      });
      expect(out.exitCode).toBe(0);
      return JSON.parse(out.stdout.toString().trim());
    };
    const token = signProxySshCall(dir, args, Date.now(), 'test-grant');
    expect((await run(token)).ok).toBe(true);
    expect((await run(token)).ok).toBe(false);
    const auditFile = join(home, '.elanous', 'proxy', 'audit.jsonl');
    const rowsBeforeExpiry = readFileSync(auditFile, 'utf8').trim().split('\n').length;
    expect((await run(signProxySshCall(dir, args, Date.now() - 60_000, 'test-grant'))).ok).toBe(false);
    const expiryRows = readFileSync(auditFile, 'utf8').trim().split('\n').slice(rowsBeforeExpiry).map((line) => JSON.parse(line));
    expect(expiryRows).toHaveLength(1);
    expect(expiryRows[0]).toMatchObject({ event: 'refused', principal: 'CLAUDE-OP', op: 'els-close-unowned', reason: 'not-descendant' });
    const revoked = signProxySshCall(dir, args, Date.now(), 'test-grant');
    unlinkSync(join(dir, 'ssh-verify.pem'));
    expect((await run(revoked)).ok).toBe(false);
    const audit = readFileSync(join(home, '.elanous', 'proxy', 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"event":"action"');
    expect(audit).toContain('"event":"refused"');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the HQ process verifier accepts a signed SSH call without a local Claude ancestor', async () => {
  const home = mkdtempSync(join(tmpdir(), 'proxy-ssh-verifier-'));
  try {
    const dir = join(home, '.elanous', 'proxy');
    mkdirSync(dir, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    writeFileSync(join(dir, 'ssh-verify.pem'), publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const args = ['proxy', 'status', 'CLAUDE-OP'];
    const script = join(home, 'verify.ts');
    const verifier = new URL('./proxy-identity.ts', import.meta.url).pathname;
    writeFileSync(script, `
      import { mock } from 'bun:test';
      import { userInfo } from 'node:os';
      const identity = userInfo();
      mock.module('node:os', () => ({ userInfo: () => ({ ...identity, homedir: ${JSON.stringify(home)} }) }));
      const { verifyProxyCaller } = await import(${JSON.stringify(verifier)});
      const result = verifyProxyCaller({ stateRoot: ${JSON.stringify(join(home, '.elanous'))} });
      console.log(result.ok ? result.grant.grantedVia : result.reason);
    `);
    const run = (token: string) => simCli(args, {
      mode: 'spawn', entrypoint: script, injectTestFlag: false, allowPaths: [['proxy', 'status']],
      stateRoot: join(home, '.elanous'), env: { ...process.env, ELANOUS_PROXY_SSH_PROOF: token },
    });
    const token = signProxySshCall(dir, args, Date.now(), 'test-grant');
    const first = await run(token);
    expect(first.exitCode).toBe(0);
    expect(first.stdout.toString().trim()).toBe('ssh');
    expect((await run(token)).stdout.toString().trim()).toBe('not-descendant');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// This runs the actual CLI entrypoint through simCli; the mocked-SSH boundary test covers transport.
test('real CLI receives SSH proof and rejects replay, altered argv, expiry and key removal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'proxy-real-cli-'));
  try {
    const dir = join(home, '.elanous', 'proxy');
    mkdirSync(dir, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const verifyKey = join(dir, 'ssh-verify.pem');
    writeFileSync(verifyKey, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).pathname;
    const bootstrap = join(home, 'bootstrap.ts');
    writeFileSync(bootstrap, `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      const identity = os.userInfo();
      mock.module('node:os', () => ({ ...os, userInfo: () => ({ ...identity, homedir: ${JSON.stringify(home)} }) }));
      await import(${JSON.stringify(entry)});
    `);
    const args = ['proxy', 'status', 'CLAUDE-OP', '--json'];
    const runRaw = async (token: string, remoteArgs: string[]) => {
      const child = await simCli(remoteArgs, {
        mode: 'spawn', entrypoint: bootstrap, injectTestFlag: false,
        allowPaths: [['proxy', 'status'], ['proxy', 'ssh-revoke']],
        stateRoot: join(home, '.elanous'), cwd: home,
        env: { PATH: `${home}:/usr/bin:/bin`, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous'),
          ELANOUS_CONFIG_DIR: join(home, '.elanous'), ELANOUS_TEST: '1', ELANOUS_PROXY_SSH_PROOF: token },
      });
      return { status: child.exitCode, output: child.stdout.toString().trim() };
    };
    const run = async (token: string, remoteArgs = args) => {
      const child = await runRaw(token, remoteArgs);
      expect(child.status).toBe(0);
      return JSON.parse(child.output);
    };
    const token = signProxySshCall(dir, args, Date.now(), 'test-grant');
    expect((await run(token)).thisProcess).toBe('proxy');
    const revokeArgs = ['proxy', 'ssh-revoke', 'test-grant'];
    const revoke = await runRaw(signProxySshCall(dir, revokeArgs, Date.now(), 'test-grant'), revokeArgs);
    expect(revoke.status).toBe(0);
    expect(revoke.output).toContain('revoked remote SSH grant test-grant');
    const revokeAudit = readFileSync(join(home, '.elanous', 'proxy', 'audit.jsonl'), 'utf8');
    const revokeRows = revokeAudit.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    expect(revokeRows).toHaveLength(1);
    expect(revokeRows[0]).toMatchObject({ event: 'revoke', principal: 'CLAUDE-OP', grantId: 'test-grant', op: 'ssh-revoke', result: 'revoked' });
    expect((await run(signProxySshCall(dir, args, Date.now(), 'test-grant'))).thisProcess).not.toBe('proxy');
    expect((await run(token)).thisProcess).not.toBe('proxy');
    expect((await run(signProxySshCall(dir, ['proxy', 'status'], Date.now(), 'test-grant'))).thisProcess).not.toBe('proxy');
    expect((await run(signProxySshCall(dir, args, Date.now() - 60_000, 'test-grant'))).thisProcess).not.toBe('proxy');
    const revoked = signProxySshCall(dir, args, Date.now(), 'test-grant');
    unlinkSync(verifyKey);
    expect((await run(revoked)).thisProcess).not.toBe('proxy');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
