import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../cli/land-graph-cli.js';
import * as lane from './rtcu-rehearsal-lane.js';
import { proveRehearsal } from '../ux-sim/sim-world/supervisors/GOAL-RTCU-AZURE-X64-REHEARSAL-LANE-PROOF.js';
import { replay } from '../ux-sim/sim-world/desktop/rtcu-real-machine-spike.js';
import { runRehearsal } from './rtcu-rehearsal-lane.js';

test('real runner: three serial receipts, no overlap, competing lane blocked, failed round retained', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-rehearsal-'));
  try {
    expect(await proveRehearsal(root)).toMatchObject({ runs: 3, overlap: 0, competing: 'blocked', failure: 'retained-lock' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lane refuses a non-Azure or non-x64 host and skipped rounds before deployment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-rehearsal-'));
  try {
    const args = replay(root, 136, []);
    await expect(runRehearsal(args)).rejects.toThrow('No eligible');
    await expect(runRehearsal({ ...args, hosts: args.hosts.map(h => ({ ...h, tags: [...h.tags, 'cloud:azure', 'arch:arm64'] })) }))
      .rejects.toThrow('No eligible');
    await expect(runRehearsal({ ...args, skip: ['doctor=not-in-release'] })).rejects.toThrow('complete rounds');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('public rehearsal CLI reaches lane planning with its head, installer and dedicated world target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-rehearsal-'));
  const args = replay(root, 136, []);
  const original = lane.runRehearsal;
  const spy = spyOn(lane, 'runRehearsal').mockImplementation(input => original({ ...input,
    hosts: args.hosts.map(h => ({ ...h, tags: [...h.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] })),
    transport() { throw Error('Dry-run must not deploy'); },
  }));
  try {
    const command = new Command('land');
    const output: string[] = [];
    registerWinReceiptCommands(command, { root, repo: process.cwd() }, line => output.push(line));
    await command.parseAsync(['win-receipt', 'rehearsal', '136', '--head', args.head,
      '--scenario', args.scenario, '--dry-run', '--installer', 'elanous'], { from: 'user' });
    expect(JSON.parse(output.join(''))).toMatchObject({ result: 'dry-run', rounds: 3, host: 'host-a' });
    expect(spy.mock.calls[0][0]).toMatchObject({ root, pr: 136, head: args.head, installer: 'elanous', dryRun: true });
  } finally { spy.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});
