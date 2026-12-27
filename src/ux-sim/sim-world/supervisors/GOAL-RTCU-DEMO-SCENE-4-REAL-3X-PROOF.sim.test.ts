import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-RTCU-DEMO-SCENE-4-REAL-3X-PROOF.js';

for (const seed of [1, 2]) test(`scene 4 consecutive receipt proof, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene4-consecutive-'));
  const scenario = simWorldScenarios[0]!;
  try {
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors',
      scenario: scenario.id, engine: 'legacy', seed });
    expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy',
      seed, universeRoot, random: () => 0, recorder,
      device: () => { throw Error('No device expected'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('scenario CLI rejects consecutive dry runs before producing receipts', async () => {
  const command = new Command('land');
  const output: string[] = [];
  const prior = process.exitCode;
  const error = spyOn(console, 'error').mockImplementation(() => {});
  try {
    registerWinReceiptCommands(command, { root: tmpdir(), repo: import.meta.dir }, row => output.push(row));
    await command.parseAsync(['win-receipt', 'scenario', '1', '--head', 'a'.repeat(40),
      '--scenario', 'first-run-no-wsl', '--consecutive', '--dry-run'], { from: 'user' });
    expect(error).toHaveBeenCalledWith('land: Consecutive runs require complete live scenarios');
    expect(process.exitCode).toBe(1);
    expect(output).toEqual([]);
  } finally { error.mockRestore(); process.exitCode = prior ?? 0; }
});
