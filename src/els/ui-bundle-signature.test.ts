import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import {
  signUiBundle,
  verifyAndInstallUiBundle,
} from './ui-bundle-signature.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeBundle(opts: { signed?: boolean; tamperAfterSign?: boolean; untrusted?: boolean; codeFile?: boolean }): {
  bundleDir: string;
  installRoot: string;
  trustedKeys: Map<string, KeyObject>;
} {
  const root = mkdtempSync(join(tmpdir(), 'ui-bundle-sig-'));
  temps.push(root);
  const bundleDir = join(root, 'bundle');
  const installRoot = join(root, 'installed');
  mkdirSync(join(bundleDir, 'ui', 'components'), { recursive: true });
  mkdirSync(join(bundleDir, 'ui', 'screens'), { recursive: true });

  const compFile = opts.codeFile ? 'ui/components/evil.ts' : 'ui/components/price-tile.yaml';
  const screenFile = 'ui/screens/war-room.yaml';
  writeFileSync(join(bundleDir, compFile), 'component: price-tile@1\nbody:\n  - text: { value: "ok" }\n');
  writeFileSync(join(bundleDir, screenFile), 'screen: war-room@1\n');

  const manifest: Record<string, unknown> = {
    id: 'market-pack',
    version: '1.0.0',
    ui: { components: [compFile], screens: [screenFile] },
  };
  writeFileSync(join(bundleDir, 'plugin.yaml'), stringify(manifest));

  const trustedKp = generateKeyPairSync('ed25519');
  const attackerKp = generateKeyPairSync('ed25519');
  const trustedKeys = new Map([['market-root-1', trustedKp.publicKey]]);

  if (opts.signed) {
    const sig = signUiBundle(
      bundleDir,
      opts.untrusted ? attackerKp.privateKey : trustedKp.privateKey,
      'market-root-1',
    );
    manifest.signature = sig;
    writeFileSync(join(bundleDir, 'plugin.yaml'), stringify(manifest));
  }

  if (opts.tamperAfterSign) {
    writeFileSync(join(bundleDir, screenFile), 'screen: war-room@1\n# tampered\n');
  }

  return { bundleDir, installRoot, trustedKeys };
}

describe('ELS-UI-BUNDLE-SIGNATURE marketplace UI bundle verification gate', () => {
  test('installs a validly signed data-only UI bundle', () => {
    const { bundleDir, installRoot, trustedKeys } = makeBundle({ signed: true });
    const res = verifyAndInstallUiBundle(bundleDir, trustedKeys, installRoot);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bundleId).toBe('market-pack');
      expect(existsSync(join(res.installedDir, 'plugin.yaml'))).toBe(true);
      expect(existsSync(join(res.installedDir, 'ui/components/price-tile.yaml'))).toBe(true);
    }
  });

  test('refuses an unsigned bundle with a single-line reason and installs 0 files', () => {
    const { bundleDir, installRoot, trustedKeys } = makeBundle({ signed: false });
    const res = verifyAndInstallUiBundle(bundleDir, trustedKeys, installRoot);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('unsigned-bundle');
      expect(res.reason).toContain('signature required');
      expect(res.reason.includes('\n')).toBe(false);
    }
    expect(existsSync(installRoot)).toBe(false);
  });

  test('refuses a tampered bundle and a forged signature with a single-line reason', () => {
    const tampered = makeBundle({ signed: true, tamperAfterSign: true });
    const r1 = verifyAndInstallUiBundle(tampered.bundleDir, tampered.trustedKeys, tampered.installRoot);
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.code).toBe('digest-mismatch');
      expect(r1.reason).toContain('tampered');
    }
    expect(existsSync(tampered.installRoot)).toBe(false);

    const forged = makeBundle({ signed: true, untrusted: true });
    const r2 = verifyAndInstallUiBundle(forged.bundleDir, forged.trustedKeys, forged.installRoot);
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.code).toBe('invalid-signature');
      expect(r2.reason).toContain('invalid ed25519 signature');
    }
    expect(existsSync(forged.installRoot)).toBe(false);
  });

  test('refuses executable code files inside data-only ui bundles', () => {
    const { bundleDir, installRoot, trustedKeys } = makeBundle({ signed: false, codeFile: true });
    const kp = generateKeyPairSync('ed25519');
    expect(() => signUiBundle(bundleDir, kp.privateKey, 'market-root-1')).toThrow('data-only');
    expect(existsSync(installRoot)).toBe(false);
    expect(trustedKeys.size).toBe(1);
  });
});
