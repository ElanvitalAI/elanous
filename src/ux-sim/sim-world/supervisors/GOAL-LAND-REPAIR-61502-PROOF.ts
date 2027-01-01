import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61502-PROOF',
  title: 'The media binary repair stays within the host path policy',
  async run({ recorder }) {
    const root = resolve(import.meta.dir, '../../../..');
    const file = 'src/video-pipeline/recipes/ffmpeg.ts';
    const current = readFileSync(resolve(root, file), 'utf8');
    const rejected = runHostPathLiteralsGate({
      diff: '',
      files: { [file]: { before: '', after: "const local = join(homedir(), 'bin', name);" } },
      log: () => {},
    });
    const repaired = runHostPathLiteralsGate({
      diff: '',
      files: { [file]: { before: '', after: current } },
      log: () => {},
    });
    recorder.event('land-repair-61502.host-path', { rejected, repaired });
    if (rejected !== 1 || repaired !== 0) {
      return simWorldFailure('the host path gate must reject the old fallback and accept the repaired source', JSON.stringify({ rejected, repaired }));
    }
    return { ok: true };
  },
}];
