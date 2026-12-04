import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runAuthCommand, simWorldScenarios } from './ops-auth-test-isolation.js';
import type { SimWorldScenarioContext } from '../types.js';

function fixture(root: string) {
  mkdirSync(join(root, 'home'), { recursive: true });
  const preload = join(root, 'fake-codex.ts');
  const appServer = resolve(import.meta.dir, '../../../acp/codex-app-server-client.ts');
  writeFileSync(preload, `import { mock } from 'bun:test';\nconst real = await import(${JSON.stringify(appServer)});\nmock.module(${JSON.stringify(appServer)}, () => ({ ...real, spawnCodexAppServer: () => ({ child: { kill() {} }, client: { request: async () => ({ rateLimits: {} }), close() {} } }) }));\nconsole.error('SIM_AUTH_CLI_PRELOAD_READY');\n`);
  return preload;
}

test('actual usage and setup report their observed status and diagnostic', () => {
  const root = mkdtempSync('/tmp/ops-auth-cli-');
  try {
    const preload = fixture(root);
    for (const command of ['usage', 'setup'] as const) {
      const result = runAuthCommand(root, join(root, 'missing'), command, preload);
      expect(result.output).toContain(command === 'usage' ? 'provider   codex' : 'Setup: external command check');
      expect(result.exit).toBe(0);
      expect(result.red).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);

const prootAvailable = spawnSync('proot', ['--version'], { stdio: 'ignore' }).status === 0;

test('scene checks fake production credentials and unsafe homes without skipping', async () => {
  const root = mkdtempSync('/tmp/ops-auth-scene-');
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    let outcome: Awaited<ReturnType<(typeof simWorldScenarios)[number]['run']>> | undefined;
    let infrastructureError: unknown;
    try { outcome = await simWorldScenarios[0]!.run(ctx); } catch (error) { infrastructureError = error; }
    const expected = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect/ops/ops-auth-test-isolation.json'), 'utf8'));
    expect(expected.entries['ops/OPS-AUTH-TEST-ISOLATION'].expect).toBe('red');
    expect(expected.entries['ops/OPS-AUTH-TEST-ISOLATION'].redReason).toBe('usage tmp-child exit=0 red=false; setup tmp-child exit=0 red=false; usage missing exit=0 red=false; setup missing exit=0 red=false; usage tmp exit=0 red=false; setup tmp exit=0 red=false');
    if (prootAvailable) {
      expect(infrastructureError).toBeUndefined();
      expect(outcome?.ok).toBe(false);
      expect(outcome && !outcome.ok ? outcome.reason : null).toBe(expected.entries['ops/OPS-AUTH-TEST-ISOLATION'].redReason);
    } else {
      expect(String(infrastructureError)).toContain('CLI infrastructure failure');
      expect(outcome).toBeUndefined();
    }
    expect(readFileSync(resolve(import.meta.dir, '../../worlds/packs/ops/ops-auth-test-isolation.yaml'), 'utf8')).toContain('module: src/ux-sim/sim-world/ops/ops-auth-test-isolation.ts');
    expect(events[0]).toEqual({ kind: 'auth-isolation.normal', data: { exit: 0, mirror: 'mirror=written', productionPreserved: true } });
    expect(events[1]).toEqual({ kind: 'auth-isolation.symlink', data: { exit: 1, result: 'rejected', productionPreserved: true } });
    expect(events[2]).toEqual({ kind: 'auth-isolation.file-symlink', data: { exit: 1, result: 'rejected', productionPreserved: true } });
    const commands = events.filter(event => event.kind === 'auth-isolation.command');
    expect(commands.map(({ data }) => [data.command, data.home, data.exit, data.red])).toEqual([
      ['usage', 'tmp-child', 0, false], ['setup', 'tmp-child', 0, false],
      ['usage', 'missing', 0, false], ['setup', 'missing', 0, false],
      ...(prootAvailable ? [['usage', 'tmp', 0, false], ['setup', 'tmp', 0, false]] : []),
    ]);
    for (const { data } of commands) {
      expect(data.output).toContain(data.command === 'usage' ? 'provider   codex' : 'Setup: external command check');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);

test('a preservation failure does not hide the unsafe home checks', async () => {
  const root = mkdtempSync('/tmp/ops-auth-independent-');
  const commands: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: Record<string, unknown>) => {
      if (kind === 'auth-isolation.normal') writeFileSync(join(root, 'home', '.codex', 'auth.json'), 'corrupted fixture\n');
      if (kind === 'auth-isolation.command') commands.push(`${data.command}:${data.home}`);
    } } } as unknown as SimWorldScenarioContext;
    let outcome: Awaited<ReturnType<(typeof simWorldScenarios)[number]['run']>> | undefined;
    let infrastructureError: unknown;
    try { outcome = await simWorldScenarios[0]!.run(ctx); } catch (error) { infrastructureError = error; }
    expect(commands).toEqual([
      'usage:tmp-child', 'setup:tmp-child', 'usage:missing', 'setup:missing',
      ...(prootAvailable ? ['usage:tmp', 'setup:tmp'] : []),
    ]);
    if (prootAvailable) {
      expect(outcome?.ok).toBe(false);
      expect(outcome && !outcome.ok ? outcome.diff : '').toContain('symlink write must be rejected without changing production auth');
    } else {
      expect(String(infrastructureError)).toContain('CLI infrastructure failure');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);

test('infrastructure errors are not product failures', () => {
  const root = mkdtempSync('/tmp/ops-auth-infra-');
  try {
    const preload = fixture(root);
    expect(() => runAuthCommand(root, join(root, 'missing'), 'usage', join(root, 'absent.ts'))).toThrow('CLI infrastructure failure');
    expect(() => runAuthCommand(root, '/tmp', 'usage', preload)).toThrow('literal /tmp requires filesystem isolation');
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = '';
      expect(() => runAuthCommand(root, '/tmp', 'usage', preload, true)).toThrow('CLI infrastructure failure');
    } finally { process.env.PATH = originalPath; }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
