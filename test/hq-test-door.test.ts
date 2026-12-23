import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { recordWorldEvents } from '../src/resource-ledger/resource-ledger.js';
import { evaluateHqTestDoor } from '../scripts/lib/hq-test-door.js';
import { runDeterministicTests } from '../scripts/test-deterministic.js';

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, '..');
const PRELOAD = join(REPO, 'test', 'preload-isolation.ts');
const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createWorldFixture(opts: { localHost: string; hqHost: string; remoteHost?: string; sshReachable?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'hq-test-door-'));
  tempRoots.push(root);
  const homeDir = join(root, 'home');
  const stateDir = join(root, 'state');
  const sshBin = join(root, 'ssh-bin');
  const ledgerPath = join(root, 'world-ledger.jsonl');
  const policyFile = join(root, 'host-policy.json');
  const testFile = join(root, 'sample.test.ts');
  const ranMarker = join(root, 'ran.txt');

  mkdirSync(join(homeDir, '.elanous-hq'), { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(sshBin, { recursive: true });
  writeFileSync(join(homeDir, '.elanous-hq', 'host'), `${opts.localHost}\n`);
  writeFileSync(policyFile, '{}');

  const actors = [
    {
      event: 'world-actor' as const,
      at: '2026-12-22T00:00:00.000Z',
      by: 'sim:test',
      actor: {
        id: `host:${opts.hqHost}`,
        kind: 'host' as const,
        mode: 'owner' as const,
        registered: true,
        host: opts.hqHost,
        owner: 'HQ',
        meta: { roles: [], hq: true, health: 'healthy', registryHealth: 'ready', tags: ['role:hq'] },
      },
    },
    ...(opts.remoteHost
      ? [{
          event: 'world-actor' as const,
          at: '2026-12-22T00:00:00.000Z',
          by: 'sim:test',
          actor: {
            id: `host:${opts.remoteHost}`,
            kind: 'host' as const,
            mode: 'owner' as const,
            registered: true,
            host: opts.remoteHost,
            owner: 'WORKER',
            meta: { roles: ['test'], hq: false, health: 'healthy', registryHealth: 'ready', tags: ['role:test'] },
          },
        }]
      : []),
  ];
  recordWorldEvents(actors, ledgerPath);

  writeFileSync(
    join(sshBin, 'ssh'),
    opts.sshReachable
      ? '#!/bin/sh\nexit 0\n'
      : '#!/bin/sh\necho "ssh: connect timed out" >&2\nexit 255\n',
  );
  chmodSync(join(sshBin, 'ssh'), 0o755);

  writeFileSync(
    testFile,
    `import { expect, test } from 'bun:test';\nimport { writeFileSync } from 'node:fs';\ntest('sample', () => { writeFileSync(${JSON.stringify(ranMarker)}, 'ran'); expect(1 + 1).toBe(2); });\n`,
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    ELANOUS_STATE_DIR: stateDir,
    RESOURCE_FACTS_LEDGER: ledgerPath,
    RESOURCE_FACTS_POLICY: policyFile,
    PATH: `${sshBin}:${process.env.PATH ?? ''}`,
  };
  delete env.ELANOUS_TEST_DOOR_CHECKED;
  delete env.ELANOUS_GATE_REMOTE_CHILD;
  delete env.KUBERNETES_SERVICE_HOST;

  return { root, stateDir, ledgerPath, policyFile, testFile, ranMarker, env };
}

describe('HQ-TEST-REMOTE-DOOR', () => {
  test('headquarters-role host rejects direct bun test <file> and prints the remote execution command', () => {
    const fx = createWorldFixture({ localHost: 'sim-hq-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: true });
    const res = spawnSync(process.execPath, ['test', '--preload', PRELOAD, fx.testFile], {
      cwd: REPO,
      env: fx.env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Refused direct bun test on headquarters host (sim-hq-host)');
    // A file inside the repository is shown relative to cwd; a file outside keeps its full path.
    const rel = relative(REPO, fx.testFile);
    const expectedTestArg = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : fx.testFile;
    expect(res.stderr).toContain(`eln offload run -- bun test ${expectedTestArg}`);
    expect(Bun.file(fx.ranMarker).size).toBe(0);
  });

  test('remote-role host runs direct bun test <file> unchanged', () => {
    const fx = createWorldFixture({ localHost: 'sim-remote-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: true });
    const res = spawnSync(process.execPath, ['test', '--preload', PRELOAD, fx.testFile], {
      cwd: REPO,
      env: fx.env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).not.toContain('[hq-test-door]');
  });

  test('headquarters-role host proceeds with reason recorded when all remote hosts are unreachable', () => {
    const fx = createWorldFixture({ localHost: 'sim-hq-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: false });
    const res = spawnSync(process.execPath, ['test', '--preload', PRELOAD, fx.testFile], {
      cwd: REPO,
      env: fx.env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain('[hq-test-door] remote test execution unavailable (all remote test-run hosts unreachable (sim-remote-host)); running locally on headquarters host sim-hq-host');
  });

  test('headquarters-role host proceeds with reason recorded when no remote test-run host exists in world ledger', () => {
    const fx = createWorldFixture({ localHost: 'sim-hq-host', hqHost: 'sim-hq-host', sshReachable: false });
    const res = spawnSync(process.execPath, ['test', '--preload', PRELOAD, fx.testFile], {
      cwd: REPO,
      env: fx.env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain('[hq-test-door] remote test execution unavailable (no routable remote test-run host in world ledger); running locally on headquarters host sim-hq-host');
  });

  test('test:deterministic rejects on HQ with remote command, runs on remote, and falls back with reason when remote is unavailable', async () => {
    const hqFx = createWorldFixture({ localHost: 'sim-hq-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: true });
    const reportsHq: string[] = [];
    let spawnedHq = 0;
    const rcHq = await runDeterministicTests({
      cwd: REPO,
      argv: ['--dots'],
      env: hqFx.env,
      report: (msg) => reportsHq.push(msg),
      gitConfig: () => 'false\0',
      checkHqDoor: (input) => evaluateHqTestDoor(input, {
        localHostName: () => 'sim-hq-host',
        osHostName: () => 'sim-hq-host',
        probeHost: () => true,
      }),
      spawn: () => {
        spawnedHq++;
        return { exited: Promise.resolve(0), kill: () => true };
      },
    });
    expect(rcHq).toBe(2);
    expect(spawnedHq).toBe(0);
    expect(reportsHq.join('\n')).toContain('eln offload run -- bun run test:deterministic');

    const remoteFx = createWorldFixture({ localHost: 'sim-remote-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: true });
    const reportsRemote: string[] = [];
    let spawnedRemote = 0;
    const rcRemote = await runDeterministicTests({
      cwd: REPO,
      argv: ['--dots'],
      env: remoteFx.env,
      report: (msg) => reportsRemote.push(msg),
      deriveCdpPatterns: () => [],
      deriveMockModuleFiles: () => [],
      deriveTestFiles: () => [remoteFx.testFile],
      gitConfig: () => 'false\0',
      checkHqDoor: (input) => evaluateHqTestDoor(input, {
        localHostName: () => 'sim-remote-host',
        osHostName: () => 'sim-remote-host',
        probeHost: () => true,
      }),
      spawn: (opts) => {
        spawnedRemote++;
        expect(opts.env.ELANOUS_TEST_DOOR_CHECKED).toBe('1');
        return { exited: Promise.resolve(0), kill: () => true };
      },
    });
    expect(rcRemote).toBe(0);
    expect(spawnedRemote).toBe(1);
    expect(reportsRemote.join('\n')).not.toContain('[hq-test-door]');

    const downFx = createWorldFixture({ localHost: 'sim-hq-host', hqHost: 'sim-hq-host', remoteHost: 'sim-remote-host', sshReachable: false });
    const reportsDown: string[] = [];
    let spawnedDown = 0;
    const rcDown = await runDeterministicTests({
      cwd: REPO,
      argv: ['--dots'],
      env: downFx.env,
      report: (msg) => reportsDown.push(msg),
      deriveCdpPatterns: () => [],
      deriveMockModuleFiles: () => [],
      deriveTestFiles: () => [downFx.testFile],
      gitConfig: () => 'false\0',
      checkHqDoor: (input) => evaluateHqTestDoor(input, {
        localHostName: () => 'sim-hq-host',
        osHostName: () => 'sim-hq-host',
        probeHost: () => false,
      }),
      spawn: (opts) => {
        spawnedDown++;
        expect(opts.env.ELANOUS_TEST_DOOR_CHECKED).toBe('1');
        return { exited: Promise.resolve(0), kill: () => true };
      },
    });
    expect(rcDown).toBe(0);
    expect(spawnedDown).toBe(1);
    expect(reportsDown.join('\n')).toContain('remote test execution unavailable (all remote test-run hosts unreachable (sim-remote-host))');
  });
});
