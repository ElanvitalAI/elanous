import { afterEach, describe, expect, test } from 'bun:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
import { selectLightCliRoute } from './light-entry-route.js';

// Mission TMPDIR can be under the operational ledger, where test writes are refused.
const ledgerTemp = isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir();

// The deterministic gate sets ELANOUS_CONFIG_DIR, but the CLI deliberately
// ignores it and the legacy entry prints a warning. Remove that test-runner
// marker when comparing actual fast and legacy entrypoint behavior.
const { ELANOUS_CONFIG_DIR: _ignoredGateConfigDir, ...entrypointEnv } = process.env;

describe('light CLI entry routing', () => {
  test('doctor keeps diagnostic actions on the full registry', () => {
    expect(selectLightCliRoute(['doctor', '--help'])).toBe('doctor');
    expect(selectLightCliRoute(['--test', 'doctor', '--json', 'remedy'])).toBe('doctor');
    expect(selectLightCliRoute(['doctor', 'remedy', '--symptom='])).toBe('doctor');
    for (const args of [[], ['--json'], ['--fix'], ['host', 'local'], ['pregate-runtime', '--json'], ['--out', 'remedy'], ['visit', '--help']]) {
      expect(selectLightCliRoute(['doctor', ...args])).toBeUndefined();
    }
  });

  test('routes shell suggestions through the lightweight entry for the supported contract', () => {
    expect(selectLightCliRoute(['q', 'find', 'recent', 'files'])).toBe('q');
    expect(selectLightCliRoute(['q', '--raw', '--', 'find', 'recent', 'files'])).toBe('q');
    expect(selectLightCliRoute(['q', 'find', 'recent', 'files', '--raw'])).toBe('q');
    expect(selectLightCliRoute(['shell-init', 'zsh'])).toBe('q');
    expect(selectLightCliRoute(['q', 'find', '-mtime', '1'])).toBeUndefined();
  });

  test('routes only the requested query paths', () => {
    expect(selectLightCliRoute(['msg', 'list', '--to', 'MK'])).toBe('msg-list');
    expect(selectLightCliRoute(['msg', 'ack', '17', '--to', 'MK'])).toBe('msg');
    expect(selectLightCliRoute(['msg', 'post', '--to', 'OP', '--body', 'hello'])).toBe('msg');
    expect(selectLightCliRoute(['msg', 'watch', '--to', 'OP', '--once'])).toBe('msg');
    expect(selectLightCliRoute(['decisions', 'list', '--json'])).toBe('decisions');
    expect(selectLightCliRoute(['config', 'get', 'llm.provider'])).toBe('config');
    expect(selectLightCliRoute(['config', 'get', 'llm.provider', '--reveal'])).toBeUndefined();
    expect(selectLightCliRoute(['config', 'get', 'llm.provider', '--reveal=true'])).toBeUndefined();
    expect(selectLightCliRoute(['release', 'checklist', 'status', '--version', '0.2.33'])).toBe('release');
    expect(selectLightCliRoute(['release', 'checklist', 'set', 'CELL-X', '--status', 'green'])).toBe('release-set');
    expect(selectLightCliRoute(['release', 'checklist', 'landed-but-yellow', '--version', '0.2.45', '--json'])).toBe('release-landed');
    expect(selectLightCliRoute(['release', 'checklist', 'list', '--version', '0.2.35', '--json'])).toBe('release');
    expect(selectLightCliRoute(['tasks', 'show', 'CARD-ID'])).toBe('tasks-read');
    expect(selectLightCliRoute(['tasks', 'advance', '--help'])).toBe('tasks-advance');
    expect(selectLightCliRoute(['pr', 'land', '--help'])).toBe('pr-land');
    expect(selectLightCliRoute(['--test=/tmp/isolated', 'tasks', 'advance', '--help'])).toBeUndefined();
    expect(selectLightCliRoute(['tasks', 'advance', '--help'])).toBe('tasks-advance');
    expect(selectLightCliRoute(['pr', 'land', '--help'])).toBe('pr-land');
    expect(selectLightCliRoute(['tasks', 'list', '--status', 'active'])).toBe('tasks-read');
    expect(selectLightCliRoute(['tasks', '--help'])).toBe('tasks');
    expect(selectLightCliRoute(['tasks', '-h'])).toBe('tasks');
    expect(selectLightCliRoute(['tasks', 'hand', '--help'])).toBe('tasks');
    expect(selectLightCliRoute(['pty', 'list'])).toBe('pty');
    expect(selectLightCliRoute(['side', '--help'])).toBe('side-help');
    expect(selectLightCliRoute(['side', '-h'])).toBe('side-help');
    expect(selectLightCliRoute(['side'])).toBeUndefined();
    expect(selectLightCliRoute(['side', 'widget', 'ls'])).toBe('side-widget-ls');
    expect(selectLightCliRoute(['side', 'widget', 'ls', '--help'])).toBeUndefined();
    expect(selectLightCliRoute(['side', 'widget', 'ls', 'extra'])).toBeUndefined();
    expect(selectLightCliRoute(['side', 'widget', 'add', 'files'])).toBeUndefined();
    expect(selectLightCliRoute(['side', 'ls'])).toBe('side');
    expect(selectLightCliRoute(['side', 'new', '--ws', 'w'])).toBe('side');
    expect(selectLightCliRoute(['side', 'attach'])).toBeUndefined();
    // CLI-LAZY-IMPORT — the whole work group and the git/gh gateway skip the full registry.
    expect(selectLightCliRoute(['work', 'next', '--json'])).toBe('work');
    expect(selectLightCliRoute(['work', 'who', 'CELL', '--version', '0.4.5'])).toBe('work');
    expect(selectLightCliRoute(['work', 'hq-tool', 'msg_list', '--args-b64', 'e30='])).toBe('work');
    expect(selectLightCliRoute(['work', '--help'])).toBe('work');
    expect(selectLightCliRoute(['work', '--help-all'])).toBeUndefined();
    expect(selectLightCliRoute(['--test', 'work', 'next'])).toBeUndefined();
    expect(selectLightCliRoute(['git', 'fetch', '--prune'])).toBe('gateway');
    expect(selectLightCliRoute(['git', '-C', '/tmp', 'status'])).toBe('gateway');
    expect(selectLightCliRoute(['gh', 'prs'])).toBe('gateway');
    expect(selectLightCliRoute(['--test', 'git', 'status'])).toBeUndefined();
    expect(selectLightCliRoute(['pty', 'snapshot', 'tui:1'])).toBe('pty');
    expect(selectLightCliRoute(['pty', 'text', 'tui:1', 'hello'])).toBe('pty');
    expect(selectLightCliRoute(['pty', 'state', 'tui:1'])).toBe('pty');
    expect(selectLightCliRoute(['logs', '--category', 'cli'])).toBe('logs');
    expect(selectLightCliRoute(['logs', '--json'])).toBe('logs');
    expect(selectLightCliRoute(['msg', 'list', '--remote', 'host'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '--remote=host'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '-rhost'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '-Vrhost'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '--help-all'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '--version'])).toBeUndefined();
    expect(selectLightCliRoute(['msg', 'list', '-V'])).toBeUndefined();
    expect(selectLightCliRoute(['tasks', 'list', '--name', 'probe'])).toBeUndefined();
    expect(selectLightCliRoute(['logs', 'bogus'])).toBeUndefined();
    expect(selectLightCliRoute(['logs', '--json', 'bogus'])).toBeUndefined();
  }, 20000);

  test('keeps root flags and leading options on the full CLI for hot commands', () => {
    expect(selectLightCliRoute(['--test=/tmp/isolated', 'msg', 'list', '--to', 'MK'])).toBeUndefined();
    expect(selectLightCliRoute(['--config-dir', '/tmp/config', 'pty', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--config-dir=/tmp/config', 'pty', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--test-state-dir=/tmp/state', 'msg', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--test', 'logs', '--category', 'cli'])).toBeUndefined();
    expect(selectLightCliRoute(['tasks', 'list', '--config-dir', '/tmp/config'])).toBeUndefined();
    expect(selectLightCliRoute(['pty', 'state', 'tui:1', '--state-dir', '/tmp/state'])).toBeUndefined();
    expect(selectLightCliRoute(['--config-dir', '/tmp/config', 'config', 'get', 'llm.provider'])).toBe('config');
    expect(selectLightCliRoute(['--test=/tmp/isolated', 'release', 'checklist', 'status'])).toBe('release');
    expect(selectLightCliRoute(['--test=/tmp/isolated', 'release', 'checklist', 'list'])).toBe('release');
    expect(selectLightCliRoute(['--name', 'sample', 'msg', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--remote', 'host', 'pty', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--help-all', 'msg', 'list'])).toBeUndefined();
    expect(selectLightCliRoute(['--config-dir', '--test', 'msg', 'list'])).toBeUndefined();
  }, 20000);

  test('production checklist evidence CLI passes version separately from its command runner', () => {
    const root = mkdtempSync(join(ledgerTemp, 'release-evidence-cli-'));
    tempDirs.push(root);
    const binDir = join(root, 'bin');
    mkdirSync(binDir);
    const fakeEln = join(binDir, 'eln');
    writeFileSync(fakeEln, String.raw`#!/bin/sh
if [ "$1" = gh ]; then printf '%s\n' '{"state":"MERGED","mergeCommit":{"oid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}'; exit 0; fi
if [ "$1" = --version ]; then echo "0.2.37"; exit 0; fi
exit 0
`);
    chmodSync(fakeEln, 0o755);
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: root, ELANOUS_ELN_BIN_DIR: binDir, ELANOUS_SUPPRESS_XDG_WARNING: '1', PATH: `${binDir}:${process.env.PATH ?? ''}` };
    const run = (args: string[]) => spawnSync('bun', ['bin/elanous.mjs', `--config-dir=${root}`, 'release', 'checklist', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env,
    });
    expect(selectLightCliRoute(['release', 'checklist', 'evidence', 'EVIDENCE-PROBE', '--version', '0.2.37', '--json'])).toBeUndefined();
    const add = run(['add', 'EVIDENCE-PROBE', 'evidence reader probe', '--kind', 'ops', '--version', '0.2.37', '--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts']);
    expect(add.status, `${add.stdout}\n${add.stderr}`).toBe(0);
    expect(run(['set', 'EVIDENCE-PROBE', '--evidence', 'PR #123 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa merged', '--version', '0.2.37']).status).toBe(0);
    const result = run(['evidence', 'EVIDENCE-PROBE', '--version', '0.2.37', '--json']);
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('run is not a function');
    const output = JSON.parse(result.stdout) as { version: string; id: string; stages: Array<{ id: string; state: string }> };
    expect(output).toMatchObject({ version: '0.2.37', id: 'EVIDENCE-PROBE' });
    expect(output.stages[0]).toMatchObject({ id: 'E1', state: 'observed' });
  }, 45000);

  test('PTY new command is registered in both fast and full test-isolated entrypoints', () => {
    const root = mkdtempSync(join(tmpdir(), 'light-pty-new-'));
    tempDirs.push(root);
    const args = [`--test=${root}`, 'pty', 'new', '--help'];
    const fast = spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env: entrypointEnv,
    });
    const legacy = spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
      env: { ...entrypointEnv, ELANOUS_FAST_ROUTER: '0' },
    });
    expect(fast.status).toBe(0);
    expect(legacy.status).toBe(0);
    expect(fast.stdout).toBe(legacy.stdout);
    expect(fast.stdout).toContain('--name <name>');
    expect(fast.stdout).toContain('command and arguments to run after --');
  }, 45000);

  test('release checklist set writes a contract through the default fast route', () => {
    const root = mkdtempSync(join(ledgerTemp, 'light-release-contract-'));
    tempDirs.push(root);
    const version = '9.9.9';
    const id = 'CONTRACT-PROBE';
    const command = 'bun test src/cli/light-entry-route.test.ts';
    const proof = { kind: 'test', ref: 'src/cli/light-entry-route.test.ts', status: 'exists', command };
    const contract = {
      contract: 'goal-contract@1',
      goal: id,
      core: [{ id: 'C1', claim: 'Write the contract', security4: 'none', proof }],
      sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: 'Repeat the write', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write an isolated cell', proof: { ...proof, kind: 'synthetic', ref: command } }],
    };
    const file = join(root, 'contract.yaml');
    writeFileSync(file, JSON.stringify(contract));
    const env = { ...entrypointEnv };
    delete env.ELANOUS_FAST_ROUTER;
    delete env.ELANOUS_FAST_ROOT;
    const run = (args: string[]) => spawnElanousSync([`--test=${root}`, 'release', 'checklist', ...args],
      { stateDir: root, encoding: 'utf8', timeout: 20000, env }) as SpawnSyncReturns<string>;
    const add = run(['add', id, 'Contract probe', '--kind', 'ops', '--version', version, '--proof-universe', 'test', '--proof-command', command]);
    expect(add.status, add.stderr).toBe(0);

    const update = run(['set', id, '--version', version, '--contract', file, '--json']);
    expect(update.status, update.stderr).toBe(0);
    expect(JSON.parse(update.stdout).items.find((item: { id: string }) => item.id === id)?.contract)
      .toMatchObject(contract);
  }, 45000);

  test('release checklist list keeps the full entry output in an isolated house', () => {
    const root = mkdtempSync(join(ledgerTemp, 'light-release-list-'));
    tempDirs.push(root);
    const args = [`--test=${root}`, 'release', 'checklist', 'list', '--version', '0.2.35', '--json'];
    const fast = spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env: entrypointEnv,
    });
    const legacy = spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
      env: { ...entrypointEnv, ELANOUS_FAST_ROUTER: '0' },
    });
    expect([fast.status, fast.signal, fast.stdout, fast.stderr])
      .toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    expect(fast.status).toBe(0);
    expect(JSON.parse(fast.stdout).version).toBe('0.2.35');
  }, 45000);

  test('release checklist status preserves owner output without importing dashboard', () => {
    const root = mkdtempSync(join(ledgerTemp, 'light-release-status-'));
    tempDirs.push(root);
    const seed = (id: string, owner: string) => spawnSync('bun', [
      'bin/elanous.mjs', `--test=${root}`, `--config-dir=${root}`, 'release', 'checklist', 'add', id, '운영 칸',
      '--kind', 'ops', '--owner', owner, '--version', '9.9.9', '--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts',
    ], { cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env: entrypointEnv });
    expect(seed('OPC-ONLY', 'OPC').status).toBe(0);
    expect(seed('MK-ONLY', 'MK').status).toBe(0);
    const configPath = join(root, 'config.json');
    writeFileSync(configPath, JSON.stringify({ release: { codenames: { '9.9.9': 'read-probe' } } }));
    const args = [`--test=${root}`, `--config-dir=${root}`, 'release', 'checklist', 'status', '--version', 'read-probe', '--owner', 'OPC', '--json'];
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).href;
    const fastScript = `Bun.plugin({ name: 'block-dashboard', setup(build) { build.onLoad({ filter: /[\\/]src[\\/]dashboard[\\/]/ }, () => { throw new Error('DASHBOARD_EAGERLY_LOADED'); }); } });\n` +
      `process.argv = ['node', 'elanous', ...${JSON.stringify(args)}];\nawait import(${JSON.stringify(entry)});\n`;
    const fast = spawnSync(process.execPath, ['-e', fastScript], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env: entrypointEnv,
    });
    const legacy = spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
      env: { ...entrypointEnv, ELANOUS_FAST_ROUTER: '0' },
    });
    expect([fast.status, fast.signal, fast.stdout, fast.stderr])
      .toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    expect(fast.status).toBe(0);
    expect(fast.stderr).not.toContain('DASHBOARD_EAGERLY_LOADED');
    const result = JSON.parse(fast.stdout) as { version: string; items: Array<{ id: string }>; codename: string };
    expect(result.version).toBe('9.9.9');
    expect(result.codename).toBe('read-probe');
    expect(result.items.map((item) => item.id)).toEqual(['OPC-ONLY']);
  }, 45000);

  test('subprocess config get honors isolated config and keeps src/index.ts unloaded', () => {
    const root = mkdtempSync(join(tmpdir(), 'light-config-'));
    tempDirs.push(root);
    const configDir = join(root, 'config');
    mkdirSync(configDir);
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ _lightEntryProbe: 'isolated-proof-987' }));
    const script = `Bun.plugin({ name: 'block-index', setup(build) { build.onLoad({ filter: /[\\\\/]src[\\\\/]index\\.ts$/ }, () => { throw new Error('INDEX_EAGERLY_LOADED'); }); } });\n` +
      `process.argv = ['node', 'elanous', 'config', 'get', '_lightEntryProbe', '--config-dir', ${JSON.stringify(configDir)}];\n` +
      `await import(${JSON.stringify(new URL('../../bin/elanous.mjs', import.meta.url).href)});\n`;
    // The remote gate sets XDG_CONFIG_HOME for its shard; that legacy config
    // path wins over --config-dir. Test the explicit directory in a clean child.
    const { XDG_CONFIG_HOME: _gateXdgConfig, ...childEnv } = process.env;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { ...childEnv, ELANOUS_CONFIG_DIR: configDir },
    });
    expect({ status: result.status, signal: result.signal, stderr: result.stderr, stdout: result.stdout }).toMatchObject({
      status: 0, signal: null, stdout: 'isolated-proof-987\n',
    });
    expect(result.stderr).not.toContain('INDEX_EAGERLY_LOADED');
  }, 30000);

  test('config get keeps JSON rejection and missing-path exit/output identical to the full entry', () => {
    const root = mkdtempSync(join(tmpdir(), 'light-config-parity-'));
    tempDirs.push(root);
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).href;
    for (const { args, expected } of [
      { args: ['config', 'get', 'llm.provider', '--json'], expected: "error: unknown option '--json'" },
      { args: ['config', 'get', 'nonexistent.opt.probe', '--json'], expected: "error: unknown option '--json'" },
      { args: ['config', 'get', 'nonexistent.opt.probe'], expected: 'config path not found: nonexistent.opt.probe' },
    ]) {
      const fastScript = `Bun.plugin({ name: 'block-index', setup(build) { build.onLoad({ filter: /[\\\\/]src[\\\\/]index\\.ts$/ }, () => { throw new Error('INDEX_EAGERLY_LOADED'); }); } });\n` +
        `process.argv = ['node', 'elanous', ...${JSON.stringify(args)}];\nawait import(${JSON.stringify(entry)});\n`;
      const env = { ...entrypointEnv, HOME: root, XDG_CONFIG_HOME: join(root, '.config'), ELANOUS_STATE_DIR: root };
      const fast = spawnSync(process.execPath, ['-e', fastScript], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env,
      });
      const full = spawnSync('bun', ['bin/elanous.mjs', ...args], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
        env: { ...env, ELANOUS_FAST_ROUTER: '0' },
      });
      expect([fast.status, fast.signal, fast.stdout, fast.stderr])
        .toEqual([full.status, full.signal, full.stdout, full.stderr]);
      expect(fast.status).toBe(1);
      expect(fast.signal).toBeNull();
      expect(fast.error).toBeUndefined();
      expect(fast.stdout + fast.stderr).toContain(expected);
      expect(fast.stderr).not.toContain('INDEX_EAGERLY_LOADED');
      if (args[2] === 'llm.provider') {
        // Positive control: the same import guard must reject the forced full route.
        const fullGuarded = spawnSync(process.execPath, ['-e', fastScript], {
          cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
          env: { ...env, ELANOUS_FAST_ROUTER: '0' },
        });
        expect(fullGuarded.error).toBeUndefined();
        expect(fullGuarded.stderr).toContain('INDEX_EAGERLY_LOADED');
        expect(fullGuarded.status).not.toBe(0);
      }
    }
  }, 150000);

  test('msg watch --once routes lightweight; help is bounded and usable', () => {
    const help = spawnSync('bun', ['bin/elanous.mjs', 'msg', 'watch', '--help'], { cwd: process.cwd(), encoding: 'utf8', timeout: 5000 });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Watch durable messages');
    expect(help.stdout).toContain('--once');
    expect(help.stdout).not.toContain('unknown command');
    const root = mkdtempSync(join(tmpdir(), 'light-watch-'));
    tempDirs.push(root);
    const stateDir = join(root, 'state');
    const token = 'light-watch-proof-987';
    // Seed an explicit temporary message ledger, never the production store.
    const seed = `const { openMsgStore } = await import('./src/msg/msg-store.ts');\n` +
      `const store = openMsgStore(); store.post({ from: 'OPT', to: 'MK', body: ${JSON.stringify(token)} }); store.close();\n`;
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: stateDir };
    const seeded = spawnSync('bun', ['-e', seed], { cwd: process.cwd(), env, encoding: 'utf8', timeout: 8000 });
    expect(seeded.status).toBe(0);
    const script = `Bun.plugin({ name: 'block-index', setup(build) { build.onLoad({ filter: /[\\\\/]src[\\\\/]index\\.ts$/ }, () => { throw new Error('INDEX_EAGERLY_LOADED'); }); } });\n` +
      `process.argv = ['node', 'elanous', 'msg', 'watch', '--to', 'MK', '--once', '--json'];\n` +
      `await import('./bin/elanous.mjs');\n`;
    const once = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env, encoding: 'utf8', timeout: 8000 });
    expect([once.status, once.signal, once.stderr]).toEqual([0, null, '']);
    expect(once.stderr).not.toContain('INDEX_EAGERLY_LOADED');
    expect(once.stdout).toContain(token);
  }, 30000);

  test('legacy fallback shapes preserve exact output and return code at the entrypoint', () => {
    const root = mkdtempSync(join(tmpdir(), 'light-root-fallback-'));
    tempDirs.push(root);
    const env = { ...entrypointEnv, HOME: root, ELANOUS_STATE_DIR: join(root, 'state') };
    for (const command of [
      ['tasks', 'hand', '--help'],
      ['msg', 'list', '--help-all'],
      ['msg', 'list', '--remote', 'missing-test-bookmark'],
      ['msg', 'list', '--version'],
      ['msg', 'list', '-V'],
      ['logs', 'bogus'],
      ['logs', '--json', 'bogus'],
      ['msg', 'list', '-rmissing-test-bookmark'],
      ['msg', 'list', '-Vrhost'],
    ]) {
      const args = ['bin/elanous.mjs', ...command];
      const fast = spawnSync('bun', args, { cwd: process.cwd(), encoding: 'utf8', timeout: 15000, env });
      const legacy = spawnSync('bun', args, {
        cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
        env: { ...env, ELANOUS_FAST_ROUTER: '0' },
      });
      expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    }
  }, 90000);

  test('hot command help matches legacy output without importing src/index.ts', () => {
    const entry = new URL('../../bin/elanous.mjs', import.meta.url).href;
    for (const args of [
      ['doctor', '--help'],
      ['doctor', 'remedy', '--help'],
      ['msg', 'post', '--help'],
      ['pty', 'snapshot', '--help'],
      ['logs', '--help'],
      ['logs', 'timeline', '--help'],
      ['tasks', 'hand', '--help'],
    ]) {
      const fastScript = `Bun.plugin({ name: 'block-index', setup(build) { build.onLoad({ filter: /[\\\\/]src[\\\\/]index\\.ts$/ }, () => ({ contents: "throw new Error('INDEX_EAGERLY_LOADED')", loader: 'ts' })); } });\n` +
        `process.argv = ['node', 'elanous', ...${JSON.stringify(args)}];\nawait import(${JSON.stringify(entry)});\n`;
      const fast = spawnSync(process.execPath, ['-e', fastScript], { cwd: process.cwd(), encoding: 'utf8', timeout: 60000, env: entrypointEnv });
      const legacy = spawnSync('bun', ['bin/elanous.mjs', ...args], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 60000,
        env: { ...entrypointEnv, ELANOUS_FAST_ROUTER: '0' },
        stdio: 'pipe',
      });
      expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
      if (args[0] === 'doctor') {
        expect(fast.status).toBe(0);
        expect(fast.stdout).toContain(args[1] === 'remedy' ? '--symptom <code>' : 'pregate-runtime [options]');
      }
      expect(fast.stderr).not.toContain('INDEX_EAGERLY_LOADED');
    }
  }, 240000);

  test('msg list output and rc match through non-TTY pipes in an isolated ledger', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-msg-pipe-'));
    tempDirs.push(root);
    const stateDir = join(root, 'state');
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: stateDir };
    const seed = `const { openMsgStore } = await import('./src/msg/msg-store.ts'); const store = openMsgStore(); store.post({ from: 'OP', to: 'MK', body: 'hot-router-pipe-proof' }); store.close();`;
    const seeded = spawnSync('bun', ['-e', seed], { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
    expect([seeded.status, seeded.signal, seeded.stderr]).toEqual([0, null, '']);
    const args = ['bin/elanous.mjs', 'msg', 'list', '--to', 'MK', '--json'];
    const fast = spawnSync('bun', args, { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
    const legacy = spawnSync('bun', args, {
      cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000,
      env: { ...env, ELANOUS_FAST_ROUTER: '0' },
    });
    expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    expect(fast.status).toBe(0);
    expect(fast.stdout).toContain('hot-router-pipe-proof');
  }, 30000);

  test('decisions list output and rc match through non-TTY pipes in an isolated ledger', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-decisions-pipe-'));
    tempDirs.push(root);
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: join(root, 'state') };
    const args = ['bin/elanous.mjs', 'decisions', 'list', '--json'];
    const fast = spawnSync('bun', args, { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
    const legacy = spawnSync('bun', args, { cwd: process.cwd(), env: { ...env, ELANOUS_FAST_ROUTER: '0' }, encoding: 'utf8', stdio: 'pipe', timeout: 20000 });
    expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    expect(fast.status).toBe(0);
    expect(JSON.parse(fast.stdout)).toEqual([]);
  }, 30000);

  test('decisions list since parsing and invalid-input output match the full CLI', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-decisions-since-'));
    tempDirs.push(root);
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: join(root, 'state') };
    for (const filters of [['--since', '2d'], ['--since', 'not-a-date'], ['--bogus']]) {
      const args = ['bin/elanous.mjs', 'decisions', 'list', ...filters, '--json'];
      const fast = spawnSync('bun', args, { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
      const legacy = spawnSync('bun', args, {
        cwd: process.cwd(), env: { ...env, ELANOUS_FAST_ROUTER: '0' }, encoding: 'utf8', stdio: 'pipe', timeout: 20000,
      });
      expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    }
  }, 90000);

  test('msg list invalid arguments keep full CLI errors and exit codes', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-msg-errors-'));
    tempDirs.push(root);
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: join(root, 'state') };
    for (const flags of [['--to', 'not a seat'], ['--to', 'MK', '--limit', '0'], ['--to', 'MK', '--thread', '1'], ['--to', 'MK', '--bogus']]) {
      const args = ['bin/elanous.mjs', 'msg', 'list', ...flags];
      const fast = spawnSync('bun', args, { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
      const legacy = spawnSync('bun', args, {
        cwd: process.cwd(), env: { ...env, ELANOUS_FAST_ROUTER: '0' }, encoding: 'utf8', stdio: 'pipe', timeout: 20000,
      });
      expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    }
  }, 90000);

  test('msg ack advances the isolated recipient cursor identically to legacy', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-msg-ack-'));
    tempDirs.push(root);
    const seedAndAck = (stateDir: string, legacy = false) => {
      const env = { ...entrypointEnv, ELANOUS_STATE_DIR: stateDir };
      const seed = `const { openMsgStore } = await import('./src/msg/msg-store.ts'); const store = openMsgStore(); const message = store.post({ from: 'OP', to: 'MK', body: 'ack-parity-proof' }); store.close(); console.log(message.id);`;
      const seeded = spawnSync('bun', ['-e', seed], { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
      expect([seeded.status, seeded.signal, seeded.stderr]).toEqual([0, null, '']);
      const id = seeded.stdout.trim();
      expect(id).toMatch(/^\d+$/);
      const ack = legacy
        ? spawnSync('bun', ['bin/elanous.mjs', 'msg', 'ack', id, '--to', 'MK', '--json'], {
          cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000,
          env: { ...env, ELANOUS_FAST_ROUTER: '0' },
        })
        : spawnSync(process.execPath, ['-e',
          `Bun.plugin({ name: 'block-index', setup(build) { build.onLoad({ filter: /[\\/]src[\\/]index\\.ts$/ }, () => ({ contents: "throw new Error('INDEX_EAGERLY_LOADED')", loader: 'ts' })); } });\n` +
          `process.argv = ['node', 'elanous', 'msg', 'ack', ${JSON.stringify(id)}, '--to', 'MK', '--json'];\nawait import('./bin/elanous.mjs');\n`], {
          cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000, env,
        });
      const listed = spawnSync('bun', ['bin/elanous.mjs', 'msg', 'list', '--to', 'MK', '--json'], {
        cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000, env,
      });
      expect(listed.status).toBe(0);
      expect(JSON.parse(listed.stdout)).toEqual([]);
      if (!legacy) expect(ack.stderr).not.toContain('INDEX_EAGERLY_LOADED');
      return [ack.status, ack.signal, ack.stdout, ack.stderr];
    };
    expect(seedAndAck(join(root, 'fast-state'))).toEqual(seedAndAck(join(root, 'legacy-state'), true));
  }, 45000);

  test('msg list cache misses after ack advances the recipient cursor', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-msg-cache-ack-'));
    tempDirs.push(root);
    const env = { ...entrypointEnv, ELANOUS_STATE_DIR: join(root, 'state') };
    const seed = `const { openMsgStore } = await import('./src/msg/msg-store.ts'); const store = openMsgStore(); const message = store.post({ from: 'OP', to: 'MK', body: 'cache-ack-proof' }); store.close(); console.log(message.id);`;
    const seeded = spawnSync('bun', ['-e', seed], { cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
    expect([seeded.status, seeded.signal, seeded.stderr]).toEqual([0, null, '']);
    const id = seeded.stdout.trim();
    const list = () => spawnSync('bun', ['bin/elanous.mjs', 'msg', 'list', '--to', 'MK', '--json'], {
      cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 15000,
    });
    expect(JSON.parse(list().stdout)).toHaveLength(1);
    const ack = spawnSync('bun', ['bin/elanous.mjs', 'msg', 'ack', id, '--to', 'MK', '--json'], {
      cwd: process.cwd(), env, encoding: 'utf8', stdio: 'pipe', timeout: 15000,
    });
    expect(ack.status).toBe(0);
    const refreshed = list();
    expect(refreshed.status).toBe(0);
    expect(JSON.parse(refreshed.stdout)).toEqual([]);
  }, 45000);

  test('msg list preserves the legacy warning for the ignored config env marker', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-router-config-warning-'));
    tempDirs.push(root);
    const env = {
      ...entrypointEnv,
      ELANOUS_STATE_DIR: join(root, 'state'),
      ELANOUS_CONFIG_DIR: join(root, 'ignored-config'),
    };
    const args = ['bin/elanous.mjs', 'msg', 'list', '--to', 'MK', '--json'];
    const fast = spawnSync('bun', args, { cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000, env });
    const legacy = spawnSync('bun', args, {
      cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 20000,
      env: { ...env, ELANOUS_FAST_ROUTER: '0' },
    });
    expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
    expect(fast.status).toBe(0);
    expect(fast.stderr).toContain('ELANOUS_CONFIG_DIR 는 읽지 않습니다');
  }, 30000);

  test('hot command executions match legacy output and isolated message writes', () => {
    const root = mkdtempSync(join(ledgerTemp, 'hot-router-exec-parity-'));
    tempDirs.push(root);
    const run = (args: string[], stateDir: string, legacy = false) => spawnSync('bun', ['bin/elanous.mjs', ...args], {
      cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 20000,
      env: {
        ...entrypointEnv, ELANOUS_TRACK: 'OPT', HOME: stateDir, XDG_CONFIG_HOME: join(stateDir, '.config'), ELANOUS_TEST_HOME: stateDir,
        ELANOUS_STATE_DIR: stateDir, ...(legacy ? { ELANOUS_FAST_ROUTER: '0' } : {}),
      },
    });

    const fastState = join(root, 'fast-state');
    const legacyState = join(root, 'legacy-state');
    const postArgs = ['msg', 'post', '--from', 'OPT', '--to', 'MK', '--kind', 'report', '--body', 'router-post-proof'];
    const fastPost = run(postArgs, fastState);
    const legacyPost = run(postArgs, legacyState, true);
    const normalizeTime = (value: string) => value.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<timestamp>');
    expect([fastPost.status, fastPost.signal, normalizeTime(fastPost.stdout), fastPost.stderr])
      .toEqual([legacyPost.status, legacyPost.signal, normalizeTime(legacyPost.stdout), legacyPost.stderr]);
    expect(fastPost.status).toBe(0);
    for (const stateDir of [fastState, legacyState]) {
      const env = { ...entrypointEnv, ELANOUS_STATE_DIR: stateDir };
      const listed = spawnSync('bun', ['bin/elanous.mjs', 'msg', 'list', '--to', 'MK', '--json'], {
        cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe', timeout: 15000, env,
      });
      expect(listed.status).toBe(0);
      expect(JSON.parse(listed.stdout)).toMatchObject([{ from: 'OPT', to: 'MK', kind: 'report', body: 'router-post-proof' }]);
    }

    for (const args of [
      ['pty', 'snapshot', 'missing-hot-router-pty'],
      ['pty', 'text', 'missing-hot-router-pty', 'must-not-be-written'],
      ['pty', 'state', 'missing-hot-router-pty'],
      ['logs', 'instances', '--json'],
      ['tasks', 'list', '--json'],
    ]) {
      const stem = args.join('-');
      const fastState = join(root, `fast-${stem}`);
      const legacyState = args[0] === 'logs' && args[1] === 'instances' ? fastState : join(root, `legacy-${stem}`);
      const fast = run(args, fastState);
      const legacy = run(args, legacyState, true);
      expect([fast.status, fast.signal, fast.stdout, fast.stderr]).toEqual([legacy.status, legacy.signal, legacy.stdout, legacy.stderr]);
      expect(fast.signal).toBeNull();
    }
  }, 120000);

  test('leaves all other commands on the full entry', () => {
    expect(selectLightCliRoute(['msg', 'publish', '--to', 'OP'])).toBeUndefined();
    expect(selectLightCliRoute(['release', 'publish', '--yes'])).toBeUndefined();
    expect(selectLightCliRoute(['tasks', 'hand', '--live'])).toBeUndefined();
    expect(selectLightCliRoute(['tasks', 'hand', 'mission text'])).toBeUndefined();
    expect(selectLightCliRoute(['pty', 'send', 'tui:1', 'enter'])).toBeUndefined();
    expect(selectLightCliRoute(['dev', '--say', 'hello'])).toBeUndefined();
  });
});
