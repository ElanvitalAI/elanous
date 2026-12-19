// Exercise the shipped desktop engine with in-memory test-universe devices, never native input.
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startHandSession } from '../../../../apps/desktop/src/computer-use-engine.js';
import { engineOptions, fakeBackend, fakeHand, fixtureValid, replayBrain, runInputEngineScene, settle } from '../desktop/rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-INPUT-ENGINE-OPS',
  title: 'Native input engine dry-run safety',
  async run(ctx) {
    const desktop = await runInputEngineScene(ctx.random);
    if (!desktop.ok) return desktop;
    const hand = fakeHand([0, 0, 640, 480]);
    const { backend, applied } = fakeBackend();
    const brain = replayBrain();
    const start = await startHandSession(engineOptions({ helper: hand.helper, backend, brain: brain.link }));
    if (!start.ok) return simWorldFailure(`dry-run refused: ${start.reason}`);
    brain.play('computer.commands', { cmds: [
      { cmd_id: 'inside', line: 'click 100 100' },
      { cmd_id: 'outside', line: 'click 900 100' },
    ] });
    await settle();
    hand.press('escape-twice');
    await settle();
    const results = brain.ofType('computer.command.results').flatMap(row => (row.data as { results: unknown[] }).results);
    const summary = {
      results: results.map(row => { const r = row as { cmd_id: string; ok: boolean; error?: string }; return [r.cmd_id, r.ok ? 'ok' : r.error]; }),
      applied, frames: brain.ofType('media.frame.meta').length,
      invalid: brain.sent.filter(row => !fixtureValid(row)).length,
      stopped: start.session.state.stopped,
    };
    const trace = join(ctx.universeRoot, 'native-input-trace.json');
    await writeFile(trace, JSON.stringify(summary));
    const actual = await readFile(trace, 'utf8');
    const expected = JSON.stringify({ results: [['inside', 'ok'], ['outside', 'off_target_window']], applied: [], frames: 0, invalid: 0, stopped: true });
    ctx.recorder.event('native-input.test-universe', summary);
    return actual === expected ? { ok: true } : simWorldFailure(`native input: got ${actual} want ${expected}`);
  },
}];
