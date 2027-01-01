import assert from 'node:assert/strict';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63861-PROOF',
  title: 'The Windows clone command runs and cleans up through the shipped entry',
  async run(ctx) {
    const base = '11111111-1111-4111-8111-111111111111';
    const clone = '22222222-2222-4222-8222-222222222222';
    const script = join(ctx.universeRoot, 'script.ps1');
    writePs1File(script, 'Write-Output hello');
    let name = '', present = false, executed = 0, deleted = 0, fail = false;
    const run: PrlRun = args => {
      const [op, target] = args;
      if (op === 'list' && target === '-i') return { status: 0, stdout: `ID: {${target === '-i' && args[2] === 'base' ? base : clone}}` };
      if (op === 'snapshot-list') return { status: 0, stdout: '{"snapshot-id":{"name":"snapshot"}}' };
      if (op === 'list') return { status: 0, stdout: JSON.stringify([{ name: 'base', uuid: base }, ...(present ? [{ name, uuid: clone }] : [])]) };
      if (op === 'clone') { name = args[3]!; present = true; return { status: 0, stdout: '' }; }
      if (op === 'delete') { assert.equal(target, clone); present = false; deleted++; return { status: 0, stdout: '' }; }
      if (op === 'exec' && args.at(-1)?.startsWith('Set-Location')) { executed++; return fail ? { status: null, stdout: '', timedOut: true } : { status: 0, stdout: '' }; }
      if (op === 'exec' && args.at(-1)?.startsWith('[Convert]::ToBase64String')) return { status: 0, stdout: Buffer.from('artifact').toString('base64') };
      return { status: 0, stdout: '' };
    };
    const invoke = async () => {
      const p = new Command().exitOverride();
      registerWinOfficeCommands(p, undefined, run);
      await p.parseAsync(['win', 'clone', 'run', '--host', 'sim-host', '--base', 'base', '--snapshot', 'snapshot', '--script', script, '--output', ctx.universeRoot, '--artifact', 'result.txt'], { from: 'user' });
    };
    const old = console.log; let output = '';
    try {
      console.log = value => { output = String(value); };
      await invoke();
      const result = JSON.parse(output);
      assert.equal(readFileSync(join(result.output, 'result.txt'), 'utf8'), 'artifact');
      assert.equal(JSON.parse(readFileSync(result.journal, 'utf8')).stage, 'deleted');
      assert.equal(executed, 1); assert.equal(deleted, 1); assert.equal(present, false);
      fail = true; output = '';
      await assert.rejects(invoke(), /guest script timeout/);
      assert.equal(output, ''); assert.equal(executed, 2); assert.equal(deleted, 2); assert.equal(present, false);
    } finally { console.log = old; }
    return { ok: true };
  },
}];
