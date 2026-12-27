import { createHash, createPublicKey, verify } from 'node:crypto';
import policyRaw from '../../graphs/policies/office-jea-onboard.yaml';

const psIdentifier = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
const pcHandlePattern = /^[\w.:-]{1,120}$/;
const thumbprintPattern = /^[A-Fa-f0-9]{40,64}$/;

export interface JeaOnboardPolicy {
  readonly endpointName: string;
  readonly roleCapabilityName: string;
  readonly transport: 'https';
  readonly winrmPort: number;
  readonly auth: 'kerberos';
  readonly sessionType: 'RestrictedRemoteServer';
  readonly allowedFunctions: readonly [string, string, string];
}

export function loadJeaOnboardPolicy(raw: Record<string, unknown> = policyRaw): JeaOnboardPolicy {
  const endpointName = raw.endpoint_name;
  const roleCapabilityName = raw.role_capability_name;
  const transport = raw.transport;
  const winrmPort = raw.winrm_port;
  const auth = raw.auth;
  const sessionType = raw.session_type;
  const allowed = raw.allowed_functions;

  if (typeof endpointName !== 'string' || !psIdentifier.test(endpointName)) {
    throw new Error('Invalid JEA onboard policy: endpoint_name');
  }
  if (typeof roleCapabilityName !== 'string' || !psIdentifier.test(roleCapabilityName)) {
    throw new Error('Invalid JEA onboard policy: role_capability_name');
  }
  if (transport !== 'https') {
    throw new Error('Invalid JEA onboard policy: transport must be https');
  }
  if (typeof winrmPort !== 'number' || !Number.isInteger(winrmPort) || winrmPort < 1 || winrmPort > 65535) {
    throw new Error('Invalid JEA onboard policy: winrm_port');
  }
  if (auth !== 'kerberos') {
    throw new Error('Invalid JEA onboard policy: auth must be kerberos');
  }
  if (sessionType !== 'RestrictedRemoteServer') {
    throw new Error('Invalid JEA onboard policy: session_type');
  }
  if (!Array.isArray(allowed) || allowed.length !== 3
    || allowed.some(fn => typeof fn !== 'string' || !psIdentifier.test(fn))
    || new Set(allowed).size !== 3) {
    throw new Error('Invalid JEA onboard policy: allowed_functions must list 3 unique functions');
  }

  return {
    endpointName,
    roleCapabilityName,
    transport,
    winrmPort,
    auth,
    sessionType,
    allowedFunctions: [allowed[0] as string, allowed[1] as string, allowed[2] as string],
  };
}

export interface TrustedJeaSigner {
  readonly thumbprint: string;
  readonly publicKeyPem: string;
  readonly label?: string;
}

export interface JeaScriptSignature {
  readonly signed: boolean;
  readonly signerThumbprint: string | null;
  readonly sha256?: string;
  readonly signature?: string | null;
  readonly trustedSigners?: readonly TrustedJeaSigner[];
}

export interface JeaRegistrationScript {
  readonly endpointName: string;
  readonly roleCapabilityName: string;
  readonly transport: 'https';
  readonly port: number;
  readonly auth: 'kerberos';
  readonly sessionType: 'RestrictedRemoteServer';
  readonly allowedFunctions: readonly [string, string, string];
  readonly runOnceAdmin: true;
  readonly requiresElevation: true;
  readonly script: string;
  readonly sha256: string;
  readonly signed: boolean;
  readonly signerThumbprint: string | null;
  readonly signature: string | null;
}

