import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTalk } from '../../../stage/acts.js';
import { createStage } from '../../../stage/runner.js';
import { renderStage, stageChecks, stageInput } from '../../../cli/stage-cli.js';
import { stagePorts } from '../../../cli/stage-cli.js';
import { program } from '../../../index.js';
import { cliRootMaturity } from '../../../maturity/cli-maturity.js';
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
      assert.match(renderStage(stage), /Act left: 59s \| Talk left: 236s/);
      const stageCommand = program.commands.find(command => command.name() === 'stage');
      assert.ok(stageCommand, 'Expected stage command to be registered on CLI program');
      assert.ok(stageCommand.commands.some(command => command.name() === 'check'), 'Expected stage check subcommand');
      assert.ok(stageCommand.commands.some(command => command.name() === 'run'), 'Expected stage run subcommand');
      assert.equal(cliRootMaturity('stage', program.commands), 'beta');
      const intervalRegistry = ctx.readProduct('graphs/policies/setinterval-registry.yaml');
      assert.match(intervalRegistry, /file:\s*src\/cli\/stage-cli\.ts/);
      const missingBackupFile = join(root, 'talk-missing-backup.yaml');
      writeFileSync(join(root, 'a.mp4'), 'backup-video');
      writeFileSync(missingBackupFile, `title: Missing Backup\nminutes: 2\nacts:\n  - {id: a, title: First, minutes: 1, line: Opening, live: live-a, backup: a.mp4}\n  - {id: b, title: Second, minutes: 1, line: Closing, live: live-b, backup: missing.mp4}\n`);
      const parsedMissing = await readTalk(missingBackupFile);
      if (!parsedMissing.ok) throw Error(parsedMissing.why);
      const missingChecks = await stageChecks(parsedMissing.talk, {
        ...stagePorts(missingBackupFile, parsedMissing.talk),
        subscriptions: async () => [{ item: 'Subscriptions', state: 'not-measured' }],
      });
      assert.match(missingChecks, /First: backup: ready/);
      assert.match(missingChecks, /Second: backup: not-ready/);
      let clock2 = 0;
      const stage2 = createStage(parsedMissing.talk, () => clock2);
      const played2: string[] = [];
      const playback2 = createPlayback((view) => { played2.push(`start ${view.show} ${view.source}`); return { stop: () => played2.push('stop') }; }, message => { throw Error(message); });
      playback2.show(stage2.view());
      assert.equal(stage2.view().show, 'LIVE');
      assert.match(renderStage(stage2), /Act 1 of 2: First/);
      assert.match(renderStage(stage2), /LIVE: live-a/);
      clock2 = 1000;
      stageInput(stage2, playback2, 'right');
      assert.equal(stage2.view().act, 2);
      assert.equal(stage2.view().show, 'LIVE');
      assert.match(renderStage(stage2), /LIVE: live-b/);
      clock2 = 2000;
      stageInput(stage2, playback2, 'right');
      assert.equal(stage2.view().act, 2);
      assert.equal(stage2.view().atEnd, true);
      assert.match(renderStage(stage2), /End of talk/);
      assert.equal(stageInput(stage2, playback2, 'q'), false);
      assert.deepEqual(played2, ['start LIVE live-a', 'stop', 'start LIVE live-b', 'stop']);
      ctx.recorder.event('lecture-stage', { checked: true, finalAct: 4 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'Presenter controls or readiness check failed'); }
  },
}];
