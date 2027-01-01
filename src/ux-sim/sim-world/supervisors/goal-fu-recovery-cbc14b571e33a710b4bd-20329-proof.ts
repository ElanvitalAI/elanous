// Recovery proof for FU-RECOVERY-CBC14B571E33A710B4BD-20329:
// Verifies nexus/ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN is registered and passes.
import { strict as assert } from 'node:assert';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios as nexusScenes } from '../nexus/elan-ask-run-a825d0eb-a0f2-455f-bf1a-092d5e37e062-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-CBC14B571E33A710B4BD-20329-PROOF',
  title: 'Multi-computer running work list and stop recovery proof',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    try {
      assert.equal(
        simWorldScenes('nexus')?.has('ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN'),
        true,
        'nexus/ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN scene must be registered',
      );
      assert.equal(
        sceneModule('nexus', 'ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN'),
        'src/ux-sim/sim-world/nexus/elan-ask-run-a825d0eb-a0f2-455f-bf1a-092d5e37e062-rest-open.ts',
      );
      const scene = nexusScenes.find((item) => item.id === 'ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN');
      assert.ok(scene, 'registered nexus scene must exist');
      const result = await scene.run(ctx);
      assert.equal(result.ok, true, result.ok ? undefined : result.reason);
      ctx.recorder.event('recovery.nexus-running-scene', { registered: true, result: 'passed' });
      return { ok: true };
    } finally {
      if (before) setElanousConfigDir(before);
      else resetElanousConfigDir();
    }
  },
}];
