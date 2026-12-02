import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuardianCommands } from '../guardian-agent/guardian-cli';
import { runNode } from './res-nodes';
import { OnboardSimulation } from './onboard-simulation';

const host = { detection: { os: 'linux', cpus: 16, ramBytes: 42000000000, container: 'docker' as const, wsl: false }, sanitizePass: true, pregatePass: true, podPass: true };
describe('isolated onboarding integration', () => {
  test('node requires explicit isolation and failure never populates any registry', () => {
    expect(runNode('onboard-simulate', { nodeInput: { message: 'res:onboard:lan-x' } })).toMatchObject({ outcome: 'error' });
    const sim = new OnboardSimulation({ 'lan-x': { ...host, pregatePass: false } });
    expect(runNode('onboard-simulate', { nodeInput: { message: 'res:onboard:lan-x' } }, { onboardSimulation: sim })).toMatchObject({ outcome: 'incident', step: 'pregate', simulated: true });
    expect(sim.membership('lan-x')).toEqual({ ledger: false, els: false, pregatePool: false });
  });
  test('guardian CLI to node returns simulated lan-x receipt', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'onboard-fixture-')), 'hosts.json');
    writeFileSync(path, JSON.stringify({ 'lan-x': host }));
    const lines: string[] = [];
    const previousLog = console.log; const previousExit = process.exitCode;
    try {
      console.log = (...args: unknown[]) => { lines.push(args.join(' ')); };
      const loop = new Command(); registerGuardianCommands(loop);
      await loop.parseAsync(['guardian', 'onboard-simulate', 'res:onboard:lan-x', '--fixture', path], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toEqual({ outcome: 'registered', host: 'lan-x', receipt: { ledger: true, els: true, pregatePool: true, simulated: true } });
      expect(process.exitCode).toBe(previousExit);
    } finally { console.log = previousLog; process.exitCode = previousExit ?? 0; }
  });
});
