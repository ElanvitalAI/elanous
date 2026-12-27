// OFFICE-JEA-ENDPOINT-ONBOARD-CARD — JEA endpoint one-time admin onboarding card verifies 3-function restriction and marks unregistered PCs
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
    id: 'OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
    title: 'JEA endpoint one-time admin onboarding card verifies 3-function restriction and marks unregistered PCs',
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
      const trustedSigners: readonly TrustedJeaSigner[] = [
        {
          thumbprint: 'B'.repeat(40),
          publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
          label: 'sim-trusted-signer',
        },
      ];
      const rawScript = buildJeaRegistrationScript({ signed: false, signerThumbprint: null }).script;
      const signature: JeaScriptSignature = {
        signed: true,
        signerThumbprint: 'B'.repeat(40),
        sha256: createHash('sha256').update(rawScript, 'utf8').digest('hex'),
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

      writeDevice('role-win-test-1', seedHealthy);
      writeDevice('role-win-test-2', seedUnregistered);
      writeDevice('role-win-test-3', seedUnregistered);
      writeDevice('role-win-extra', {
        ...seedHealthy,
        exposedFunctions: [...EXPECTED_FUNCTIONS, 'Invoke-Mimikatz'],
        exposedCmdlets: ['Get-Process'],
      });
      writeDevice('role-win-http', { ...seedHealthy, transport: 'http', port: 5985 });
      writeDevice('role-win-ntlm', { ...seedHealthy, auth: 'ntlm' });
      writeDevice('role-win-secure', { ...seedUnregistered, secureDesktop: true });

      // 1. Initial onboarding card clearly marks unregistered PCs and ships the signed one-time admin script.
      const initial = await onboardJeaEndpointCard({
        pcHandles: ['role-win-test-1', 'role-win-test-2', 'role-win-test-3'],
        port,
        signature,
      });
      assert.equal(initial.cardId, 'office-jea-endpoint-onboard');
      assert.equal(initial.singleCard, true);
      assert.equal(initial.status, 'needs-onboarding');
      assert.equal(initial.color, 'amber');
      assert.equal(initial.script.runOnceAdmin, true);
      assert.equal(initial.script.signed, true);
      assert.equal(verifySignedJeaScript(initial.script, trustedSigners), true);
      assert.ok(initial.script.script.includes('Register-PSSessionConfiguration'));
      assert.ok(initial.script.script.includes('RestrictedRemoteServer'));
      assert.equal(initial.verificationRow.exactlyThreeFunctions, false);
      assert.deepEqual(initial.unregisteredPcHandles, ['role-win-test-2', 'role-win-test-3']);
      assert.deepEqual(initial.usablePcHandles, ['role-win-test-1']);
      assert.equal(initial.pcs[1]?.markedUnregistered, true);
      assert.equal(initial.pcs[1]?.marker, 'unregistered');
      assert.equal(initial.pcs[1]?.markerLabel, 'Unregistered PC');
      assert.equal(initial.pcs[1]?.usable, false);

      // 2. Administrator runs the signed script once on unregistered PCs; re-verification confirms 3 functions only.
      assert.equal(verifySignedJeaScript(initial.script, trustedSigners), true);
      writeDevice('role-win-test-2', seedHealthy);
      writeDevice('role-win-test-3', seedHealthy);
      const verified = await onboardJeaEndpointCard({
        pcHandles: ['role-win-test-1', 'role-win-test-2', 'role-win-test-3'],
        port,
        signature,
      });
      assert.equal(verified.status, 'ready');
      assert.equal(verified.color, 'green');
      assert.deepEqual(verified.unregisteredPcHandles, []);
      assert.deepEqual(verified.usablePcHandles, ['role-win-test-1', 'role-win-test-2', 'role-win-test-3']);
      assert.deepEqual(verified.verificationRow, {
        label: 'JEA endpoint restriction (3 functions only)',
        status: 'verified',
        color: 'green',
        expectedCount: 3,
        allowedFunctions: [...EXPECTED_FUNCTIONS],
        exactlyThreeFunctions: true,
        transport: 'https',
        auth: 'kerberos',
      });

      // 3. E1: extra commands exposed -> refuse to use, red row.
      const extra = await onboardJeaEndpointCard({
        pcHandles: ['role-win-extra'],
        port,
        signature,
      });
      assert.equal(extra.status, 'refused');
      assert.equal(extra.color, 'red');
      assert.equal(extra.verificationRow.status, 'refused');
      assert.equal(extra.verificationRow.color, 'red');
      assert.equal(extra.verificationRow.exactlyThreeFunctions, false);
      assert.deepEqual(extra.usablePcHandles, []);
      assert.deepEqual(extra.refusedPcHandles, ['role-win-extra']);
      assert.equal(extra.pcs[0]?.refusalReason, 'extra-commands-exposed');
      assert.deepEqual(extra.pcs[0]?.verificationRow.extraCommands, ['Invoke-Mimikatz', 'Get-Process']);

      // 4. E2: HTTP or non-Kerberos auth -> refuse.
      const insecure = await onboardJeaEndpointCard({
        pcHandles: ['role-win-http', 'role-win-ntlm'],
        port,
        signature,
      });
      assert.equal(insecure.status, 'refused');
      assert.equal(insecure.color, 'red');
      assert.deepEqual(insecure.usablePcHandles, []);
      assert.equal(insecure.pcs[0]?.refusalReason, 'insecure-transport');
      assert.equal(insecure.pcs[1]?.refusalReason, 'insecure-auth');

      // 5. Unsigned script, secure desktop (needs-human), and absent port fail closed.
      const unsigned = await onboardJeaEndpointCard({
        pcHandles: ['role-win-test-1'],
        port,
        signature: { signed: false, signerThumbprint: null },
      });
      assert.equal(unsigned.status, 'refused');
      assert.equal(unsigned.color, 'red');
      assert.equal(unsigned.pcs[0]?.refusalReason, 'unsigned-script');

      const secure = await onboardJeaEndpointCard({
        pcHandles: ['role-win-secure'],
        port,
        signature,
      });
      assert.equal(secure.status, 'needs-human');
      assert.equal(secure.color, 'red');
      assert.deepEqual(secure.needsHumanPcHandles, ['role-win-secure']);
      assert.deepEqual(secure.usablePcHandles, []);

      const noPort = await onboardJeaEndpointCard({
        pcHandles: ['role-win-test-1'],
        signature,
      });
      assert.equal(noPort.status, 'refused');
      assert.equal(noPort.pcs[0]?.refusalReason, 'needs-WIN-PS-FANOUT-SUBCAPTAIN');

      // 6. Promise-kept checks: metadata-only signature, missing inventories, and extra aliases fail closed.
      const metadataOnly = await onboardJeaEndpointCard({
        pcHandles: ['role-win-test-1'],
        port,
        signature: { signed: true, signerThumbprint: 'B'.repeat(40), trustedSigners },
      });
      assert.equal(metadataOnly.status, 'refused');
      assert.equal(metadataOnly.color, 'red');
      assert.equal(metadataOnly.script.signed, false);
      assert.equal(metadataOnly.pcs[0]?.refusalReason, 'unsigned-script');

      writeDevice('role-win-missing-inv', {
        ...seedHealthy,
        exposedCmdlets: undefined,
        exposedAliases: undefined,
      });
      const missingInv = await onboardJeaEndpointCard({
        pcHandles: ['role-win-missing-inv'],
        port,
        signature,
      });
      assert.equal(missingInv.status, 'refused');
      assert.equal(missingInv.color, 'red');
      assert.equal(missingInv.pcs[0]?.refusalReason, 'command-inventory-unavailable');

      writeDevice('role-win-alias', {
        ...seedHealthy,
        exposedAliases: ['iex'],
      });
      const extraAlias = await onboardJeaEndpointCard({
        pcHandles: ['role-win-alias'],
        port,
        signature,
      });
      assert.equal(extraAlias.status, 'refused');
      assert.equal(extraAlias.color, 'red');
      assert.equal(extraAlias.pcs[0]?.refusalReason, 'extra-commands-exposed');
      assert.deepEqual(extraAlias.pcs[0]?.verificationRow.extraCommands, ['iex']);

      ctx.recorder.event('office.jea-onboard.verified', {
        cell: 'OFFICE-JEA-ENDPOINT-ONBOARD-CARD',
        initialUnregistered: initial.unregisteredPcHandles.length,
        verifiedUsable: verified.usablePcHandles.length,
        extraRefused: extra.refusedPcHandles.length,
        insecureRefused: insecure.refusedPcHandles.length,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: 5,
        hints: 0,
        calls: 6,
        costUsd: 0,
        timeMs: 1,
      });

      return { ok: true };
    },
  },
];
