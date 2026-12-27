import { expect, test } from 'bun:test';
import { join } from 'node:path';
import installed from '@agentclientprotocol/claude-agent-acp/package.json';
import project from '../../package.json';
import { ACP_BACKENDS } from './backend-registry.js';
import { hostRuntimeLaunch } from './client.js';

test('Claude ACP registry uses the pinned subscription adapter and its actual npm bin', () => {
  const dependencies: Record<string, string> = project.dependencies;
  const claude = ACP_BACKENDS.claude!;
  expect(claude.npmPackage).toBe('@agentclientprotocol/claude-agent-acp');
  expect(claude.npmVersion).toBe('0.114.0');
  expect(claude.command).toBe(Object.keys(installed.bin)[0]);
  expect(installed.version).toBe(claude.npmVersion);
  expect(dependencies[claude.npmPackage]).toBe(claude.npmVersion);
  expect(dependencies['@zed-industries/claude-code-acp']).toBeUndefined();
});

// ACP-V2-NATIVE: the adapter runs as its own process with its own SDK (2.12.0, ACP v2 + v1);
// our client is on the same SDK (2.12.0) and speaks v2 through its v2 app API (src/acp/acp-client-link.ts).
test('the adapter needs Node 22+ and serves ACP v2; our client offers v2 first, then v1', () => {
  expect(installed.engines.node).toBe('>=22');
  expect(installed.dependencies['@agentclientprotocol/sdk']).toBe('2.12.0');
  expect(ACP_BACKENDS.claude!.protocolVersions).toEqual([2, 1]);
  expect(ACP_BACKENDS.grok!.protocolVersions).toBeUndefined();
});

test('the bundled Claude adapter runs on the host runtime; a native binary or a configured path runs as is', () => {
  const bin = join(import.meta.dir, '../../node_modules/.bin/claude-agent-acp');
  const launch = hostRuntimeLaunch(ACP_BACKENDS.claude!, bin, '/opt/runtime/bun');
  expect(launch.command).toBe('/opt/runtime/bun');
  expect(launch.args).toHaveLength(1);
  expect(launch.args[0]!.endsWith('/@agentclientprotocol/claude-agent-acp/dist/index.js')).toBe(true);
  expect(hostRuntimeLaunch(ACP_BACKENDS.grok!, '/home/u/.grok/bin/grok', '/opt/runtime/bun')).toEqual({ command: '/home/u/.grok/bin/grok', args: ['agent', 'stdio'] });
  expect(hostRuntimeLaunch(ACP_BACKENDS.claude!, '/usr/local/bin/claude-agent-acp', '/opt/runtime/bun')).toEqual({ command: '/usr/local/bin/claude-agent-acp', args: [] });
});

test('Windows finds the generated cmd and runs its relative JavaScript target on Bun', () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { resolveAcpBinPath } = require('./client.js') as typeof import('./client.js');
  const root = mkdtempSync(join(tmpdir(), 'acp-cmd-'));
  try {
    const dir = join(root, 'node_modules', '.bin');
    mkdirSync(dir, { recursive: true });
    const cmd = join(dir, 'claude-agent-acp.cmd');
    writeFileSync(cmd, '@echo off\r\n"bun.exe" "%~dp0..\\@agentclientprotocol\\claude-agent-acp\\dist\\index.js" %*\r\n');
    chmodSync(cmd, 0o755);
    const found = resolveAcpBinPath(ACP_BACKENDS.claude!, { configuredPath: null, installRoots: [root], platform: 'win32' });
    expect(found.ok && found.path).toBe(cmd);
    expect(hostRuntimeLaunch(ACP_BACKENDS.claude!, cmd, '/bun')).toEqual({ command: '/bun', args: [join(root, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js')] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
