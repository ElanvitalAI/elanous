import assert from 'node:assert/strict';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsCheckCommands } from '../../../cli/guests-check-cli.js';
import { canDoFile, HOME_GRAPHS } from '../../../device-door/can-do.js';
import { type ReadyDeps } from '../../../device-door/ready-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-FU-RECOVERY-A762EFE1EBE4712B4302-18264-PROOF';
const EXPECTED_IDS = ['door', 'device:screen', 'guest-mode', 'short-text', 'guest-drawing', 'guest-book', 'guest-translation', 'guest-toast', 'offer', 'occasion', 'ai', 'internet', 'power', 'sleep', 'disk'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Guest readiness check remains available through its real command path',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-readiness-proof');
    mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    try {
      const deps: ReadyDeps = {
        root,
        door: async () => ({ open: true, devices: [{ id: 'screen', name: 'Living-room screen', connected: true }] }),
        graphs: installedGraphs,
        ai: async () => 'ready',
        internet: async () => true,
        power: async () => ({ ac: true, awake: true }),
        disk: async () => 2 * 1024 ** 3,
      };
      const output: string[] = [];
      let exitCode = -1;
      const command = new Command();
      registerGuestsCheckCommands(command, deps, (line) => output.push(line), (code) => { exitCode = code; });
      await command.parseAsync(['node', 'eln', 'guests', 'check']);

      // C1: the real command ends successfully and every readiness line is green.
      assert.equal(exitCode, 0, `Expected guests check to end with 0, observed ${exitCode}`);
      assert.ok(output.every((line) => line.startsWith('🟢')), 'Expected every readiness line to be green');
      // E1: removing the repair would expose this exact shipped command, not a shim.
      assert.equal(output.length, EXPECTED_IDS.length, `Expected ${EXPECTED_IDS.length} independent readiness lines, observed ${output.length}`);
      // U1: the command reports the real screen and the guest-day checks, not an empty success.
      assert.ok(output.some((line) => line.includes('Living-room screen') && line.includes('연결됨')), 'Expected the fake device to be checked by the real path');
      assert.ok(output.some((line) => line.includes('손님 모드: 켜짐')), 'Expected guest mode to be checked by the real path');
      ctx.recorder.event('guest-readiness-proof', { expectedIds: EXPECTED_IDS, exitCode, output });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
