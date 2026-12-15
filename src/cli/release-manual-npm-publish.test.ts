import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { runNpmPublish } from '../../scripts/release-loop/npm-publish-node.js';
import { manualPublishSucceeded, publishManualRelease, verifyRelease } from './release-cli.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'release-manual-npm-'));
  const distDir = join(root, 'dist');
  mkdirSync(distDir);
  const assets = ['elanous.tgz', 'install.sh', 'install.ps1'].map((name) => {
    const body = `fixture ${name}`;
    writeFileSync(join(distDir, name), body);
    return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
  });
  writeFileSync(join(distDir, 'SHA256SUMS'), `${assets.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n')}\n`);
  const manifest = {
    version: '0.3.10', tag: 'v0.3.10', prerelease: false, publicRepo: 'ElanvitalAI/elanous',
    sourceRef: 'origin/main', sourceCommit: 'a'.repeat(40), publicCommit: 'b'.repeat(40),
    publicDir: join(root, 'public'), distDir, files: assets, webUi: true,
    e2e: { ran: true, ok: true }, preparedAt: '2026-11-11T00:00:00.000Z',
  };
  writeFileSync(join(root, 'release.json'), JSON.stringify(manifest));
  const notesFile = join(root, 'notes.md');
  writeFileSync(notesFile, 'release notes');
  return { root, distDir, notesFile, manifest };
}

