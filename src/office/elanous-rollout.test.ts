import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, kidOf } from '../../apps/desktop/src/doctor-remedy.js';
import { generateElectronUpdaterFeed } from '../../apps/desktop/src/win-sign-update.js';
import {
  buildRolloutRemoteArgs,
  deployElanousRollout,
  normalizeRolloutTargets,
  parseRemoteTargetReports,
  type RolloutTarget,
} from './elanous-rollout.js';

const roots: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createSignedFeedFixture(opts?: { tamperExe?: boolean; badPointerSig?: boolean; untimestampedSig?: boolean }) {
  const root = scratch('elanous-rollout-feed-');
  const distDir = join(root, 'dist');
  mkdirSync(distDir, { recursive: true });
  const version = '0.4.24';
  const publisher = 'CN=Elanous Inc., O=Elanous Inc., C=KR';
  const exeName = `Elanous-Desktop-Setup-${version}-x64.exe`;
  const exePath = join(distDir, exeName);
  const signedBody = Buffer.from(`MZ-ELANOUS-DESKTOP-${version}::SIG::${publisher}`);
  writeFileSync(exePath, signedBody);

  const sha256 = createHash('sha256').update(signedBody).digest('hex');
  const { yaml } = generateElectronUpdaterFeed({
    version,
    artifactPath: exePath,
    releaseDate: '2026-12-22T01:00:00.000Z',
  });

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const kid = kidOf(spki);

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req: Request): Response {
      const url = new URL(req.url);
      const base = `${url.origin}/`;
      if (url.pathname === '/pointer.json') {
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
                sha256,
                publisherName: publisher,
                url: `${base}stable/win-x64/${exeName}`,
              },
            },
          },
        };
        const sig = opts?.badPointerSig
          ? Buffer.from('tampered-signature').toString('base64')
          : sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
        return Response.json({ ...unsigned, signature: sig });
      }
      if (url.pathname === '/stable/win-x64/latest.yml') {
        return new Response(yaml, { headers: { 'content-type': 'text/yaml' } });
      }
      if (url.pathname === `/stable/win-x64/${exeName}`) {
        const payload = opts?.tamperExe ? Buffer.from('TAMPERED-BINARY') : signedBody;
        return new Response(payload, { headers: { 'content-type': 'application/octet-stream' } });
      }
      return new Response('not found', { status: 404 });
    },
  });

  return {
    root,
    version,
    publisher,
    exeName,
    sha256,
    feedBaseUrl: `http://127.0.0.1:${server.port}/`,
    trustedKeys: [{ kid, spki }],
    verifier: async (stagedPath: string, expectedPublisher: string) => {
      const content = readFileSync(stagedPath, 'utf8');
      if (!content.includes(`::SIG::${expectedPublisher}`)) {
        return { valid: false, reason: 'missing authenticode marker' };
      }
      return { valid: true, publisher: expectedPublisher, timestamped: !opts?.untimestampedSig };
    },
    stop: () => server.stop(true),
  };
}