/** Render the deterministic one-time administrator JEA endpoint registration script. */
export function renderJeaRegistrationScript(policy: JeaOnboardPolicy = loadJeaOnboardPolicy()): string {
  const fnList = policy.allowedFunctions.map(fn => `'${fn}'`).join(', ');
  return [
    '# Elanous JEA endpoint one-time administrator registration (HTTPS/Kerberos, 3 functions only)',
    "$ErrorActionPreference = 'Stop'",
    '$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())',
    'if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {',
    "  throw 'Administrator elevation is required once to register the JEA endpoint.'",
    '}',
    `$endpointName = '${policy.endpointName}'`,
    `$existing = Get-PSSessionConfiguration -Name $endpointName -ErrorAction SilentlyContinue`,
    'if ($null -ne $existing) {',
    "  Write-Output 'already-registered'",
    '  return',
    '}',
    'Enable-PSRemoting -Force -SkipNetworkProfileCheck | Out-Null',
    `Set-Item -Path WSMan:\\localhost\\Service\\AllowUnencrypted -Value $false`,
    `Set-Item -Path WSMan:\\localhost\\Service\\Auth\\Basic -Value $false`,
    `Set-Item -Path WSMan:\\localhost\\Service\\Auth\\Kerberos -Value $true`,
    `$moduleRoot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsPowerShell\\Modules\\ElanousOfficeJea'`,
    `$roleDir = Join-Path $moduleRoot 'RoleCapabilities'`,
    'New-Item -ItemType Directory -Force -Path $roleDir | Out-Null',
    `$psrcPath = Join-Path $roleDir '${policy.roleCapabilityName}.psrc'`,
    `$psscPath = Join-Path $moduleRoot '${policy.endpointName}.pssc'`,
    'New-PSRoleCapabilityFile -Path $psrcPath `',
    `  -VisibleFunctions @(${fnList}) \``,
    '  -VisibleCmdlets @() `',
    '  -VisibleAliases @() `',
    '  -VisibleProviders @() `',
    '  -VisibleExternalCommands @()',
    'New-PSSessionConfigurationFile -Path $psscPath `',
    `  -SessionType '${policy.sessionType}' \``,
    '  -RunAsVirtualAccount $true `',
    `  -RoleDefinitions @{ 'BUILTIN\\Administrators' = @{ RoleCapabilities = '${policy.roleCapabilityName}' } }`,
    `Register-PSSessionConfiguration -Name $endpointName -Path $psscPath -Force | Out-Null`,
    `Write-Output ('registered:' + $endpointName + ':port:${policy.winrmPort}')`,
  ].join('\n');
}

function verifyTrustedCryptoSignature(
  script: string,
  thumbprint: string,
  signatureBase64: string,
  trustedSigners: readonly TrustedJeaSigner[],
): boolean {
  const signer = trustedSigners.find(
    entry =>
      typeof entry.thumbprint === 'string' &&
      thumbprintPattern.test(entry.thumbprint) &&
      entry.thumbprint.toUpperCase() === thumbprint &&
      typeof entry.publicKeyPem === 'string' &&
      entry.publicKeyPem.trim().length > 0,
  );
  if (!signer) return false;

  try {
    const signatureBytes = Buffer.from(signatureBase64, 'base64');
    if (signatureBytes.length === 0) return false;
    const publicKey = createPublicKey(signer.publicKeyPem);
    const algorithm =
      publicKey.asymmetricKeyType === 'ed25519' || publicKey.asymmetricKeyType === 'ed448' ? null : 'sha256';
    return verify(algorithm, Buffer.from(script, 'utf8'), publicKey, signatureBytes);
  } catch {
    return false;
  }
}

