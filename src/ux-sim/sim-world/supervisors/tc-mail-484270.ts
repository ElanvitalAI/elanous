// HAND-102 technical decision (TC-MAIL-484270): the 0.4.24 `pytest -k 'organ_tick_stale'`
// selection is not a supported repository test entry point: no tracked test bears that name.
// pytest.ini only sets pythonpath; it does not register such a selection. Collection with pytest
// was not verified on this host (pytest is not installed). Do not report zero collected as a pass.
//
// Supported stale injection/recovery: `eln sim run ops/FU-RECOVERY-B57D5757392989BC79BB-344`.
// The registered pack and expectation live under src/ux-sim/worlds/{packs,expect}/ops/ with
// the same lowercase slug. The scene in src/ux-sim/sim-world/ops/fu-recovery-b57d5757392989bc79bb-344.ts
// drives src/kit/director-catch/live.ts and src/kit/stage-meter/node.ts. It checks an open
// restart-tick prescription and tick recovery, NOT an actual process restart or write failure.
// Actual interrupted-trigger restart is separately covered by `eln sim run
// ops/FU-RECOVERY-B57D5757392989BC79BB-19`, scene src/ux-sim/sim-world/ops/
// fu-recovery-b57d5757392989bc79bb-19.ts and src/loops/trigger-registry.ts.
// Write-failure tests in src/loops/orchestrator/tick.test.ts cover board/heartbeat writes,
// not an organ stale-tick write failure. No combined stale injection + failed write + restart
// scene is established by this decision; that coverage remains unsupported. The -344 scene
// registers the operated triggers before injecting stale timestamps, as required by the watcher.
import { simWorldScenarios as staleScenes } from '../ops/fu-recovery-b57d5757392989bc79bb-344.js';
import { restartSteward } from '../ops/fu-recovery-b57d5757392989bc79bb-19.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-484270',
  title: 'Record HAND-102 stale tick coverage decision',
  async run(ctx) {
    const stale = staleScenes.find(scene => scene.id === 'FU-RECOVERY-B57D5757392989BC79BB-344');
    if (!stale) return simWorldFailure('missing stale scenario', 'registered stale scenario missing');
    const staleResult = await stale.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'stale') });
    if (!staleResult.ok) return staleResult;
    const restart = await restartSteward(join(ctx.universeRoot, 'restart'));
    ctx.recorder.event('hand-102-decision', { pytest: 'not established', stale: 'ops/FU-RECOVERY-B57D5757392989BC79BB-344', writeFailure: 'unsupported in organ stale scene', restart: 'separate trigger scene only' });
    if (restart.before !== '2026-12-21T08:06:17.686Z' || restart.after !== '2026-12-21T08:31:00.000Z' || restart.starts.join(',') !== 'steward-mail condition,steward-mail max-wait')
      return simWorldFailure(JSON.stringify(restart), 'restart coverage differs from decision');
    return { ok: true };
  },
}];
