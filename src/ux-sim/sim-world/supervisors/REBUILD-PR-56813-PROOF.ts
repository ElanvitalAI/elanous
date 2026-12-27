// PR #56813: the real sign-up and setup pages in a synthetic browser and daemon.
import { strict as assert } from 'node:assert';
import { exerciseSignupAndSetup } from '../../../../apps/pwa/src/app/setup/rebuild-56813-sim.js';
import { simWorldScenarios as englishScreens, wrongWords } from '../desktop/EN-SCREENS-HAVE-NO-KOREAN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-56813-PROOF',
  title: 'Sign-up and first setup follow the screen language without breaking English screen boundaries',
  async run(ctx) {
    await exerciseSignupAndSetup();
    assert.equal(wrongWords('sample.tsx', "const Page = () => <p>터미널</p>;").length, 1);
    assert.equal(wrongWords('sample.tsx', "const Page = () => <p>{t('Nobody wrote this row')}</p>;").length, 1);
    assert.equal(wrongWords('sample.tsx', "const Page = () => <p>{korean ? '터미널' : 'Terminal'}</p>;").length, 0);
    const boundary = await englishScreens[0]!.run(ctx);
    assert.deepEqual(boundary, { ok: true });
    ctx.recorder.event('supervisors.signup-setup-language', { locales: ['en', 'ko'], fastPath: [true, false] });
    return { ok: true };
  },
}];
