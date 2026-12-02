// ELS-UI-BUNDLE-SIGNATURE (0.4.8 P2 · UX · 내부 문서 `ELS-UI-YAML` §8):
// Cryptographic Ed25519 signature verification gate for marketplace UI bundles (`plugin.yaml` `ui:` section).
// Uses the same Ed25519 verification gate pattern as code bundles:
//   - Unsigned bundle -> installation refused + one-line reason
//   - Tampered bundle / signature mismatch -> installation refused + one-line reason
//   - Executable files or path escapes inside `ui:` -> installation refused (data-only YAML bundles)
//   - Valid trusted Ed25519 signature -> installs into `<installRoot>/<id>@<version>`.
import { createHash, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';

export interface UiBundleSignatureBlock {
  readonly keyId: string;
  readonly algorithm: 'ed25519';
  readonly digestSha256: string;
  readonly sigBase64: string;
}

export interface UiBundleManifest {
  readonly id: string;
  readonly version: string;
  readonly ui: {
    readonly components: readonly string[];
    readonly screens: readonly string[];
  };
  readonly signature?: UiBundleSignatureBlock;
}

export type UiBundleRejectCode =
  | 'manifest-invalid'
  | 'path-escape'
  | 'code-not-allowed'
  | 'file-missing'
  | 'unsigned-bundle'
  | 'untrusted-key'
  | 'digest-mismatch'
  | 'invalid-signature';

export type UiBundleVerifyResult =
  | {
    readonly ok: true;
    readonly manifest: UiBundleManifest;
    readonly digestSha256: string;
    readonly files: readonly string[];
  }
  | {
    readonly ok: false;
    readonly code: UiBundleRejectCode;
    readonly reason: string;
  };

export type UiBundleInstallResult =
  | {
    readonly ok: true;
    readonly bundleId: string;
    readonly version: string;
    readonly keyId: string;
    readonly digestSha256: string;
    readonly installedDir: string;
    readonly installedFiles: readonly string[];
  }
  | {
    readonly ok: false;
    readonly code: UiBundleRejectCode;
    readonly reason: string;
  };

const ALLOWED_UI_EXT = /\.(?:ya?ml|json)$/i;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function parseManifestFile(bundleDir: string): { ok: true; manifest: UiBundleManifest } | { ok: false; code: UiBundleRejectCode; reason: string } {
  const manifestPath = join(bundleDir, 'plugin.yaml');
  if (!existsSync(manifestPath)) {
    return { ok: false, code: 'manifest-invalid', reason: 'ui bundle refused: missing plugin.yaml' };
  }
  let raw: unknown;
  try {
    raw = parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { ok: false, code: 'manifest-invalid', reason: `ui bundle refused: unreadable plugin.yaml (${err instanceof Error ? err.message : String(err)})` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'manifest-invalid', reason: 'ui bundle refused: plugin.yaml root must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!SAFE_ID_RE.test(id) || !SAFE_ID_RE.test(version)) {
    return { ok: false, code: 'manifest-invalid', reason: 'ui bundle refused: plugin.yaml requires valid id and version' };
  }
  const uiRaw = obj.ui;
  if (!uiRaw || typeof uiRaw !== 'object' || Array.isArray(uiRaw)) {
    return { ok: false, code: 'manifest-invalid', reason: 'ui bundle refused: plugin.yaml missing ui: section' };
  }
  const uiObj = uiRaw as Record<string, unknown>;
  const components = Array.isArray(uiObj.components)
    ? uiObj.components.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const screens = Array.isArray(uiObj.screens)
    ? uiObj.screens.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  if (components.length === 0 && screens.length === 0) {
    return { ok: false, code: 'manifest-invalid', reason: 'ui bundle refused: ui: must list at least one component or screen' };
  }

  let signature: UiBundleSignatureBlock | undefined;
  if (obj.signature && typeof obj.signature === 'object' && !Array.isArray(obj.signature)) {
    const s = obj.signature as Record<string, unknown>;
    if (
      typeof s.keyId === 'string'
      && s.algorithm === 'ed25519'
      && typeof s.digestSha256 === 'string'
      && typeof s.sigBase64 === 'string'
    ) {
      signature = {
        keyId: s.keyId,
        algorithm: 'ed25519',
        digestSha256: s.digestSha256,
        sigBase64: s.sigBase64,
      };
    }
  }

  return {
    ok: true,
    manifest: {
      id,
      version,
      ui: { components, screens },
      ...(signature ? { signature } : {}),
    },
  };
}

/** Compute deterministic canonical SHA-256 digest across declared data-only UI bundle files. */
export function computeUiBundleDigest(
  bundleDir: string,
  manifest: Pick<UiBundleManifest, 'id' | 'version' | 'ui'>,
): { ok: true; digestSha256: string; files: readonly string[] } | { ok: false; code: UiBundleRejectCode; reason: string } {
  const root = resolve(bundleDir);
  const files = [...new Set([...manifest.ui.components, ...manifest.ui.screens])].sort((a, b) => a.localeCompare(b));
  const hash = createHash('sha256');
  hash.update(`ui-bundle:v1\0${manifest.id}\0${manifest.version}\n`, 'utf8');

  for (const rel of files) {
    if (isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
      return { ok: false, code: 'path-escape', reason: `ui bundle refused: path escape in ui entry "${rel}"` };
    }
    if (!ALLOWED_UI_EXT.test(rel)) {
      return { ok: false, code: 'code-not-allowed', reason: `ui bundle refused: data-only YAML/JSON required (got "${rel}")` };
    }
    const full = resolve(root, rel);
    if (!isInside(root, full)) {
      return { ok: false, code: 'path-escape', reason: `ui bundle refused: resolved path outside bundle "${rel}"` };
    }
    if (!existsSync(full) || !statSync(full).isFile()) {
      return { ok: false, code: 'file-missing', reason: `ui bundle refused: declared file missing "${rel}"` };
    }
    const fileDigest = createHash('sha256').update(readFileSync(full)).digest('hex');
    hash.update(`${rel}\0${fileDigest}\n`, 'utf8');
  }

  return { ok: true, digestSha256: hash.digest('hex'), files };
}

/** Sign a UI bundle directory with an Ed25519 private key. */
export function signUiBundle(
  bundleDir: string,
  privateKey: KeyObject,
  keyId: string,
): UiBundleSignatureBlock {
  const parsed = parseManifestFile(bundleDir);
  if (!parsed.ok) throw new Error(parsed.reason);
  const digest = computeUiBundleDigest(bundleDir, parsed.manifest);
  if (!digest.ok) throw new Error(digest.reason);
  const sig = cryptoSign(null, Buffer.from(digest.digestSha256, 'utf8'), privateKey);
  return {
    keyId,
    algorithm: 'ed25519',
    digestSha256: digest.digestSha256,
    sigBase64: sig.toString('base64'),
  };
}

/** Verify a UI bundle's Ed25519 signature against trusted public keys (keyId -> KeyObject). */
export function verifyUiBundleSignature(
  bundleDir: string,
  trustedKeys: ReadonlyMap<string, KeyObject>,
): UiBundleVerifyResult {
  const parsed = parseManifestFile(bundleDir);
  if (!parsed.ok) return parsed;
  const { manifest } = parsed;

  if (!manifest.signature) {
    return {
      ok: false,
      code: 'unsigned-bundle',
      reason: `unsigned ui bundle "${manifest.id}@${manifest.version}" refused: signature required`,
    };
  }

  const pubKey = trustedKeys.get(manifest.signature.keyId);
  if (!pubKey) {
    return {
      ok: false,
      code: 'untrusted-key',
      reason: `ui bundle "${manifest.id}@${manifest.version}" refused: untrusted signing key "${manifest.signature.keyId}"`,
    };
  }

  const computed = computeUiBundleDigest(bundleDir, manifest);
  if (!computed.ok) return computed;

  if (computed.digestSha256 !== manifest.signature.digestSha256) {
    return {
      ok: false,
      code: 'digest-mismatch',
      reason: `tampered ui bundle "${manifest.id}@${manifest.version}" refused: digest mismatch`,
    };
  }

  let validSig = false;
  try {
    validSig = cryptoVerify(
      null,
      Buffer.from(computed.digestSha256, 'utf8'),
      pubKey,
      Buffer.from(manifest.signature.sigBase64, 'base64'),
    );
  } catch {
    validSig = false;
  }

  if (!validSig) {
    return {
      ok: false,
      code: 'invalid-signature',
      reason: `tampered ui bundle "${manifest.id}@${manifest.version}" refused: invalid ed25519 signature`,
    };
  }

  return { ok: true, manifest, digestSha256: computed.digestSha256, files: computed.files };
}

/** Verify signature and install a data-only UI bundle into `<installRoot>/<id>@<version>`. */
export function verifyAndInstallUiBundle(
  bundleDir: string,
  trustedKeys: ReadonlyMap<string, KeyObject>,
  installRoot: string,
): UiBundleInstallResult {
  const verified = verifyUiBundleSignature(bundleDir, trustedKeys);
  if (!verified.ok) return verified;

  const { manifest, digestSha256, files } = verified;
  const destDir = join(installRoot, `${manifest.id}@${manifest.version}`);
  mkdirSync(destDir, { recursive: true });
  copyFileSync(join(bundleDir, 'plugin.yaml'), join(destDir, 'plugin.yaml'));
  for (const rel of files) {
    const dest = join(destDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(bundleDir, rel), dest);
  }

  return {
    ok: true,
    bundleId: manifest.id,
    version: manifest.version,
    keyId: manifest.signature!.keyId,
    digestSha256,
    installedDir: destDir,
    installedFiles: files,
  };
}
