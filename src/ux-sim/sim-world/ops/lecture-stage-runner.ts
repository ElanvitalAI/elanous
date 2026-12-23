import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTalk } from '../../../stage/acts.js';
import { createStage } from '../../../stage/runner.js';
import { renderStage, stageChecks, stageInput } from '../../../cli/stage-cli.js';
import { createPlayback } from '../../../stage/playback.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LECTURE-STAGE-RUNNER', title: 'Presenter runs a talk',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `talk-${ctx.seed}`); mkdirSync(root, { recursive: true });
      const file = join(root, 'talk.yaml');
      writeFileSync(file, `title: Example\nminutes: 4\nacts:\n  - {id: a, title: First, minutes: 1, line: Welcome, live: live-a, backup: a.mp4}\n  - {id: b, title: Second, minutes: 1, line: Continue, live: live-b, backup: b.mp4}\n  - {id: c, title: Third, minutes: 1, line: Next, live: live-c, backup: c.mp4}\n  - {id: d, title: Fourth, minutes: 1, line: Finish, live: live-d, backup: d.mp4}\n`);
      const parsed = await readTalk(file); if (!parsed.ok) throw Error(parsed.why); assert.equal(parsed.ok, true);
      const checks = await stageChecks(parsed.talk, {
        backup: async path => ({ item: '', state: path === 'b.mp4' ? 'not-ready' : 'ready' }),
        live: async () => ({ item: '', state: 'ready' }),
        network: async () => ({ item: '', state: 'not-measured', why: 'unavailable' }),
        player: async () => ({ item: '', state: 'not-ready', why: 'missing' }),
        subscriptions: async () => [{ item: 'Subscriptions', state: 'not-measured' }],
      });
      assert.match(checks, /Second: backup: not-ready/); assert.match(checks, /Network: not-measured/); assert.match(checks, /Video player: not-ready/);
      let now = 0; const stage = createStage(parsed.talk, () => now);
      assert.match(renderStage(stage), /Act 1 of 4: First/); assert.match(renderStage(stage), /Act left: 60s \| Talk left: 240s/); assert.match(renderStage(stage), /Next: Welcome/);
      const played: string[] = [];
      const playback = createPlayback((view) => { played.push(`start ${view.show} ${view.source}`); return { stop: () => played.push('stop') }; }, message => { throw Error(message); });
      playback.show(stage.view());
      stageInput(stage, playback, 'right'); assert.equal(stage.view().show, 'LIVE'); stageInput(stage, playback, 'b'); assert.match(renderStage(stage), /BACKUP: b.mp4/); stageInput(stage, playback, 'b'); assert.equal(stage.view().show, 'LIVE');
      assert.deepEqual(played.slice(0, 7), ['start LIVE live-a', 'stop', 'start LIVE live-b', 'stop', 'start BACKUP b.mp4', 'stop', 'start LIVE live-b']);
      stageInput(stage, playback, 'left'); assert.equal(stage.view().act, 1);
      now = 1000; stageInput(stage, playback, 'space'); now = 2000; stage.advance('watch'); now = 2300; stage.advance('watch'); assert.equal(stage.view().act, 3);
      now = 3000; stageInput(stage, playback, 'right'); now = 4000; stageInput(stage, playback, 'right'); assert.equal(stage.view().act, 4); assert.match(renderStage(stage), /End of talk/); stageInput(stage, playback, 'q');
      writeFileSync(file, 'acts: ['); assert.equal((await readTalk(file)).ok, false);
      ctx.recorder.event('lecture-stage', { checked: true, finalAct: 4 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'Presenter controls or readiness check failed'); }
  },
}];