/** Build the one-time administrator JEA endpoint registration script and verify its trusted cryptographic signature. */
export function buildJeaRegistrationScript(
  signature: JeaScriptSignature,
  policy: JeaOnboardPolicy = loadJeaOnboardPolicy(),
  trustedSigners?: readonly TrustedJeaSigner[],
): JeaRegistrationScript {
  const script = renderJeaRegistrationScript(policy);
  const sha256 = createHash('sha256').update(script, 'utf8').digest('hex');
  const thumbprint = typeof signature.signerThumbprint === 'string' && thumbprintPattern.test(signature.signerThumbprint)
    ? signature.signerThumbprint.toUpperCase()
    : null;
  const hashMatches = signature.sha256 === undefined || signature.sha256.toLowerCase() === sha256;
  const signatureValue =
    typeof signature.signature === 'string' && signature.signature.trim().length > 0
      ? signature.signature.trim()
      : null;
  const signers = trustedSigners ?? signature.trustedSigners ?? [];
  const signed =
    signature.signed === true &&
    thumbprint !== null &&
    hashMatches &&
    signatureValue !== null &&
    verifyTrustedCryptoSignature(script, thumbprint, signatureValue, signers);

  return {
    endpointName: policy.endpointName,
    roleCapabilityName: policy.roleCapabilityName,
    transport: policy.transport,
    port: policy.winrmPort,
    auth: policy.auth,
    sessionType: policy.sessionType,
    allowedFunctions: policy.allowedFunctions,
    runOnceAdmin: true,
    requiresElevation: true,
    script,
    sha256,
    signed,
    signerThumbprint: thumbprint,
    signature: signed ? signatureValue : null,
  };
}

export function verifySignedJeaScript(
  bundle: JeaRegistrationScript,
  trustedSigners: readonly TrustedJeaSigner[] = [],
): boolean {
  if (
    !bundle.signed ||
    !bundle.signerThumbprint ||
    !thumbprintPattern.test(bundle.signerThumbprint) ||
    typeof bundle.signature !== 'string' ||
    bundle.signature.trim().length === 0
  ) {
    return false;
  }
  const actual = createHash('sha256').update(bundle.script, 'utf8').digest('hex');
  if (actual !== bundle.sha256.toLowerCase()) return false;
  return verifyTrustedCryptoSignature(
    bundle.script,
    bundle.signerThumbprint.toUpperCase(),
    bundle.signature.trim(),
    trustedSigners,
  );
}

export interface WinRmEndpointProbe {
  readonly registered: boolean;
  readonly transport: 'https' | 'http' | 'none';
  readonly auth: 'kerberos' | 'negotiate' | 'ntlm' | 'basic' | 'none';
  readonly port: number | null;
  readonly sessionType: string | null;
  readonly exposedFunctions: readonly string[];
  readonly exposedCmdlets?: readonly string[];
  readonly exposedAliases?: readonly string[];
  readonly exposedExternalCommands?: readonly string[];
  readonly secureDesktop?: boolean;
}

/** Sub-captain WinRM endpoint probe port. Test universes inject a fake WinRM probe here. */
export interface WinRmEndpointPort {
  probeEndpoint(pcHandle: string, endpointName: string): Promise<WinRmEndpointProbe>;
}

export type JeaRowColor = 'green' | 'amber' | 'red';
export type JeaPcMarker = 'registered' | 'unregistered' | 'refused' | 'needs-human';
export type JeaRefusalReason =
  | 'unregistered'
  | 'unsigned-script'
  | 'needs-WIN-PS-FANOUT-SUBCAPTAIN'
  | 'probe-failed'
  | 'needs-human'
  | 'insecure-transport'
  | 'insecure-auth'
  | 'command-inventory-unavailable'
  | 'extra-commands-exposed'
  | 'function-restriction-mismatch';

export interface JeaPcVerificationRow {
  readonly status: 'verified' | 'unregistered' | 'refused' | 'needs-human';
  readonly color: JeaRowColor;
  readonly exposedCount: number;
  readonly expectedCount: 3;
  readonly exactlyThreeAllowed: boolean;
  readonly exposedFunctions: readonly string[];
  readonly extraCommands: readonly string[];
  readonly missingFunctions: readonly string[];
}

export interface JeaPcRecord {
  readonly pcHandle: string;
  readonly registered: boolean;
  readonly markedUnregistered: boolean;
  readonly marker: JeaPcMarker;
  readonly markerLabel: string;
  readonly usable: boolean;
  readonly refusalReason?: JeaRefusalReason;
  readonly verificationRow: JeaPcVerificationRow;
}

