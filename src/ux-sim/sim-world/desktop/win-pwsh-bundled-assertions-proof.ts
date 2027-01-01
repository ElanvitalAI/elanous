// Proof of the bundled-doctor scene: run the real scene and pin the checks that make its green meaningful.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simWorldScenarios as doctorScenes } from './win-pwsh7-bundled-doctor-verify.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PWSH-BUNDLED-ASSERTIONS-PROOF',
  title: 'Bundled doctor scene checks signer and tampering',
  async run(ctx) {
    const source = readFileSync(new URL('./win-pwsh7-bundled-doctor-verify.ts', import.meta.url), 'utf8');
    assert.ok(source.includes("const dir = `/${join(home, 'resources', lock.version)}`"), 'bundle path must be absolute on Windows and the host');
    assert.ok(source.includes("subject: 'CN=Microsoft Corporation, O=Microsoft Corporation'"), 'healthy signature must name Microsoft');
    assert.ok(source.includes('bytes[0] ^= 1'), 'tampering must change one byte');
    assert.ok(source.includes("assert.match(runtime.value, /bundled skipped/)"), 'rejection must name skipped bundle');
    assert.ok(source.includes("assert.equal(runtime.fix, 'eln doctor --onboarding --fix --yes')"), 'rejection must give the fix line');
    assert.ok(source.includes('assert.equal(checks, 1)'), 'healthy bundle must invoke signature verification');
    const events: string[] = [];
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      if (kind === 'pwsh-bundle.repaired') events.push(String(data?.fault));
      ctx.recorder.event(kind, data);
    } };
    const scene = doctorScenes.find(s => s.id === 'WIN-PWSH7-BUNDLED-DOCTOR-VERIFY');
    assert.ok(scene);
    const outcome = await scene.run({ ...ctx, recorder });
    assert.deepEqual(outcome, { ok: true });
    assert.deepEqual(events, ['tampered', 'signature-invalid', 'version-mismatch']);
    return { ok: true };
  },
}];
