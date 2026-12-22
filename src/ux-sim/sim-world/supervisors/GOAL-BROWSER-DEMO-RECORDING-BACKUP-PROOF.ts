import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-DEMO-RECORDING-BACKUP-PROOF',
  title: 'Three copied recordings survive source loss and replay the corresponding failed live scene',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'demo-backup-'));
    const backup = join(root, 'backup');
    async function cli(...args: string[]) {
      const program = new Command().exitOverride();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, { out: { log: line => { output = line; } }, exit: n => { status = n; } });
      await program.parseAsync(['browser', 'demo-backup', ...args], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(status, result.ok ? 0 : 1);
      return result;
    }
    try {
      assert.equal((await cli('status', backup)).ok, false);
      for (const scene of ['A', 'B', 'C']) {
        // Synthetic media tests copying, not actual Mac/Windows video capture or full demo semantics.
        const recording = join(root, `${scene}.media`);
        const bytes = Buffer.from(`synthetic-media-${scene}`);
        writeFileSync(recording, bytes);
        const calls: string[] = [];
        const run = await browserBridgeAction({ async agentAction(action, { selector }) {
          calls.push(action + selector);
          return { clicked: selector };
        } }, 'recipe', { runId: scene, recipe: JSON.stringify({ name: scene,
          questions: { ready: { type: 'noul' } },
          steps: [{ layer: 'dom', target: { 'data-el': `scene-${scene}` } }],
        }) }, { ledgerRoot: root });
        assert.equal(run.outcome, 'done');
        assert.deepEqual(calls, [`click[data-el="scene-${scene}"]`]);
        const replay = (run.scene as { path: string }).path;
        const args = ['save', backup, '--scene', scene, '--recording', recording, '--replay', replay];
        assert.equal((await cli(...args)).ok, false);
        assert.equal((await cli(...args, '--redaction-verified')).ok, true);
        assert.equal((await cli(...args, '--redaction-verified')).ok, false); // Never overwrite a set.
        rmSync(recording);
        rmSync(join(root, scene), { recursive: true });
        assert.deepEqual(readFileSync(join(backup, scene, 'recording')), bytes);
        assert.deepEqual(await cli('replay', backup, '--scene', scene), { ok: true, scene, mode: 'simkit-replay' });
      }
      const complete = await cli('status', backup);
      assert.equal(complete.ok, true);
      assert.deepEqual(complete.rows.map((r: { scene: string; recordingReady: boolean; replayReady: boolean }) =>
        [r.scene, r.recordingReady, r.replayReady]), [['A', true, true], ['B', true, true], ['C', true, true]]);
      // A missing video must not prevent the independently verified replay fallback.
      rmSync(join(backup, 'A', 'recording'));
      const degraded = await cli('status', backup);
      assert.equal(degraded.ok, false);
      assert.equal(degraded.rows[0].replayReady, true);
      assert.equal((await cli('replay', backup, '--scene', 'A')).ok, true);
      writeFileSync(join(backup, 'B', 'replay.simkit.json'), '{}');
      assert.equal((await cli('replay', backup, '--scene', 'B')).ok, false);
      assert.equal((await cli('status', backup)).rows[1].replayReady, false);
      assert.equal((await cli('replay', backup, '--scene', '../C')).ok, false);
      const invalid = join(root, 'invalid.json');
      writeFileSync(invalid, JSON.stringify({ schema: 'simkit/browser-run@1',
        plan: [{ layer: 'dom', target: { 'data-el': 'expected' } }],
        expected: [{ layer: 'dom', target: { 'data-el': 'different' } }], missing: [] }));
      assert.equal((await cli('save', join(root, 'bad-set'), '--scene', 'A', '--recording', invalid,
        '--replay', invalid, '--redaction-verified')).ok, false);
      recorder.event('browser-demo-backup', { recordings: 3, replays: 3, syntheticMedia: true });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
