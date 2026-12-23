import { expect, test, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetCommands } from '../../../cli/fleet-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { simWorldScenarios } from './GOAL-FAIL-CLOSE-REAPS-FU-GOALS-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-reaps-'));
  try { expect(await scene.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('fleet goals --orphans is an isolated read door', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-reaps-cli-'));
  const old = process.env.ELANOUS_STATE_DIR;
  let output = '';
  const write = spyOn(process.stdout, 'write').mockImplementation((text: any, callback: any) => {
    output += text; callback?.(); return true;
  });
  try {
    process.env.ELANOUS_STATE_DIR = universeRoot;
    setElanousConfigDir(universeRoot); resetEffectiveInstanceRoot();
    await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext);
    const cli = new Command(); registerFleetCommands(cli);
    await cli.parseAsync(['fleet', 'goals', '--json'], { from: 'user' });
    expect(JSON.parse(output).map((g: { status: string }) => g.status)).toEqual(['done', 'done']);
    output = '';
    await cli.parseAsync(['fleet', 'goals', '--orphans'], { from: 'user' });
    expect(JSON.parse(output)).toEqual([]);
  } finally {
    write.mockRestore(); resetElanousConfigDir();
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = old;
    resetEffectiveInstanceRoot(); rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
