// CONFIG-CAS-DOOR — compare-and-set of one dotted key under the shared `<config>.lock`. Literal expectations.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { casUserConfigPath, deepEqual } from './cas.js';
import { imageLedgerPath, readImageLedger } from '../images/image-ledger.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { spawn } from 'node:child_process';
import { acquireLockSync } from '../storage/file-lock.js';

const SPEC = 'pool-msb1@msb1:3#k3d-elanous-registry:5050';
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-cas-'));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({ harness: { podPool: SPEC, imageCommit: 'abc' }, llm: { provider: 'x' }, onboarding: { done: true } }, null, 2));
  return { dir, path, read: () => JSON.parse(readFileSync(path, 'utf8')) as { harness: { podPool: string; imageCommit: string }; llm: unknown } };
};

describe('CONFIG-CAS-DOOR', () => {
  test('config set --expect records only the successful image pin in the ledger', async () => {
    const c = fresh();
    const pin = 'abcdef1234567890';
    const set = (value: string) => simCli([
      '--config-dir', c.dir, 'config', 'set', 'harness.imageCommit', value, '--expect', 'abc',
    ], { mode: 'spawn', stateRoot: c.dir, allowPaths: [['config', 'set']], env: { HOME: c.dir } });
    try {
      const result = await set(pin);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(c.read().harness.imageCommit).toBe(pin);
      const ledger = imageLedgerPath(c.dir);
      expect(readImageLedger(ledger).events).toEqual([expect.objectContaining({
        tag: 'abcdef123456', commit: pin, role: 'baseline', keep: 'pin', origin: expect.objectContaining({ reason: 'config-set' }),
      })]);
      const afterSuccess = readFileSync(ledger, 'utf8');
      expect((await set('fedcba654321')).exitCode).toBe(1);
      expect(readFileSync(ledger, 'utf8')).toBe(afterSuccess);
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  }, 65_000);
  test('the expected value → written · the rest of the file kept', () => {
    const c = fresh();
    try {
      const r = casUserConfigPath({ path: c.path, key: 'harness.podPool', expected: SPEC, next: 'pool-msb1@msb1:0#k3d-elanous-registry:5050' });
      expect(r.ok).toBe(true);
      expect(c.read().harness).toEqual({ podPool: 'pool-msb1@msb1:0#k3d-elanous-registry:5050', imageCommit: 'abc' });
      expect(c.read().llm).toEqual({ provider: 'x' });
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
  test('not the expected value → nothing written · the current value returned', () => {
    const c = fresh();
    try {
      const r = casUserConfigPath({ path: c.path, key: 'harness.podPool', expected: 'other', next: 'X' });
      expect(r).toMatchObject({ ok: false, current: SPEC });
      expect(c.read().harness.podPool).toBe(SPEC);
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
  test('a writer that lands just before we hold the lock → the fresh in-lock read refuses (never overwrites it)', () => {
    const c = fresh();
    try {
      const lock = <T,>(fn: () => T): T => { const j = JSON.parse(readFileSync(c.path, 'utf8')); j.harness.podPool = 'by-another-writer'; writeFileSync(c.path, JSON.stringify(j)); return fn(); };
      const r = casUserConfigPath({ path: c.path, key: 'harness.podPool', expected: SPEC, next: 'X', lock });
      expect(r).toMatchObject({ ok: false, current: 'by-another-writer' });
      expect(c.read().harness.podPool).toBe('by-another-writer');
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
  test('r1 ⑤ real contention: the real whole-file writer (saveUserConfig, another process) blocks on the lock CAS holds, and a CAS that waits on the writer reads its fresh value and refuses', async () => {
    const c = fresh();
    const repo = join(import.meta.dir, '..', '..');
    const writer = (value: string) => spawn(process.execPath, ['-e', `const u = await import(${JSON.stringify(join(repo, 'src', 'user-config.ts'))}); const cfg = u.getUserConfig(); cfg.harness = { ...(cfg.harness ?? {}), podPool: ${JSON.stringify(value)} }; u.saveUserConfig(cfg, ${JSON.stringify(c.path)});`],
      { env: { ...process.env, ELANOUS_STATE_DIR: c.dir }, stdio: 'ignore' });
    const exited = (p: ReturnType<typeof spawn>) => new Promise<number | null>(res => p.on('exit', code => res(code)));
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    try {
      // ① we hold the shared lock (exactly what casUserConfigPath takes) → the real writer must wait for it
      const release = acquireLockSync(`${c.path}.lock`);
      const w1 = writer('by-writer-1');
      await sleep(1500);
      expect(c.read().harness.podPool).toBe(SPEC);            // the writer could not write while the lock was held
      release();
      expect(await exited(w1)).toBe(0);
      expect(c.read().harness.podPool).toBe('by-writer-1');   // it wrote right after the release
      // ② a CAS whose expectation was read before that write refuses — the in-lock read sees the writer's value
      const r = casUserConfigPath({ path: c.path, key: 'harness.podPool', expected: SPEC, next: 'X' });
      expect(r).toMatchObject({ ok: false, current: 'by-writer-1' });
      expect(c.read().harness.podPool).toBe('by-writer-1');
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  }, 30_000);
  test('r1 ④ deepEqual: key order never matters · an absent key ≠ null · arrays by position', () => {
    expect(deepEqual({ a: 1, b: { c: 2, d: [1, 2] } }, { b: { d: [1, 2], c: 2 }, a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(deepEqual(undefined, null)).toBe(false);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    const c = fresh();
    try {
      writeFileSync(c.path, JSON.stringify({ harness: { podPool: { b: 2, a: 1 } } }));
      expect(casUserConfigPath({ path: c.path, key: 'harness.podPool', expected: { a: 1, b: 2 }, next: 'Y' }).ok).toBe(true);   // reordered keys = equal
      expect(casUserConfigPath({ path: c.path, key: 'harness.missing', expected: null, next: 'Z' }).ok).toBe(false);          // absent ≠ null
      expect(casUserConfigPath({ path: c.path, key: 'harness.missing', expected: undefined, next: 'Z' }).ok).toBe(true);       // absent = absent
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
  test('a missing file · a prototype key → nothing written', () => {
    const c = fresh();
    try {
      expect(casUserConfigPath({ path: join(c.dir, 'nope.json'), key: 'a', expected: null, next: 1 })).toMatchObject({ ok: false, wrote: false });
      expect(casUserConfigPath({ path: c.path, key: '__proto__.x', expected: null, next: 1 })).toMatchObject({ ok: false, wrote: false });
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
  test('rename succeeds but directory fsync fails → wrote=true, ok=false, reports "written but not finalized"', () => {
    const c = fresh();
    try {
      const next = 'pool-msb1@msb1:0#k3d-elanous-registry:5050';
      const r = casUserConfigPath({
        path: c.path,
        key: 'harness.podPool',
        expected: SPEC,
        next,
        fsyncDir: () => { throw new Error('EIO: dir fsync failed'); },
      });
      expect(r.ok).toBe(false);
      expect(r.wrote).toBe(true);
      expect(r.current).toBe(next);
      expect(r.line).toContain('written but not finalized');
      expect(r.line).not.toContain('nothing written');
      expect(c.read().harness.podPool).toBe(next);
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  });
});