describe('OFFICE-ELANOUS-ROLLOUT — Windows sub-captain PowerShell remoting rollout', () => {
  test('pushes verified official-feed installer via PowerShell remoting and reports succeeded, unreachable, and failed per target', async () => {
    const feed = createSignedFeedFixture();
    const stagingDir = scratch('elanous-rollout-stage-');
    const capturedCalls: { file: string; args: string[]; env: NodeJS.ProcessEnv; targetsEnv: RolloutTarget[] }[] = [];

    try {
      const targets: RolloutTarget[] = [
        { id: 'pc-alpha', host: '10.20.0.11' },
        { id: 'pc-beta', host: '10.20.0.12' },
        { id: 'pc-gamma', host: '10.20.0.13' },
        { id: 'pc-delta', host: '10.20.0.14' },
      ];

      const report = await deployElanousRollout({
        targets,
        stagingDir,
        feedBaseUrl: feed.feedBaseUrl,
        expectedPublisher: feed.publisher,
        trustedKeys: feed.trustedKeys,
        transport: 'https',
        configurationName: 'Elanous.SubCaptain',
        throttleLimit: 2,
        port: 5986,
        env: { SYSTEMROOT: 'C:\\Windows', PSModulePath: 'C:\\BadModulePath' },
        verifySignature: feed.verifier,
        runPowerShell: async (file, args, env) => {
          const targetsEnv = JSON.parse(env.ELANOUS_ROLLOUT_TARGETS ?? '[]') as RolloutTarget[];
          capturedCalls.push({ file, args, env, targetsEnv });
          const installerArgIdx = args.indexOf('-InstallerPath');
          expect(installerArgIdx).toBeGreaterThan(-1);
          expect(existsSync(args[installerArgIdx + 1]!)).toBe(true);

          return [
            JSON.stringify({ targetId: 'pc-alpha', host: '10.20.0.11', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' }),
            JSON.stringify({ targetId: 'pc-beta', host: '10.20.0.12', status: 'unreachable', stage: 'connect', reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false }),
            JSON.stringify({ targetId: 'pc-gamma', host: '10.20.0.13', status: 'failed', stage: 'install', reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true }),
            JSON.stringify({ targetId: 'pc-delta', host: '10.20.0.14', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' }),
          ].join('\n');
        },
      });

      expect(report.status).toBe('partial');
      expect(report.signatureVerified).toBe(true);
      expect(report.version).toBe('0.4.24');
      expect(report.installerName).toBe('Elanous-Desktop-Setup-0.4.24-x64.exe');
      expect(report.sha256).toBe(feed.sha256.toUpperCase());
      expect(report.counts).toEqual({ total: 4, succeeded: 2, unreachable: 1, failed: 1 });
      expect(report.targets).toEqual([
        { id: 'pc-alpha', host: '10.20.0.11', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' },
        { id: 'pc-beta', host: '10.20.0.12', status: 'unreachable', stage: 'connect', reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false },
        { id: 'pc-gamma', host: '10.20.0.13', status: 'failed', stage: 'install', reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true },
        { id: 'pc-delta', host: '10.20.0.14', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: '0.4.24' },
      ]);

      expect(capturedCalls).toHaveLength(1);
      const call = capturedCalls[0]!;
      expect(call.args).toContain('-ExecutionPolicy');
      expect(call.args).toContain('RemoteSigned');
      expect(call.args).toContain('-Transport');
      expect(call.args).toContain('https');
      expect(call.args).toContain('-ConfigurationName');
      expect(call.args).toContain('Elanous.SubCaptain');
      expect(call.args).toContain('-ThrottleLimit');
      expect(call.args).toContain('2');
      expect(call.args).toContain('-Port');
      expect(call.args).toContain('5986');
      expect(call.env.PSModulePath).toBeUndefined();
      expect(call.targetsEnv).toEqual(targets);
      // Staged installer is cleaned up after fan-out.
      expect(existsSync(join(stagingDir, feed.exeName))).toBe(false);
    } finally {
      feed.stop();
    }
  });

  test('fails closed before PowerShell remoting on untrusted feed pointer, tampered binary, or missing timestamp signature', async () => {
    for (const scenario of [
      { name: 'badPointerSig', opts: { badPointerSig: true }, expectedReason: 'untrusted-feed-pointer' },
      { name: 'tamperExe', opts: { tamperExe: true }, expectedReason: 'hash-mismatch' },
      { name: 'untimestampedSig', opts: { untimestampedSig: true }, expectedReason: 'signature-invalid' },
    ] as const) {
      const feed = createSignedFeedFixture(scenario.opts);
      const stagingDir = scratch(`elanous-rollout-${scenario.name}-`);
      let psCalls = 0;
      try {
        const report = await deployElanousRollout({
          targets: ['10.20.0.21', '10.20.0.22'],
          stagingDir,
          feedBaseUrl: feed.feedBaseUrl,
          expectedPublisher: feed.publisher,
          trustedKeys: feed.trustedKeys,
          verifySignature: feed.verifier,
          runPowerShell: async () => {
            psCalls++;
            return '';
          },
        });
        expect(report.status).toBe('rejected');
        expect(report.signatureVerified).toBe(false);
        expect(report.reason).toBe(scenario.expectedReason);
        expect(report.counts).toEqual({ total: 2, succeeded: 0, unreachable: 0, failed: 2 });
        expect(report.targets.every((t) => !t.verifiedBeforeExecution && t.status === 'failed')).toBe(true);
        expect(psCalls).toBe(0);
        expect(existsSync(join(stagingDir, feed.exeName))).toBe(false);
      } finally {
        feed.stop();
      }
    }
  });

  test('rejects unsafe target hosts, duplicate targets, invalid JEA names, and insecure feed URLs', async () => {
    expect(() => normalizeRolloutTargets(['pc1; calc.exe'])).toThrow(/Invalid target/);
    expect(() => normalizeRolloutTargets(['pc1', 'PC1'])).toThrow(/Duplicate target/);
    expect(() => buildRolloutRemoteArgs({
      fanoutScriptPath: 'C:\\a\\win-rollout-fanout.ps1',
      installerPath: 'C:\\a\\setup.exe',
      expectedSha256: 'a'.repeat(64),
      expectedPublisher: 'Elanous Inc.',
      expectedVersion: '0.4.24',
      transport: 'kerberos',
      configurationName: 'bad;cmd',
      throttleLimit: 4,
      operationTimeoutMs: 10000,
    }, true)).toThrow(/configurationName/);

    const stagingDir = scratch('elanous-rollout-http-');
    await expect(deployElanousRollout({
      targets: ['10.20.0.31'],
      stagingDir,
      feedBaseUrl: 'http://updates.example.invalid/feed/',
    })).rejects.toThrow(/https/);
  });

  test('parseRemoteTargetReports rejects unverified success claims and reports missing targets as failed', () => {
    const targets: RolloutTarget[] = [
      { id: 't1', host: '10.20.0.41' },
      { id: 't2', host: '10.20.0.42' },
    ];
    const parsed = parseRemoteTargetReports([
      JSON.stringify({ targetId: 't1', host: '10.20.0.41', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: false }),
      JSON.stringify({ targetId: 'forged', host: '10.20.0.99', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true }),
    ].join('\n'), targets, '0.4.24');

    expect(parsed).toEqual([
      { id: 't1', host: '10.20.0.41', status: 'failed', stage: 'verify', reason: 'signature-not-verified', exitCode: 0, verifiedBeforeExecution: false },
      { id: 't2', host: '10.20.0.42', status: 'failed', stage: 'install', reason: 'missing-target-report', exitCode: null, verifiedBeforeExecution: false },
    ]);
  });
});
