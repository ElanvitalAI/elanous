import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportGenericOnboarding } from '../../../video-pipeline/onboarding-recording.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COEVO-MOTION-ONBOARDING-SET-NEXT-PROOF',
  title: 'Export only the three reviewed generic screen recordings',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'tutorials-'));
    const clean = join(root, 'clean');
    exportGenericOnboarding(clean);
    const files = readdirSync(clean).sort();
    assert.deepEqual(files, ['chat.mp4', 'install.mp4', 'signup.mp4']);
    for (const file of files) {
      const bytes = readFileSync(join(clean, file));
      assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
      assert(bytes.includes('mdat') && bytes.includes('moov'));
      assert.deepEqual(bytes, readFileSync(new URL('../../../../docs/samples/onboarding/' + file, import.meta.url)));
    }
    // Inject a customer marker in the last master. Even the first two must stay back.
    appendFileSync(join(clean, 'chat.mp4'), 'Synthetic Customer ' + ctx.seed);
    const rejected = join(root, 'rejected');
    assert.throws(() => exportGenericOnboarding(rejected, pathToFileURL(clean + sep)), /Unreviewed onboarding video: chat/);
    assert(!existsSync(rejected));
    ctx.recorder.event('onboarding.generic', { files, modifiedSetBlocked: true });
    return { ok: true };
  },
}];
