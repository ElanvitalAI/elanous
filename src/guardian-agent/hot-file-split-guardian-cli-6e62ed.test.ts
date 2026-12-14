import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { simCli } from '../ux-sim/in-process-cli.js';
import { registerGuardianCommands, registerReapCommands } from './guardian-cli.js';

test('guardian voice and resource commands have independent modules and remain registered', () => {
  const source = readFileSync(new URL('./guardian-cli.ts', import.meta.url), 'utf8');
  expect(source).toContain('../cli/guardian-cli-voice.js');
  expect(source).toContain('../cli/guardian-cli-reap.js');
  const loop = new Command(); const res = new Command();
  registerGuardianCommands(loop); registerReapCommands(res);
  const guardian = loop.commands.find(c => c.name() === 'guardian')!;
  expect(guardian.commands.map(c => c.name())).toContain('voice');
  expect(guardian.commands.map(c => c.name())).toContain('pulse');
  expect(res.commands.map(c => c.name())).toEqual(['reap', 'host']);
});

test('the CLI exposes the extracted guardian and resource commands', async () => {
  const scenes = [
    { args: ['loop', 'guardian', 'voice'], usage: 'Usage: elanous loop guardian voice', detail: 'on stdin' },
    { args: ['res', 'reap'], usage: 'Usage: elanous res reap', detail: 'register [options]' },
    { args: ['res', 'host', 'pick'], usage: 'Usage: elanous res host pick', detail: '--no-record' },
  ];

  for (const { args, usage, detail } of scenes) {
    const result = await simCli([...args, '--help'], { mode: 'spawn', allowPaths: [args] });
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(usage);
    expect(result.stdout).toContain(detail);
  }
}, 15_000);

test('guardian status reads the isolated instance through the CLI', async () => {
  const args = ['loop', 'guardian', 'status'];
  const result = await simCli([...args, '--json'], { mode: 'spawn', allowPaths: [args] });
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ last: null, recent: [] });
});

test('resource reap register writes to the isolated instance through the CLI', async () => {
  const args = ['res', 'reap', 'register'];
  const result = await simCli([...args, '--by', 'repair-fixture', '--pid', '12345', '--ttl', '2m'], { mode: 'spawn', allowPaths: [args] });
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim()).toBe('registered pid 12345 ttl 2m (repair-fixture)');
});
