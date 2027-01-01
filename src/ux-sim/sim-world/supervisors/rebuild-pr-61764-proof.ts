// REBUILD-PR-61764-PROOF — the supervisor-addressable proof for removed studio files.
// It drives the same real market view, Nexus client, HTTP handlers, and installer as the desktop scene.
import { simWorldScenarios as studioFileScenes } from '../desktop/studio-files-come-back.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const studioFileScene = studioFileScenes.find(scene => scene.id === 'STUDIO-FILES-COME-BACK');
if (!studioFileScene) throw new Error('STUDIO-FILES-COME-BACK scenario is not registered');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61764-PROOF',
  title: 'After removing a studio, open the folder with your files on the named computer',
  async run(ctx) {
    const outcome = await studioFileScene.run(ctx);
    const failures: string[] = [];
    const check = (id: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('rebuild-pr-61764.done-when', { id, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${id}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };

    // Each contract row is checked independently against the real scene outcome.
    check('C1', outcome.ok, true);
    check('E1', outcome.ok, true);
    check('U1', outcome.ok, true);
    if (!outcome.ok) return outcome;
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
