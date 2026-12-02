// SIM-WORLD supervisors · ELS-UI-BUNDLE-SIGNATURE (0.4.8 P2 · UX)
// Proves the 3 required marketplace UI bundle installation scenarios across 5 seeds:
//   1. Valid Ed25519-signed bundle installs cleanly into installRoot.
//   2. Tampered bundle is refused with one-line reason and 0 installed files.
//   3. Unsigned bundle is refused with one-line reason and 0 installed files.
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { signUiBundle, verifyAndInstallUiBundle } from '../../../els/ui-bundle-signature.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiBundleSignature(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const workDir = mkdtempSync(join(tmpdir(), `sim-ui-bundle-sig-s${seed}-`));
  try {
    const kp = generateKeyPairSync('ed25519');
    const trusted = new Map([[`key-s${seed}`, kp.publicKey]]);

    const setup = (label: string, signed: boolean, tamper: boolean) => {
      const bDir = join(workDir, `bundle-${label}`);
      const iDir = join(workDir, `install-${label}`);
      mkdirSync(join(bDir, 'ui'), { recursive: true });
      writeFileSync(join(bDir, 'ui', 'tile.yaml'), `component: tile-${seed}@1\nbody:\n  - text: { value: "s${seed}" }\n`);
      const manifest: Record<string, unknown> = {
        id: `market-ui-s${seed}`,
        version: '1.0.0',
        ui: { components: ['ui/tile.yaml'], screens: [] },
      };
      writeFileSync(join(bDir, 'plugin.yaml'), stringify(manifest));
      if (signed) {
        manifest.signature = signUiBundle(bDir, kp.privateKey, `key-s${seed}`);
        writeFileSync(join(bDir, 'plugin.yaml'), stringify(manifest));
      }
      if (tamper) {
        writeFileSync(join(bDir, 'ui', 'tile.yaml'), `component: tile-${seed}@1\n# tampered\n`);
      }
      return { bDir, iDir };
    };

    // 1. Valid signed bundle -> installs
    const valid = setup('valid', true, false);
    const rValid = verifyAndInstallUiBundle(valid.bDir, trusted, valid.iDir);
    if (!rValid.ok || !existsSync(join(rValid.installedDir, 'ui', 'tile.yaml'))) {
      return fail('valid-signed-bundle-failed', rValid);
    }

    // 2. Tampered bundle -> refused + 0 installed files
    const tampered = setup('tampered', true, true);
    const rTampered = verifyAndInstallUiBundle(tampered.bDir, trusted, tampered.iDir);
    if (rTampered.ok || rTampered.code !== 'digest-mismatch' || existsSync(tampered.iDir)) {
      return fail('tampered-bundle-not-refused', rTampered);
    }

    // 3. Unsigned bundle -> refused + 0 installed files
    const unsigned = setup('unsigned', false, false);
    const rUnsigned = verifyAndInstallUiBundle(unsigned.bDir, trusted, unsigned.iDir);
    if (rUnsigned.ok || rUnsigned.code !== 'unsigned-bundle' || existsSync(unsigned.iDir)) {
      return fail('unsigned-bundle-not-refused', rUnsigned);
    }

    ctx.recorder.event('sup:els-ui-bundle-signature', {
      seed,
      engine: ctx.engine,
      validInstalled: rValid.ok,
      tamperedCode: rTampered.code,
      unsignedCode: rUnsigned.code,
    });
    return { ok: true };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-BUNDLE-SIGNATURE',
    title: 'ELS-UI-BUNDLE-SIGNATURE: signed UI bundle installs while tampered and unsigned bundles are refused fail-closed across 5 seeds',
    run: sceneElsUiBundleSignature,
  },
];
