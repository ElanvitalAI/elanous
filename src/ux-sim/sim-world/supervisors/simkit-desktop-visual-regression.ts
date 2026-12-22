// SIMKIT-DESKTOP-VISUAL-REGRESSION (ELANOUS-DESIGN §11 S6) — a desktop PR's `sim run --touched` binds its design·desktop scenes.
import { isDeepStrictEqual } from 'node:util';
import { simSceneIndex } from '../../../kit/requirement-judge/sim-evidence.js';
import { touchedSimScenes } from '../../simkit/touched.js';
import { desktopDesignScenes } from '../desktop/simkit-design-ab.js';
import type { SimWorldScenario } from '../types.js';

const DESKTOP_PR = ['apps/desktop/src/design/pick-to-layer.ts', 'apps/desktop/src/main.ts'];
const OTHER_PR = ['docs/pick-to-layer.md', 'src/cli/simkit-cli.ts'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-DESKTOP-VISUAL-REGRESSION',
  title: 'A desktop PR runs its design·desktop scenes through sim run --touched',
  async run(ctx) {
    const desktop = touchedSimScenes('origin/main', { diff: '', files: DESKTOP_PR });
    const other = touchedSimScenes('origin/main', { diff: '', files: OTHER_PR });
    const bound = Object.entries(desktop.byWorld).flatMap(([world, scenes]) => scenes.map((scene) => `${world}/${scene}`));
    const registered = [...simSceneIndex()].map(([scene, world]) => `${world}/${scene}`);
    const coverage = desktopDesignScenes(bound, registered);
    const actual = { desktopByWorld: desktop.byWorld, desktopTotal: desktop.total, otherByWorld: other.byWorld, otherTotal: other.total, coverage: coverage.status };
    const expected = {
      desktopByWorld: { design: ['DESIGN-PICK-TO-LAYER'], desktop: ['DESKTOP-MAIN-BOOT-NODE-SAFE', 'DESKTOP-MAIN-BOOTS-UNDER-NODE', 'DESKTOP-MAIN-BUNDLE-BUN-IMPORT'] },
      desktopTotal: 4,
      otherByWorld: {},
      otherTotal: 0,
      coverage: 'covered',
    };
    ctx.recorder.step('desktop-pr-touched');
    ctx.recorder.event('sup:simkit-desktop-visual-regression', actual);
    if (!isDeepStrictEqual(actual, expected))
      return { ok: false, diff: JSON.stringify({ expected, actual }), reason: 'desktop PR did not bind its design·desktop scenes' };
    return { ok: true, reason: 'desktop PR binds design·desktop scenes; a non-desktop change binds none' };
  },
}];