function publishRunner(calls: string[]) {
  return (command: string, args: readonly string[]) => {
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'gh' && args[0] === 'release' && args[1] === 'view')
      return { status: 1, stdout: '', stderr: 'not found' };
    if (command === 'git' && args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' };
    if (command === 'git' && args[0] === 'ls-remote') return { status: 0, stdout: '', stderr: '' };
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('manual release dry run never invokes npm publish', async () => {
  const f = fixture();
  const calls: string[] = [];
  let npmCalls = 0;
  try {
    const result = await publishManualRelease({ dir: f.root, notesFile: f.notesFile, log: () => {} }, publishRunner(calls), async () => {
      npmCalls++;
      return { outcome: 'ok', verdict: 'pass', npm: 'published', summary: 'published' };
    });
    expect(result.published).toBe(false);
    expect(result.npmResult).toBeUndefined();
    expect(npmCalls).toBe(0);
    expect(calls).toEqual(['gh release view v0.3.10 --repo ElanvitalAI/elanous']);
    expect(manualPublishSucceeded(result)).toBe(true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('manual publish runs the shared npm publisher after GitHub release and reports registry success', async () => {
  const f = fixture();
  const calls: string[] = [];
  const logs: string[] = [];
  const runner = publishRunner(calls);
  try {
    const result = await publishManualRelease({
      dir: f.root, notesFile: f.notesFile, yes: true, repoRoot: f.root, instanceRoot: f.root, ledgerRoot: f.root, log: (line) => logs.push(line),
    }, runner, async (context) => {
      expect(calls.some((call) => call.startsWith('gh release create '))).toBe(true);
      expect(context).toEqual({
        input: { version: '0.3.10' },
        outputs: { prepare: { candidate: join(f.distDir, 'elanous.tgz') }, publish: { outcome: 'ok' } },
      });
      return { outcome: 'ok', verdict: 'pass', npm: 'published', summary: 'npm 0.3.10 visible with latest tag' };
    });
    expect(result.published).toBe(true);
    expect(result.npmResult?.npm).toBe('published');
    expect(manualPublishSucceeded(result)).toBe(true);
    expect(logs.some((line) => line.includes('npm 0.3.10 visible with latest tag'))).toBe(true);
    expect(readFileSync(join(f.root, 'release', '0.3.10', 'release.json'), 'utf8')).toContain('publishedAt');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('npm staged E409 is included in output as one line and makes manual publish exit fail', async () => {
  const f = fixture();
  const logs: string[] = [];
  const tokenFile = join(f.root, 'npm-token');
  writeFileSync(tokenFile, 'test-only-token');
  const npmCalls: string[] = [];
  try {
    const result = await publishManualRelease({
      dir: f.root, notesFile: f.notesFile, yes: true, repoRoot: f.root, instanceRoot: f.root, ledgerRoot: f.root, log: (line) => logs.push(line),
    }, publishRunner([]), async (context) => runNpmPublish({
      ...context,
      input: { ...context.input, npmWaitMinutes: 0, npmTokenFile: tokenFile },
    }, {
      stateDir: f.root,
      productionRoot: f.root,
      exec: (command, args) => {
        npmCalls.push(`${command} ${args.join(' ')}`);
        if (command === 'tar') return { status: 0, stdout: JSON.stringify({ name: 'elanous', version: '0.3.10' }), stderr: '' };
        if (command === 'npm') return { status: 1, stdout: '', stderr: 'npm ERR! code E409\nCannot publish over previously staged version "0.3.10"' };
        throw new Error(`unexpected command: ${command}`);
      },
      registry: async (url) => url.endsWith('/0.3.10')
        ? { status: 404, body: null }
        : { status: 200, body: { 'dist-tags': { latest: '0.3.9' } } },
      sleep: async () => {},
      alert: () => true,
      log: () => {},
      publishSpawn: () => {},
    }));
    expect(result.npmResult?.diagnostic).toContain('E409');
    expect(result.npmResult?.npm).toBe('staged-not-visible');
    expect(npmCalls.filter((call) => call.startsWith('npm publish '))).toHaveLength(1);
    const npmLog = logs.find((line) => line.includes('npm 0.3.10:'));
    expect(npmLog).toContain('npm package is staged and is still pending registry visibility · npm ERR! code E409 Cannot publish');
    expect(npmLog).not.toMatch(/[\r\n]/);
    expect(manualPublishSucceeded(result)).toBe(false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('release verify refuses before downloading installer unless the exact npm version is visible', async () => {
  const calls: string[] = [];
  const run = (command: string, args: readonly string[]) => {
    calls.push(`${command} ${args.join(' ')}`);
    return { status: 0, stdout: command === 'npm' ? '0.3.9\n' : '', stderr: '' };
  };
  await expect(verifyRelease({ version: '0.3.10', requireNpmPublished: true, log: () => {} }, run))
    .rejects.toThrow('npm elanous@0.3.10 is not visible in the registry');
  expect(calls).toEqual(['npm view elanous@0.3.10 version']);
});

const installedVersion = '0.3.10 261111_0000 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const nexusReceipt = JSON.stringify({
  ok: true, versionLine: installedVersion, health: 200, healthOk: true, app: 200,
  testUniverse: true, ownPidStopped: true, forcedKill: false, exitCode: 0, pid: 42,
});

test('release verify proceeds when the exact npm version is visible', async () => {
  const calls: string[] = [];
  const run = (command: string, args: readonly string[]) => {
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'npm') return { status: 0, stdout: '0.3.10\n', stderr: '' };
    if (command === 'bun' && args[0]?.endsWith('/nexus-first-run.ts'))
      return { status: 0, stdout: nexusReceipt, stderr: '' };
    if (command === 'curl') return args.includes('-w')
      ? { status: 0, stdout: '200', stderr: '' }
      : { status: 0, stdout: 'installer', stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'memory' && args[1] === 'search') return { status: 0, stdout: `match ${args[2]}`, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'logs') return { status: 0, stdout: `{"ts_ms":${Date.now()}}\n`, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === '--version') return { status: 0, stdout: installedVersion, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--status') return { status: 0, stdout: '  status    not running\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  const verified = await verifyRelease({ version: '0.3.10', requireNpmPublished: true, log: () => {} }, run);
  expect(verified.ok).toBe(true);
  expect(calls[0]).toBe('npm view elanous@0.3.10 version');
  expect(calls.some((call) => call.startsWith('curl -fsSL https://github.com/ElanvitalAI/elanous/releases/download/v0.3.10/install.sh'))).toBe(true);
});

test('release verify without a version preserves latest behavior and skips npm lookup', async () => {
  const calls: string[] = [];
  const run = (command: string, args: readonly string[]) => {
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'bun' && args[0]?.endsWith('/nexus-first-run.ts'))
      return { status: 0, stdout: nexusReceipt, stderr: '' };
    if (command === 'curl') return args.includes('-w')
      ? { status: 0, stdout: '200', stderr: '' }
      : { status: 0, stdout: 'installer', stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'memory' && args[1] === 'search') return { status: 0, stdout: `match ${args[2]}`, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'logs') return { status: 0, stdout: `{"ts_ms":${Date.now()}}\n`, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === '--version') return { status: 0, stdout: installedVersion, stderr: '' };
    if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--status') return { status: 0, stdout: '  status    not running\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  const verified = await verifyRelease({ log: () => {} }, run);
  expect(verified.ok).toBe(true);
  expect(calls.some((call) => call.startsWith('npm view '))).toBe(false);
  expect(calls.some((call) => call.startsWith('curl -fsSL https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh'))).toBe(true);
});
