// HQ-TEST-REMOTE-DOOR — Headquarters rejects direct bun test and test:deterministic with remote command while remote and fallback-on-unreachable run
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseResourceLedgerEvents } from '../../../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import { evaluateHqTestDoor } from '../../../../scripts/lib/hq-test-door.js';
import { runDeterministicTests } from '../../../../scripts/test-deterministic.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PRELOAD = join(REPO, 'test', 'preload-isolation.ts');
const HQ_HOST = 'sim-hq-host';
const REMOTE_HOST = 'sim-remote-host';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-TEST-REMOTE-DOOR',
    title: 'Headquarters rejects direct bun test and test:deterministic with remote command while remote and fallback-on-unreachable run',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hq-test-door-s${ctx.seed}`);
      const setupLeg = (name: string, opts: { localHost: string; sshReachable: boolean }) => {
        const legRoot = join(root, name);
        const homeDir = join(legRoot, 'home');
        const stateDir = join(legRoot, 'state');
        const sshBin = join(legRoot, 'ssh-bin');
        const ledgerPath = join(legRoot, 'world-ledger.jsonl');
        const policyFile = join(legRoot, 'host-policy.json');
        const testFile = join(legRoot, 'sample.test.ts');
        const ranMarker = join(legRoot, 'ran.txt');

        mkdirSync(join(homeDir, '.elanous-hq'), { recursive: true });
        mkdirSync(stateDir, { recursive: true });
        mkdirSync(sshBin, { recursive: true });
        writeFileSync(join(homeDir, '.elanous-hq', 'host'), `${opts.localHost}\n`);
        writeFileSync(policyFile, '{}');
        const events: WorldLedgerEvent[] = [
          {
            event: 'world-actor',
            at: '2026-12-22T00:00:00.000Z',
            by: 'sim:hq-test-remote-door',
            actor: {
              id: `host:${HQ_HOST}`,
              kind: 'host',
              mode: 'owner',
              registered: true,
              host: HQ_HOST,
              owner: 'HQ',
              meta: { roles: [], hq: true, health: 'healthy', registryHealth: 'ready', tags: ['role:hq'] },
            },
          },
          {
            event: 'world-actor',
            at: '2026-12-22T00:00:00.000Z',
            by: 'sim:hq-test-remote-door',
            actor: {
              id: `host:${REMOTE_HOST}`,
              kind: 'host',
              mode: 'owner',
              registered: true,
              host: REMOTE_HOST,
              owner: 'WORKER',
              meta: { roles: ['test'], hq: false, health: 'healthy', registryHealth: 'ready', tags: ['role:test'] },
            },
          },
        ];
        const lines = `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;
        parseResourceLedgerEvents(lines);
        writeFileSync(ledgerPath, lines);

        writeFileSync(
          join(sshBin, 'ssh'),
          opts.sshReachable ? '#!/bin/sh\nexit 0\n' : '#!/bin/sh\necho "ssh: connect timed out" >&2\nexit 255\n',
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
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
          RESOURCE_FACTS_LEDGER: ledgerPath,
          RESOURCE_FACTS_POLICY: policyFile,
          PATH: `${sshBin}:${process.env.PATH ?? ''}`,
        };
        delete env.ELANOUS_CONFIG_DIR;
        delete env.ELANOUS_TEST_DOOR_CHECKED;
        delete env.ELANOUS_GATE_REMOTE_CHILD;
        delete env.KUBERNETES_SERVICE_HOST;

        return { legRoot, testFile, ranMarker, env };
      };

      // Scene 1: HQ host with reachable remote -> rejects bun test <file> and test:deterministic, prints remote command
      const hq = setupLeg('hq-reject', { localHost: HQ_HOST, sshReachable: true });
      const hqBun = spawnSync(process.execPath, ['test', '--preload', PRELOAD, hq.testFile], {
        cwd: REPO, env: hq.env, encoding: 'utf8', timeout: 30_000,
      });
      const hqDetReports: string[] = [];
      let hqDetSpawned = 0;
      const hqDetRc = await runDeterministicTests({
        cwd: REPO,
        argv: ['--dots'],
        env: hq.env,
        report: (m) => hqDetReports.push(m),
        gitConfig: () => 'false\0',
        checkHqDoor: (input) => evaluateHqTestDoor(input, {
          localHostName: () => HQ_HOST,
          osHostName: () => HQ_HOST,
          probeHost: () => true,
        }),
        spawn: () => { hqDetSpawned++; return { exited: Promise.resolve(0), kill: () => true }; },
      });

      const expectedBunPrefix = 'eln offload run -- bun test ';
      const expectedDetCmd = 'eln offload run -- bun run test:deterministic';
      ctx.recorder.event('hq-reject', {
        bunRc: hqBun.status,
        bunRan: existsSync(hq.ranMarker),
        detRc: hqDetRc,
        detSpawned: hqDetSpawned,
      });
      if (
        hqBun.status !== 2
        || existsSync(hq.ranMarker)
        || !hqBun.stderr.includes(expectedBunPrefix)
        || !hqBun.stderr.includes(hq.testFile)
        || hqDetRc !== 2
        || hqDetSpawned !== 0
        || !hqDetReports.join('\n').includes(expectedDetCmd)
      ) {
        return simWorldFailure('hq-reject', `bunRc=${hqBun.status} detRc=${hqDetRc} stderr=${hqBun.stderr}`);
      }

      // Scene 2: Remote-role host -> runs bun test <file> and test:deterministic unchanged
      const rem = setupLeg('remote-allow', { localHost: REMOTE_HOST, sshReachable: true });
      const remBun = spawnSync(process.execPath, ['test', '--preload', PRELOAD, rem.testFile], {
        cwd: REPO, env: rem.env, encoding: 'utf8', timeout: 30_000,
      });
      const remDetReports: string[] = [];
      let remDetSpawned = 0;
      const remDetRc = await runDeterministicTests({
        cwd: REPO,
        argv: ['--dots'],
        env: rem.env,
        report: (m) => remDetReports.push(m),
        deriveCdpPatterns: () => [],
        deriveMockModuleFiles: () => [],
        deriveTestFiles: () => [rem.testFile],
        gitConfig: () => 'false\0',
        checkHqDoor: (input) => evaluateHqTestDoor(input, {
          localHostName: () => REMOTE_HOST,
          osHostName: () => REMOTE_HOST,
          probeHost: () => true,
        }),
        spawn: () => { remDetSpawned++; return { exited: Promise.resolve(0), kill: () => true }; },
      });

      ctx.recorder.event('remote-allow', {
        bunRc: remBun.status,
        bunRan: existsSync(rem.ranMarker),
        detRc: remDetRc,
        detSpawned: remDetSpawned,
      });
      if (
        remBun.status !== 0
        || !existsSync(rem.ranMarker)
        || remBun.stderr.includes('[hq-test-door]')
        || remDetRc !== 0
        || remDetSpawned !== 1
        || remDetReports.join('\n').includes('[hq-test-door]')
      ) {
        return simWorldFailure('remote-allow', `bunRc=${remBun.status} detRc=${remDetRc} stderr=${remBun.stderr}`);
      }

      // Scene 3: HQ host when all remotes are unreachable -> proceeds with reason recorded
      const fb = setupLeg('hq-fallback', { localHost: HQ_HOST, sshReachable: false });
      const fbBun = spawnSync(process.execPath, ['test', '--preload', PRELOAD, fb.testFile], {
        cwd: REPO, env: fb.env, encoding: 'utf8', timeout: 30_000,
      });
      const fbDetReports: string[] = [];
      let fbDetSpawned = 0;
      const fbDetRc = await runDeterministicTests({
        cwd: REPO,
        argv: ['--dots'],
        env: fb.env,
        report: (m) => fbDetReports.push(m),
        deriveCdpPatterns: () => [],
        deriveMockModuleFiles: () => [],
        deriveTestFiles: () => [fb.testFile],
        gitConfig: () => 'false\0',
        checkHqDoor: (input) => evaluateHqTestDoor(input, {
          localHostName: () => HQ_HOST,
          osHostName: () => HQ_HOST,
          probeHost: () => false,
        }),
        spawn: () => { fbDetSpawned++; return { exited: Promise.resolve(0), kill: () => true }; },
      });

      const expectedReason = `all remote test-run hosts unreachable (${REMOTE_HOST})`;
      ctx.recorder.event('hq-fallback', {
        bunRc: fbBun.status,
        bunRan: existsSync(fb.ranMarker),
        detRc: fbDetRc,
        detSpawned: fbDetSpawned,
      });
      if (
        fbBun.status !== 0
        || !existsSync(fb.ranMarker)
        || !fbBun.stderr.includes(expectedReason)
        || fbDetRc !== 0
        || fbDetSpawned !== 1
        || !fbDetReports.join('\n').includes(expectedReason)
      ) {
        return simWorldFailure('hq-fallback', `bunRc=${fbBun.status} detRc=${fbDetRc} stderr=${fbBun.stderr}`);
      }

      return { ok: true };
    },
  },
];
