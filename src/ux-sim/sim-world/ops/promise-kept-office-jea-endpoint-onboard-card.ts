// PROMISE-KEPT-OFFICE-JEA-ENDPOINT-ONBOARD-CARD — JEA endpoint onboard card verifies trusted signature and complete command inventories
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildJeaRegistrationScript,
  onboardJeaEndpointCard,
  verifySignedJeaScript,
  type JeaScriptSignature,
  type TrustedJeaSigner,
  type WinRmEndpointPort,
  type WinRmEndpointProbe,
} from '../../../office/jea-endpoint-onboard.js';
import type { SimWorldScenario } from '../types.js';

const EXPECTED_FUNCTIONS = ['Start-ElanousOfficeUnit', 'Get-ElanousOfficeReceipt', 'Stop-ElanousOfficeUnit'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
    title: 'JEA endpoint onboard card verifies trusted signature and complete command inventories',
    async run(ctx) {
      const devicesDir = join(ctx.universeRoot, 'fake-winrm-devices');
      mkdirSync(devicesDir, { recursive: true });

      const writeDevice = (handle: string, probe: WinRmEndpointProbe) => {
        writeFileSync(join(devicesDir, `${handle}.json`), JSON.stringify(probe, null, 2) + '\n', 'utf8');
      };
      const readDevice = (handle: string): WinRmEndpointProbe =>
        JSON.parse(readFileSync(join(devicesDir, `${handle}.json`), 'utf8')) as WinRmEndpointProbe;

      const port: WinRmEndpointPort = {
        async probeEndpoint(pcHandle) {
          return readDevice(pcHandle);
        },
      };

      const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const untrustedKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const thumbprint = 'D'.repeat(40);
      const trustedSigners: readonly TrustedJeaSigner[] = [
        {
          thumbprint,
          publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
          label: 'promise-kept-trusted-signer',
        },
      ];

      const rawScript = buildJeaRegistrationScript({ signed: false, signerThumbprint: null }).script;
      const scriptSha256 = createHash('sha256').update(rawScript, 'utf8').digest('hex');
      const trustedSignature: JeaScriptSignature = {
        signed: true,
        signerThumbprint: thumbprint,
        sha256: scriptSha256,
        signature: sign('sha256', Buffer.from(rawScript, 'utf8'), privateKey).toString('base64'),
        trustedSigners,
      };

      const seedHealthy: WinRmEndpointProbe = {
        registered: true,
        transport: 'https',
        auth: 'kerberos',
        port: 5986,
        sessionType: 'RestrictedRemoteServer',
        exposedFunctions: [...EXPECTED_FUNCTIONS],
        exposedCmdlets: [],
        exposedAliases: [],
        exposedExternalCommands: [],
      };
      const seedUnregistered: WinRmEndpointProbe = {
        registered: false,
        transport: 'none',
        auth: 'none',
        port: null,
        sessionType: null,
        exposedFunctions: [],
      };

      writeDevice('pc-1', seedHealthy);
      writeDevice('pc-2', seedUnregistered);
      writeDevice('pc-missing-cmdlets', { ...seedHealthy, exposedCmdlets: undefined });
      writeDevice('pc-missing-aliases', { ...seedHealthy, exposedAliases: undefined });
      writeDevice('pc-missing-external', { ...seedHealthy, exposedExternalCommands: undefined });
      writeDevice('pc-extra-alias', { ...seedHealthy, exposedAliases: ['iex'] });
      writeDevice('pc-extra-cmd', {
        ...seedHealthy,
        exposedFunctions: [...EXPECTED_FUNCTIONS, 'Invoke-Mimikatz'],
        exposedCmdlets: ['Get-Process'],
      });
      writeDevice('pc-http', { ...seedHealthy, transport: 'http', port: 5985 });
      writeDevice('pc-ntlm', { ...seedHealthy, auth: 'ntlm' });

      // C1a: metadata-only, hash-only, and untrusted-signer signatures must NOT be labeled signed.
      const metadataOnly = await onboardJeaEndpointCard({
        pcHandles: ['pc-1'],
        port,
        signature: { signed: true, signerThumbprint: thumbprint, trustedSigners },
      });
      assert.equal(metadataOnly.script.signed, false);
      assert.equal(metadataOnly.status, 'refused');
      assert.equal(metadataOnly.color, 'red');
      assert.deepEqual(metadataOnly.usablePcHandles, []);
      assert.equal(metadataOnly.pcs[0]?.refusalReason, 'unsigned-script');

      const hashOnly = await onboardJeaEndpointCard({
        pcHandles: ['pc-1'],
        port,
        signature: { signed: true, signerThumbprint: thumbprint, sha256: scriptSha256, trustedSigners },
      });
      assert.equal(hashOnly.script.signed, false);
      assert.equal(hashOnly.status, 'refused');
      assert.equal(hashOnly.pcs[0]?.refusalReason, 'unsigned-script');

      const untrusted = await onboardJeaEndpointCard({
        pcHandles: ['pc-1'],
        port,
        signature: {
          signed: true,
          signerThumbprint: 'E'.repeat(40),
          sha256: scriptSha256,
          signature: sign('sha256', Buffer.from(rawScript, 'utf8'), untrustedKeys.privateKey).toString('base64'),
          trustedSigners,
        },
      });
      assert.equal(untrusted.script.signed, false);
      assert.equal(untrusted.status, 'refused');
      assert.equal(untrusted.pcs[0]?.refusalReason, 'unsigned-script');

      // C1b: trusted signed script guides one-time admin onboarding, then verifies 3 allowed functions only.
      const initial = await onboardJeaEndpointCard({
        pcHandles: ['pc-1', 'pc-2'],
        port,
        signature: trustedSignature,
      });
      assert.equal(initial.script.signed, true);
      assert.equal(verifySignedJeaScript(initial.script, trustedSigners), true);
      assert.equal(initial.script.runOnceAdmin, true);
      assert.equal(initial.script.requiresElevation, true);
      assert.equal(initial.status, 'needs-onboarding');
      assert.equal(initial.color, 'amber');
      assert.deepEqual(initial.unregisteredPcHandles, ['pc-2']);
      assert.deepEqual(initial.usablePcHandles, ['pc-1']);

      writeDevice('pc-2', seedHealthy);
      const verified = await onboardJeaEndpointCard({
        pcHandles: ['pc-1', 'pc-2'],
        port,
        signature: trustedSignature,
      });
      assert.equal(verified.status, 'ready');
      assert.equal(verified.color, 'green');
      assert.equal(verified.verificationRow.exactlyThreeFunctions, true);
      assert.deepEqual(verified.usablePcHandles, ['pc-1', 'pc-2']);
      assert.deepEqual(verified.verificationRow.allowedFunctions, [...EXPECTED_FUNCTIONS]);

      // E1: missing inventories fail closed with red status; extra aliases/cmdlets/functions are refused.
      for (const handle of ['pc-missing-cmdlets', 'pc-missing-aliases', 'pc-missing-external']) {
        const missingInv = await onboardJeaEndpointCard({
          pcHandles: [handle],
          port,
          signature: trustedSignature,
        });
        assert.equal(missingInv.status, 'refused');
        assert.equal(missingInv.color, 'red');
        assert.deepEqual(missingInv.usablePcHandles, []);
        assert.equal(missingInv.pcs[0]?.refusalReason, 'command-inventory-unavailable');
      }

      const extraAlias = await onboardJeaEndpointCard({
        pcHandles: ['pc-extra-alias'],
        port,
        signature: trustedSignature,
      });
      assert.equal(extraAlias.status, 'refused');
      assert.equal(extraAlias.color, 'red');
      assert.deepEqual(extraAlias.usablePcHandles, []);
      assert.equal(extraAlias.pcs[0]?.refusalReason, 'extra-commands-exposed');
      assert.deepEqual(extraAlias.pcs[0]?.verificationRow.extraCommands, ['iex']);

      const extraCmd = await onboardJeaEndpointCard({
        pcHandles: ['pc-extra-cmd'],
        port,
        signature: trustedSignature,
      });
      assert.equal(extraCmd.status, 'refused');
      assert.equal(extraCmd.color, 'red');
      assert.equal(extraCmd.pcs[0]?.refusalReason, 'extra-commands-exposed');

      // E2: HTTPS/Kerberos enforcement remains intact.
      const insecure = await onboardJeaEndpointCard({
        pcHandles: ['pc-http', 'pc-ntlm'],
        port,
        signature: trustedSignature,
      });
      assert.equal(insecure.status, 'refused');
      assert.equal(insecure.color, 'red');
      assert.deepEqual(insecure.usablePcHandles, []);
      assert.equal(insecure.pcs[0]?.refusalReason, 'insecure-transport');
      assert.equal(insecure.pcs[1]?.refusalReason, 'insecure-auth');

      ctx.recorder.event('office.jea-onboard.promise-kept', {
        cell: 'PROMISE-KEPT-OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
        verifiedUsable: verified.usablePcHandles.length,
        metadataRefused: metadataOnly.refusedPcHandles.length,
        extraAliasRefused: extraAlias.refusedPcHandles.length,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 6,
        completed: 6,
        hints: 0,
        calls: 11,
        costUsd: 0,
        timeMs: 1,
      });

      return { ok: true };
    },
  },
];
