import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import {
  buildJeaRegistrationScript,
  loadJeaOnboardPolicy,
  onboardJeaEndpointCard,
  renderJeaRegistrationScript,
  verifyJeaEndpoint,
  verifySignedJeaScript,
  type JeaScriptSignature,
  type TrustedJeaSigner,
  type WinRmEndpointPort,
  type WinRmEndpointProbe,
} from './jea-endpoint-onboard.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const trustedPublicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const trustedThumbprint = 'A'.repeat(40);
const trustedSigners: readonly TrustedJeaSigner[] = [
  { thumbprint: trustedThumbprint, publicKeyPem: trustedPublicKeyPem, label: 'test-trusted-signer' },
];

function createValidSignature(policy = loadJeaOnboardPolicy()): JeaScriptSignature {
  const script = renderJeaRegistrationScript(policy);
  const sha256 = createHash('sha256').update(script, 'utf8').digest('hex');
  const signature = sign('sha256', Buffer.from(script, 'utf8'), privateKey).toString('base64');
  return {
    signed: true,
    signerThumbprint: trustedThumbprint,
    sha256,
    signature,
    trustedSigners,
  };
}

const validSignature: JeaScriptSignature = createValidSignature();

function fakePort(probes: Record<string, WinRmEndpointProbe | Error>): WinRmEndpointPort {
  return {
    async probeEndpoint(pcHandle) {
      const entry = probes[pcHandle];
      if (entry instanceof Error) throw entry;
      if (!entry) {
        return {
          registered: false,
          transport: 'none',
          auth: 'none',
          port: null,
          sessionType: null,
          exposedFunctions: [],
        };
      }
      return entry;
    },
  };
}

const healthyProbe: WinRmEndpointProbe = {
  registered: true,
  transport: 'https',
  auth: 'kerberos',
  port: 5986,
  sessionType: 'RestrictedRemoteServer',
  exposedFunctions: ['Start-ElanousOfficeUnit', 'Get-ElanousOfficeReceipt', 'Stop-ElanousOfficeUnit'],
  exposedCmdlets: [],
  exposedAliases: [],
  exposedExternalCommands: [],
};

