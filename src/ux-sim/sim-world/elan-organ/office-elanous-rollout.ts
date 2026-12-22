// OFFICE-ELANOUS-ROLLOUT — Windows sub-captain deploys signed Elanous desktop from official update feed to N PCs via PowerShell remoting
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, kidOf } from '../../../../apps/desktop/src/doctor-remedy.js';
import { generateElectronUpdaterFeed } from '../../../../apps/desktop/src/win-sign-update.js';
import type { FeedFetch } from '../../../../apps/desktop/src/feed-pointer.js';
import { deployElanousRollout, type RolloutTarget } from '../../../office/elanous-rollout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-ELANOUS-ROLLOUT',
    title: 'Windows sub-captain deploys signed Elanous desktop from official update feed to N PCs via PowerShell remoting',
    async run(ctx) {
      const feedRoot = join(ctx.universeRoot, 'official-feed');
      const stagingDir = join(ctx.universeRoot, 'admin-staging');
      const devicesRoot = join(ctx.universeRoot, 'devices');
      mkdirSync(feedRoot, { recursive: true });
      mkdirSync(devicesRoot, { recursive: true });

      const version = '0.4.24';
      const publisher = 'CN=Elanous Inc., O=Elanous Inc., C=KR';
      const exeName = 'Elanous-Desktop-Setup-0.4.24-x64.exe';
      const exePath = join(feedRoot, exeName);
      const signedInstallerBytes = Buffer.from('MZ-ELANOUS-DESKTOP-0.4.24::SIG::CN=Elanous Inc., O=Elanous Inc., C=KR');
      writeFileSync(exePath, signedInstallerBytes);
      const expectedSha256 = createHash('sha256').update(signedInstallerBytes).digest('hex').toUpperCase();
      const { yaml: latestYml } = generateElectronUpdaterFeed({
        version,
        artifactPath: exePath,
        releaseDate: '2026-12-22T01:00:00.000Z',
      });

      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      const kid = kidOf(spki);

      const officialFeedBase = 'https://updates.elanous.ai/feed/';
      const pointerJson = (() => {
        const unsigned = {
          v: 1,
          kid,
          published_at: '2026-12-22T01:00:00.000Z',
          channels: {
            stable: {
              version,
              win32: {
                app: 'elanous',
                version,
                signature: 'valid',
                timestamped: true,
                sha256: expectedSha256.toLowerCase(),
                publisherName: publisher,
                url: `${officialFeedBase}stable/win-x64/${exeName}`,
              },
            },
          },
        };
        const signature = sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
        return JSON.stringify({ ...unsigned, signature });
      })();

      // Network-zero official update feed transport backed by artifacts in ctx.universeRoot.
      const feedFetch: FeedFetch = async (input, init) => {
        assert.equal(init?.redirect, 'error', 'feed requests must refuse redirects');
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === `${officialFeedBase}pointer.json`) {
          return new Response(pointerJson, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (url === `${officialFeedBase}stable/win-x64/latest.yml`) {
          return new Response(latestYml, { status: 200, headers: { 'content-type': 'text/yaml' } });
        }
        if (url === `${officialFeedBase}stable/win-x64/${exeName}`) {
          return new Response(readFileSync(exePath), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
        }
        return new Response('not found', { status: 404 });
      };

      const targets: readonly RolloutTarget[] = [
        { id: 'pc-1', host: '10.30.0.101' },
        { id: 'pc-2', host: '10.30.0.102' },
        { id: 'pc-3', host: '10.30.0.103' },
        { id: 'pc-4', host: '10.30.0.104' },
      ];

      // 1. Signature verification gate before execution: invalid signature refuses before PowerShell remoting runs.
      let blockedRemotingCalls = 0;
      const rejected = await deployElanousRollout({
        targets,
        stagingDir: join(stagingDir, 'rejected'),
        expectedPublisher: publisher,
        trustedKeys: [{ kid, spki }],
        fetch: feedFetch,
        verifySignature: async () => ({ valid: false, reason: 'untrusted authenticode signature' }),
        runPowerShell: async () => {
          blockedRemotingCalls++;
          return '';
        },
      });
      assert.equal(rejected.status, 'rejected', `expected rejected, got ${rejected.status} (${rejected.reason})`);
      assert.equal(rejected.signatureVerified, false, 'expected signatureVerified=false');
      assert.equal(rejected.reason, 'signature-invalid', `expected signature-invalid, got ${rejected.reason}`);
      assert.equal(blockedRemotingCalls, 0, 'expected 0 remoting calls on rejected');
      assert.deepEqual(rejected.counts, { total: 4, succeeded: 0, unreachable: 0, failed: 4 });

      // 2. Real fan-out through PowerShell remoting seam against fake Windows PC devices in ctx.universeRoot.
      let capturedArgs: string[] = [];
      const report = await deployElanousRollout({
        targets,
        stagingDir: join(stagingDir, 'live'),
        expectedPublisher: publisher,
        trustedKeys: [{ kid, spki }],
        transport: 'kerberos',
        configurationName: 'Elanous.SubCaptain',
        throttleLimit: 2,
        env: { SYSTEMROOT: 'C:\\Windows', PSModulePath: 'C:\\LegacyPath' },
        fetch: feedFetch,
        verifySignature: async (stagedPath, expectedPub) => {
          const ok = readFileSync(stagedPath, 'utf8').includes(`::SIG::${expectedPub}`);
          return ok ? { valid: true, publisher: expectedPub, timestamped: true } : { valid: false, reason: 'invalid sig' };
        },
        runPowerShell: async (_file, args, env) => {
          capturedArgs = args;
          assert.equal(env.PSModulePath, undefined);
          const installerPath = args[args.indexOf('-InstallerPath') + 1]!;
          const shaArg = args[args.indexOf('-ExpectedSha256') + 1]!;
          const pubArg = args[args.indexOf('-ExpectedPublisher') + 1]!;
          const stagedBytes = readFileSync(installerPath);
          assert.equal(createHash('sha256').update(stagedBytes).digest('hex').toUpperCase(), shaArg);
          assert.ok(stagedBytes.toString('utf8').includes(`::SIG::${pubArg}`));

          const pushedTargets = JSON.parse(env.ELANOUS_ROLLOUT_TARGETS ?? '[]') as RolloutTarget[];
          return pushedTargets.map((t) => {
            const pcDir = join(devicesRoot, t.id);
            mkdirSync(pcDir, { recursive: true });
            if (t.id === 'pc-3') {
              return JSON.stringify({
                targetId: t.id, host: t.host, status: 'unreachable', stage: 'connect',
                reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false,
              });
            }
            if (t.id === 'pc-4') {
              writeFileSync(join(pcDir, 'failed.json'), JSON.stringify({ exitCode: 1603 }));
              return JSON.stringify({
                targetId: t.id, host: t.host, status: 'failed', stage: 'install',
                reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true,
              });
            }
            writeFileSync(join(pcDir, 'installed.json'), JSON.stringify({ version: '0.4.24', sha256: shaArg }));
            return JSON.stringify({
              targetId: t.id, host: t.host, status: 'succeeded', stage: 'complete',
              reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24',
            });
          }).join('\n');
        },
      });

      assert.equal(report.status, 'partial', `expected partial, got ${report.status} (${report.reason})`);
      assert.equal(report.signatureVerified, true, 'expected signatureVerified=true');
      assert.equal(report.version, '0.4.24', `expected version 0.4.24, got ${report.version}`);
      assert.equal(report.installerName, 'Elanous-Desktop-Setup-0.4.24-x64.exe', 'expected installerName');
      assert.equal(report.sha256, expectedSha256, 'expected sha256 match');
      assert.equal(report.feedUrl, `${officialFeedBase}stable/win-x64/${exeName}`);
      assert.deepEqual(report.counts, { total: 4, succeeded: 2, unreachable: 1, failed: 1 });
      assert.deepEqual(report.targets, [
        { id: 'pc-1', host: '10.30.0.101', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' },
        { id: 'pc-2', host: '10.30.0.102', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' },
        { id: 'pc-3', host: '10.30.0.103', status: 'unreachable', stage: 'connect', reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false },
        { id: 'pc-4', host: '10.30.0.104', status: 'failed', stage: 'install', reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true },
      ]);

      assert.ok(capturedArgs.includes('-ExecutionPolicy') && capturedArgs.includes('RemoteSigned'));
      assert.ok(capturedArgs.some((a) => a.endsWith('win-rollout-fanout.ps1')));
      assert.ok(capturedArgs.includes('-Transport') && capturedArgs.includes('kerberos'));
      assert.ok(capturedArgs.includes('-ConfigurationName') && capturedArgs.includes('Elanous.SubCaptain'));
      assert.ok(capturedArgs.includes('-ThrottleLimit') && capturedArgs.includes('2'));
      assert.equal(existsSync(join(devicesRoot, 'pc-1', 'installed.json')), true);
      assert.equal(existsSync(join(devicesRoot, 'pc-2', 'installed.json')), true);
      assert.equal(existsSync(join(devicesRoot, 'pc-3', 'installed.json')), false);
      assert.equal(existsSync(join(devicesRoot, 'pc-4', 'failed.json')), true);

      ctx.recorder.event('office.rollout', {
        status: report.status,
        counts: report.counts,
        signatureVerified: report.signatureVerified,
        rejectedReason: rejected.reason,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: report.counts.succeeded,
        hints: 0,
        calls: 1,
      });
      return { ok: true };
    },
  },
];
