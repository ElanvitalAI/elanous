import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { registerFleetCommands } from './fleet-cli.js';
import * as batch from '../worker/fleet-batch.js';

 test('fleet batch keeps its starting version after current moves', async () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-batch-pin-')));
  const current = join(fixture, 'current');
  const makeVersion = (version: string) => {
    const root = join(fixture, 'versions', version, 'node_modules', 'elanous');
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin', 'elanous.mjs'), '');
    return root;
  };
  const versionA = makeVersion('A');
  const versionB = makeVersion('B');
  symlinkSync(join(fixture, 'versions', 'A'), current);
  const entry = join(current, 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  const goals = join(fixture, 'goals.json');
  // the launch door (GOAL-LINT-NODE) refuses a goal without goal-contract@1 — carry one so the batch reaches runFleetBatch
  writeFileSync(goals, JSON.stringify([{ goal: 'Check the batch start version', contract: {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: 'the batch keeps its starting version', security4: 'none', proof: { kind: 'test', ref: 'src/cli/fleet-cli.version-pin.test.ts', status: 'exists' } }],
    edges: [{ id: 'E1', case: 'current moves to another version mid-batch', expect: 'pinned', proof: { kind: 'test', ref: 'src/cli/fleet-cli.version-pin.test.ts', status: 'exists' } }],
    sim: { device: 'supervisors', status: 'exists' },
    universe: [{ id: 'U1', universe: 'test', event: 'Launch a batch while current is swapped', proof: { kind: 'synthetic', ref: 'bun test src/cli/fleet-cli.version-pin.test.ts', status: 'exists' } }],
  } }]));
  const originalEntry = process.argv[1];
  const originalExitCode = process.exitCode;
  process.argv[1] = entry;
  const run = batch.runFleetBatch;
  const spawned: unknown[] = [];
  const capture = spyOn(batch, 'runFleetBatch').mockImplementation(async (input) => {
    symlinkSync(join(fixture, 'versions', 'B'), join(fixture, 'next'));
    renameSync(join(fixture, 'next'), current);
    expect(realpathSync(join(entry, '..', '..'))).toBe(versionB);
    expect(Object.getOwnPropertyDescriptor(input, 'startVersionRoot')?.value).toBe(versionA);
    expect(input).toHaveProperty('startVersionRoot', versionA);
    // The external execution boundary (fleet.spawn) receives version A after current moved to B.
    const result = await run({ ...input, dryRun: false, hqHost: null, hqIdentity: 'other', byHost: undefined, llmSlots: 1,
      host: { hostname: 'laptop', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1: 0 }, sleep: async () => {},
      fleet: {
        spawn: async (request) => { spawned.push(request.params?.startVersionRoot); return { ok: false, refused: 'captured', selection: null }; },
        collect: async () => ({ refused: 'captured' }),
        stop: async () => ({ ok: false, refused: 'captured' }),
      } } as Parameters<typeof run>[0]);
    return result;
  });
  try {
    const program = new Command();
    registerFleetCommands(program);
    await program.parseAsync(['fleet', 'batch', '--goals-file', goals, '--dry-run'], { from: 'user' });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(spawned).toEqual([versionA]);
  } finally {
    capture.mockRestore();
    process.argv[1] = originalEntry;
    // The captured spawn refuses on purpose, so the batch action sets exitCode 1 — keep it out of the test runner's rc.
    process.exitCode = originalExitCode ?? 0; // bun ignores an undefined assignment
    rmSync(fixture, { recursive: true, force: true });
  }
});