export interface JeaCardVerificationRow {
  readonly label: string;
  readonly status: 'verified' | 'unregistered' | 'refused' | 'needs-human';
  readonly color: JeaRowColor;
  readonly expectedCount: 3;
  readonly allowedFunctions: readonly [string, string, string];
  readonly exactlyThreeFunctions: boolean;
  readonly transport: 'https';
  readonly auth: 'kerberos';
}

export interface JeaEndpointOnboardCard {
  readonly cardId: 'office-jea-endpoint-onboard';
  readonly singleCard: true;
  readonly title: string;
  readonly endpointName: string;
  readonly runOnceInstruction: string;
  readonly status: 'ready' | 'needs-onboarding' | 'refused' | 'needs-human';
  readonly color: JeaRowColor;
  readonly script: JeaRegistrationScript;
  readonly verificationRow: JeaCardVerificationRow;
  readonly pcs: readonly JeaPcRecord[];
  readonly unregisteredPcHandles: readonly string[];
  readonly usablePcHandles: readonly string[];
  readonly refusedPcHandles: readonly string[];
  readonly needsHumanPcHandles: readonly string[];
}

function refusedRow(
  status: JeaPcVerificationRow['status'],
  color: JeaRowColor,
  missingFunctions: readonly string[],
  exposedFunctions: readonly string[] = [],
  extraCommands: readonly string[] = [],
  exposedCount = 0,
): JeaPcVerificationRow {
  return {
    status,
    color,
    exposedCount,
    expectedCount: 3,
    exactlyThreeAllowed: false,
    exposedFunctions,
    extraCommands,
    missingFunctions,
  };
}

function isValidCommandInventory(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length > 0);
}