describe('OFFICE-JEA-ENDPOINT-ONBOARD-CARD', () => {
  test('provides a single onboarding card with a signed one-time admin script and verifies 3 allowed functions', async () => {
    const port = fakePort({
      'pc-01': healthyProbe,
      'pc-02': healthyProbe,
    });
    const card = await onboardJeaEndpointCard({
      pcHandles: ['pc-01', 'pc-02'],
      port,
      signature: validSignature,
    });

    expect(card.cardId).toBe('office-jea-endpoint-onboard');
    expect(card.singleCard).toBe(true);
    expect(card.status).toBe('ready');
    expect(card.color).toBe('green');
    expect(card.script.runOnceAdmin).toBe(true);
    expect(card.script.requiresElevation).toBe(true);
    expect(card.script.signed).toBe(true);
    expect(verifySignedJeaScript(card.script, trustedSigners)).toBe(true);
    expect(verifySignedJeaScript(card.script)).toBe(false);
    expect(card.script.script).toContain('Register-PSSessionConfiguration');
    expect(card.script.script).toContain('RestrictedRemoteServer');
    expect(card.verificationRow).toEqual({
      label: 'JEA endpoint restriction (3 functions only)',
      status: 'verified',
      color: 'green',
      expectedCount: 3,
      allowedFunctions: ['Start-ElanousOfficeUnit', 'Get-ElanousOfficeReceipt', 'Stop-ElanousOfficeUnit'],
      exactlyThreeFunctions: true,
      transport: 'https',
      auth: 'kerberos',
    });
    expect(card.usablePcHandles).toEqual(['pc-01', 'pc-02']);
    expect(card.unregisteredPcHandles).toEqual([]);
    expect(card.refusedPcHandles).toEqual([]);
  });

  test('clearly marks unregistered PCs without allowing fanout', async () => {
    const port = fakePort({
      'pc-01': healthyProbe,
      'pc-02': {
        registered: false,
        transport: 'none',
        auth: 'none',
        port: null,
        sessionType: null,
        exposedFunctions: [],
      },
    });
    const card = await onboardJeaEndpointCard({
      pcHandles: ['pc-01', 'pc-02'],
      port,
      signature: validSignature,
    });

    expect(card.status).toBe('needs-onboarding');
    expect(card.color).toBe('amber');
    expect(card.verificationRow.exactlyThreeFunctions).toBe(false);
    expect(card.unregisteredPcHandles).toEqual(['pc-02']);
    expect(card.usablePcHandles).toEqual(['pc-01']);
    expect(card.pcs[1]).toMatchObject({
      pcHandle: 'pc-02',
      registered: false,
      markedUnregistered: true,
      marker: 'unregistered',
      markerLabel: 'Unregistered PC',
      usable: false,
      refusalReason: 'unregistered',
    });
  });

  test('E1: refuses endpoint exposing extra commands and shows a red verification row', async () => {
    const port = fakePort({
      'pc-01': {
        ...healthyProbe,
        exposedFunctions: [
          'Start-ElanousOfficeUnit',
          'Get-ElanousOfficeReceipt',
          'Stop-ElanousOfficeUnit',
          'Invoke-Expression',
        ],
        exposedCmdlets: ['Get-Process'],
      },
    });
    const card = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port,
      signature: validSignature,
    });

    expect(card.status).toBe('refused');
    expect(card.color).toBe('red');
    expect(card.verificationRow.status).toBe('refused');
    expect(card.verificationRow.color).toBe('red');
    expect(card.verificationRow.exactlyThreeFunctions).toBe(false);
    expect(card.refusedPcHandles).toEqual(['pc-01']);
    expect(card.usablePcHandles).toEqual([]);
    expect(card.pcs[0]).toMatchObject({
      usable: false,
      marker: 'refused',
      refusalReason: 'extra-commands-exposed',
      verificationRow: {
        status: 'refused',
        color: 'red',
        exactlyThreeAllowed: false,
        extraCommands: ['Invoke-Expression', 'Get-Process'],
      },
    });
  });

  test('E2: refuses HTTP or non-Kerberos endpoints', async () => {
    const port = fakePort({
      'pc-http': { ...healthyProbe, transport: 'http', port: 5985 },
      'pc-ntlm': { ...healthyProbe, auth: 'ntlm' },
    });
    const card = await onboardJeaEndpointCard({
      pcHandles: ['pc-http', 'pc-ntlm'],
      port,
      signature: validSignature,
    });

    expect(card.status).toBe('refused');
    expect(card.color).toBe('red');
    expect(card.usablePcHandles).toEqual([]);
    expect(card.pcs[0]?.refusalReason).toBe('insecure-transport');
    expect(card.pcs[1]?.refusalReason).toBe('insecure-auth');
  });

  test('refuses unsigned script, missing port, secure desktop, and probe errors without leaking diagnostics', async () => {
    const unsigned = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({ 'pc-01': healthyProbe }),
      signature: { signed: false, signerThumbprint: null },
    });
    expect(unsigned.status).toBe('refused');
    expect(unsigned.color).toBe('red');
    expect(unsigned.usablePcHandles).toEqual([]);
    expect(unsigned.pcs[0]?.refusalReason).toBe('unsigned-script');

    const policy = loadJeaOnboardPolicy();
    const script = buildJeaRegistrationScript(validSignature, policy, trustedSigners);

    const noPort = await verifyJeaEndpoint('pc-01', undefined, script, policy, trustedSigners);
    expect(noPort.usable).toBe(false);
    expect(noPort.refusalReason).toBe('needs-WIN-PS-FANOUT-SUBCAPTAIN');

    const secure = await verifyJeaEndpoint(
      'pc-01',
      fakePort({ 'pc-01': { ...healthyProbe, secureDesktop: true } }),
      script,
      policy,
      trustedSigners,
    );
    expect(secure.usable).toBe(false);
    expect(secure.marker).toBe('needs-human');
    expect(secure.refusalReason).toBe('needs-human');

    const probeErr = await verifyJeaEndpoint(
      'pc-01',
      fakePort({ 'pc-01': new Error('secret-private-host-diagnostic') }),
      script,
      policy,
      trustedSigners,
    );
    expect(probeErr.usable).toBe(false);
    expect(probeErr.refusalReason).toBe('probe-failed');
    expect(JSON.stringify(probeErr)).not.toContain('secret-private-host-diagnostic');
  });

  test('rejects metadata-only, hash-only, untrusted-signer, and tampered script signatures', async () => {
    const policy = loadJeaOnboardPolicy();
    const rawScript = renderJeaRegistrationScript(policy);
    const sha256 = createHash('sha256').update(rawScript, 'utf8').digest('hex');

    const metadataOnly = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({ 'pc-01': healthyProbe }),
      signature: { signed: true, signerThumbprint: trustedThumbprint, trustedSigners },
    });
    expect(metadataOnly.status).toBe('refused');
    expect(metadataOnly.color).toBe('red');
    expect(metadataOnly.script.signed).toBe(false);
    expect(metadataOnly.pcs[0]?.refusalReason).toBe('unsigned-script');

    const hashOnly = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({ 'pc-01': healthyProbe }),
      signature: { signed: true, signerThumbprint: trustedThumbprint, sha256, trustedSigners },
    });
    expect(hashOnly.status).toBe('refused');
    expect(hashOnly.script.signed).toBe(false);
    expect(hashOnly.pcs[0]?.refusalReason).toBe('unsigned-script');

    const untrustedPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const untrustedSig = sign('sha256', Buffer.from(rawScript, 'utf8'), untrustedPair.privateKey).toString('base64');
    const untrusted = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({ 'pc-01': healthyProbe }),
      signature: {
        signed: true,
        signerThumbprint: 'C'.repeat(40),
        sha256,
        signature: untrustedSig,
        trustedSigners,
      },
    });
    expect(untrusted.status).toBe('refused');
    expect(untrusted.script.signed).toBe(false);
    expect(untrusted.pcs[0]?.refusalReason).toBe('unsigned-script');

    const validBundle = buildJeaRegistrationScript(validSignature, policy, trustedSigners);
    expect(verifySignedJeaScript({ ...validBundle, script: `${validBundle.script}\n# tampered` }, trustedSigners)).toBe(
      false,
    );
  });

  test('fails closed with red status when command inventories are unavailable or aliases are exposed', async () => {
    const missingCmdlets = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({
        'pc-01': { ...healthyProbe, exposedCmdlets: undefined },
      }),
      signature: validSignature,
    });
    expect(missingCmdlets.status).toBe('refused');
    expect(missingCmdlets.color).toBe('red');
    expect(missingCmdlets.usablePcHandles).toEqual([]);
    expect(missingCmdlets.pcs[0]?.refusalReason).toBe('command-inventory-unavailable');

    const missingAliases = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({
        'pc-01': { ...healthyProbe, exposedAliases: undefined },
      }),
      signature: validSignature,
    });
    expect(missingAliases.status).toBe('refused');
    expect(missingAliases.color).toBe('red');
    expect(missingAliases.pcs[0]?.refusalReason).toBe('command-inventory-unavailable');

    const missingExternal = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({
        'pc-01': { ...healthyProbe, exposedExternalCommands: undefined },
      }),
      signature: validSignature,
    });
    expect(missingExternal.status).toBe('refused');
    expect(missingExternal.color).toBe('red');
    expect(missingExternal.pcs[0]?.refusalReason).toBe('command-inventory-unavailable');

    const extraAlias = await onboardJeaEndpointCard({
      pcHandles: ['pc-01'],
      port: fakePort({
        'pc-01': { ...healthyProbe, exposedAliases: ['iex'] },
      }),
      signature: validSignature,
    });
    expect(extraAlias.status).toBe('refused');
    expect(extraAlias.color).toBe('red');
    expect(extraAlias.usablePcHandles).toEqual([]);
    expect(extraAlias.pcs[0]?.refusalReason).toBe('extra-commands-exposed');
    expect(extraAlias.pcs[0]?.verificationRow.extraCommands).toEqual(['iex']);
  });
});
