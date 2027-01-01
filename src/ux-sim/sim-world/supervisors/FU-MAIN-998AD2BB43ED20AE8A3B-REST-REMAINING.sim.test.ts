import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { runOtpTest } from './FU-MAIN-998AD2BB43ED20AE8A3B-REST-REMAINING.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('OTP recovery scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'otp-recovery-world-'));
  const id = 'FU-MAIN-998AD2BB43ED20AE8A3B-REST-REMAINING';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 2, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, `expect/supervisors/${id}.json`), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180000);

test('landing repair proof runs on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'otp-landing-world-'));
  const id = 'GOAL-LAND-REPAIR-63794-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 2, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, `expect/supervisors/${id}.json`), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180000);

test('OTP subprocess permits a slow test without accepting a failing test', () => {
  const root = mkdtempSync(join(tmpdir(), 'otp-timeout-'));
  try {
    const fixture = join(root, 'slow.test.ts');
    writeFileSync(fixture, "import { test } from 'bun:test'; test('fake HTTPS login via fill_otp: vault → masked field only, before SMS and mail', async () => { await Bun.sleep(5500); });\n");
    const invoke = ((command: string, args: string[], options: object) => {
      expect(args.slice(-2)).toEqual(['--timeout', '60000']);
      return spawnSync(command, [args[0]!, fixture, ...args.slice(2)], options);
    }) as typeof spawnSync;
    const result = runOtpTest(invoke);
    expect(result.status).toBe(0);
    expect(String(result.stderr)).toContain('1 pass');
    writeFileSync(fixture, "import { test } from 'bun:test'; test('fake HTTPS login via fill_otp: vault → masked field only, before SMS and mail', () => { throw new Error('failure'); });\n");
    const failure = runOtpTest(invoke);
    expect(failure.status).not.toBe(0);
    expect(String(failure.stderr)).toContain('1 fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