/** Verify one member PC's JEA endpoint through the injected WinRM port. Fail-closed on any violation. */
export async function verifyJeaEndpoint(
  pcHandle: string,
  port: WinRmEndpointPort | undefined,
  scriptBundle: JeaRegistrationScript,
  policy: JeaOnboardPolicy = loadJeaOnboardPolicy(),
  trustedSigners: readonly TrustedJeaSigner[] = [],
): Promise<JeaPcRecord> {
  if (typeof pcHandle !== 'string' || !pcHandlePattern.test(pcHandle)) {
    throw new Error('Invalid PC handle');
  }

  const allAllowed = [...policy.allowedFunctions];

  if (!verifySignedJeaScript(scriptBundle, trustedSigners)) {
    return {
      pcHandle,
      registered: false,
      markedUnregistered: true,
      marker: 'refused',
      markerLabel: 'Refused: unsigned script',
      usable: false,
      refusalReason: 'unsigned-script',
      verificationRow: refusedRow('refused', 'red', allAllowed),
    };
  }

  if (!port) {
    return {
      pcHandle,
      registered: false,
      markedUnregistered: true,
      marker: 'refused',
      markerLabel: 'Refused: sub-captain port absent',
      usable: false,
      refusalReason: 'needs-WIN-PS-FANOUT-SUBCAPTAIN',
      verificationRow: refusedRow('refused', 'red', allAllowed),
    };
  }

  let probe: WinRmEndpointProbe;
  try {
    probe = await port.probeEndpoint(pcHandle, policy.endpointName);
  } catch {
    // Never forward transport diagnostics containing host names or credentials.
    return {
      pcHandle,
      registered: false,
      markedUnregistered: true,
      marker: 'refused',
      markerLabel: 'Refused: endpoint probe failed',
      usable: false,
      refusalReason: 'probe-failed',
      verificationRow: refusedRow('refused', 'red', allAllowed),
    };
  }

  if (probe.secureDesktop) {
    return {
      pcHandle,
      registered: probe.registered,
      markedUnregistered: !probe.registered,
      marker: 'needs-human',
      markerLabel: 'Human assistance required',
      usable: false,
      refusalReason: 'needs-human',
      verificationRow: refusedRow('needs-human', 'red', allAllowed),
    };
  }

  if (!probe.registered || probe.transport === 'none') {
    return {
      pcHandle,
      registered: false,
      markedUnregistered: true,
      marker: 'unregistered',
      markerLabel: 'Unregistered PC',
      usable: false,
      refusalReason: 'unregistered',
      verificationRow: refusedRow('unregistered', 'amber', allAllowed),
    };
  }

  const hasValidInventories =
    isValidCommandInventory(probe.exposedFunctions) &&
    isValidCommandInventory(probe.exposedCmdlets) &&
    isValidCommandInventory(probe.exposedAliases) &&
    isValidCommandInventory(probe.exposedExternalCommands);

  const exposedFunctions = isValidCommandInventory(probe.exposedFunctions)
    ? [...new Set(probe.exposedFunctions)]
    : [];
  const allowedSet = new Set<string>(policy.allowedFunctions);
  const extraFunctions = exposedFunctions.filter(fn => !allowedSet.has(fn));
  const extraCmdlets = isValidCommandInventory(probe.exposedCmdlets) ? [...new Set(probe.exposedCmdlets)] : [];
  const extraAliases = isValidCommandInventory(probe.exposedAliases) ? [...new Set(probe.exposedAliases)] : [];
  const extraExternal = isValidCommandInventory(probe.exposedExternalCommands)
    ? [...new Set(probe.exposedExternalCommands)]
    : [];
  const extraCommands = [...extraFunctions, ...extraCmdlets, ...extraAliases, ...extraExternal];
  const missingFunctions = policy.allowedFunctions.filter(fn => !exposedFunctions.includes(fn));
  const exposedCount = exposedFunctions.length + extraCmdlets.length + extraAliases.length + extraExternal.length;

  if (probe.transport !== policy.transport || probe.port !== policy.winrmPort) {
    return {
      pcHandle,
      registered: true,
      markedUnregistered: false,
      marker: 'refused',
      markerLabel: 'Refused: HTTPS required',
      usable: false,
      refusalReason: 'insecure-transport',
      verificationRow: refusedRow('refused', 'red', missingFunctions, exposedFunctions, extraCommands, exposedCount),
    };
  }

  if (probe.auth !== policy.auth) {
    return {
      pcHandle,
      registered: true,
      markedUnregistered: false,
      marker: 'refused',
      markerLabel: 'Refused: Kerberos required',
      usable: false,
      refusalReason: 'insecure-auth',
      verificationRow: refusedRow('refused', 'red', missingFunctions, exposedFunctions, extraCommands, exposedCount),
    };
  }

  if (!hasValidInventories) {
    return {
      pcHandle,
      registered: true,
      markedUnregistered: false,
      marker: 'refused',
      markerLabel: 'Refused: command inventory unavailable',
      usable: false,
      refusalReason: 'command-inventory-unavailable',
      verificationRow: refusedRow('refused', 'red', missingFunctions, exposedFunctions, extraCommands, exposedCount),
    };
  }

  const restrictedSession = probe.sessionType === policy.sessionType;
  if (!restrictedSession || extraCommands.length > 0 || missingFunctions.length > 0 || exposedFunctions.length !== 3) {
    return {
      pcHandle,
      registered: true,
      markedUnregistered: false,
      marker: 'refused',
      markerLabel: 'Refused: extra commands exposed',
      usable: false,
      refusalReason: extraCommands.length > 0 ? 'extra-commands-exposed' : 'function-restriction-mismatch',
      verificationRow: refusedRow('refused', 'red', missingFunctions, exposedFunctions, extraCommands, exposedCount),
    };
  }

  return {
    pcHandle,
    registered: true,
    markedUnregistered: false,
    marker: 'registered',
    markerLabel: 'Registered',
    usable: true,
    verificationRow: {
      status: 'verified',
      color: 'green',
      exposedCount: 3,
      expectedCount: 3,
      exactlyThreeAllowed: true,
      exposedFunctions,
      extraCommands: [],
      missingFunctions: [],
    },
  };
}

export interface OnboardJeaCardInput {
  readonly pcHandles: readonly string[];
  readonly port?: WinRmEndpointPort;
  readonly signature: JeaScriptSignature;
  readonly trustedSigners?: readonly TrustedJeaSigner[];
  readonly policy?: JeaOnboardPolicy;
}

/**
 * Produce the single JEA endpoint onboarding card for member PCs:
 * - supplies the one-time signed administrator registration script
 * - verifies endpoint registration, HTTPS/Kerberos transport, and exact 3-function restriction
 * - clearly marks unregistered PCs and refuses unsafe endpoints with a red verification row.
 */
export async function onboardJeaEndpointCard(input: OnboardJeaCardInput): Promise<JeaEndpointOnboardCard> {
  const policy = input.policy ?? loadJeaOnboardPolicy();
  const trustedSigners = input.trustedSigners ?? input.signature.trustedSigners ?? [];
  const seen = new Set<string>();
  for (const handle of input.pcHandles) {
    if (typeof handle !== 'string' || !pcHandlePattern.test(handle) || seen.has(handle)) {
      throw new Error('Invalid or duplicate PC handle');
    }
    seen.add(handle);
  }

  const script = buildJeaRegistrationScript(input.signature, policy, trustedSigners);
  const pcs: JeaPcRecord[] = [];
  for (const handle of input.pcHandles) {
    pcs.push(await verifyJeaEndpoint(handle, input.port, script, policy, trustedSigners));
  }

  const unregisteredPcHandles = pcs.filter(pc => pc.markedUnregistered).map(pc => pc.pcHandle);
  const usablePcHandles = pcs.filter(pc => pc.usable).map(pc => pc.pcHandle);
  const refusedPcHandles = pcs.filter(pc => pc.marker === 'refused').map(pc => pc.pcHandle);
  const needsHumanPcHandles = pcs.filter(pc => pc.marker === 'needs-human').map(pc => pc.pcHandle);

  const exactlyThreeFunctions = pcs.length > 0 && pcs.every(pc => pc.verificationRow.exactlyThreeAllowed && pc.usable);
  const hasRefused = !verifySignedJeaScript(script, trustedSigners) || refusedPcHandles.length > 0;
  const hasNeedsHuman = needsHumanPcHandles.length > 0;
  const hasUnregistered = pcs.length === 0 || unregisteredPcHandles.length > 0;

  const rowStatus: JeaCardVerificationRow['status'] = hasRefused
    ? 'refused'
    : hasNeedsHuman
      ? 'needs-human'
      : hasUnregistered
        ? 'unregistered'
        : 'verified';

  const color: JeaRowColor = rowStatus === 'verified'
    ? 'green'
    : rowStatus === 'unregistered'
      ? 'amber'
      : 'red';

  const status: JeaEndpointOnboardCard['status'] = rowStatus === 'verified'
    ? 'ready'
    : rowStatus === 'unregistered'
      ? 'needs-onboarding'
      : rowStatus === 'needs-human'
        ? 'needs-human'
        : 'refused';

  return {
    cardId: 'office-jea-endpoint-onboard',
    singleCard: true,
    title: 'JEA Endpoint One-Time Setup',
    endpointName: policy.endpointName,
    runOnceInstruction: 'Run this signed script once as Administrator on each unregistered member PC, then re-verify.',
    status,
    color,
    script,
    verificationRow: {
      label: 'JEA endpoint restriction (3 functions only)',
      status: rowStatus,
      color,
      expectedCount: 3,
      allowedFunctions: policy.allowedFunctions,
      exactlyThreeFunctions,
      transport: policy.transport,
      auth: policy.auth,
    },
    pcs,
    unregisteredPcHandles,
    usablePcHandles,
    refusedPcHandles,
    needsHumanPcHandles,
  };
}
