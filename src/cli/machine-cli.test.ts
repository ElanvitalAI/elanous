import { setDefaultTimeout, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { machineConfigPath } from '../roles/machine-name.js';
import { loadMachineLedger, machineLedgerPath, machineMarkdownPath, renderLedgerMarkdown } from '../machines/machine-ledger.js';
import { readMachineProfile } from '../roles/machine-profile.js';
import { exerciseTerminalKit } from '../ux-sim/sim-world/fleet/machine-onboard-terminal-kit.js';
import { registerMachineCommands } from './machine-cli.js';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

test('machine render --check rejects stale Markdown and passes after render', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-render-cli-'));
  const previous = process.cwd();
  const original = console.log;
  const output: string[] = [];
  console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
  try {
    const run = async (args: string[]) => {
      const program = new Command();
      registerMachineCommands(program);
      await program.parseAsync(['node', 'elanous', 'machine', ...args]);
    };
    await run(['render', '--check']);
    expect(output.at(-1)).toBe('machine render --check OK');
    expect(readFileSync(machineMarkdownPath(previous), 'utf8')).toBe(renderLedgerMarkdown(loadMachineLedger(previous)));
    mkdirSync(join(root, 'docs/ops'), { recursive: true });
    writeFileSync(machineLedgerPath(root), stringify({ title: 'Ledger', policy: ['YAML source'], machines: [{ id: 'mbp', name: 'mbp', specs: 'M5', locationStatus: 'office', role: 'work', duties: 'build' }], devices: [], rules: [], changes: [] }));
    process.chdir(root);
    await expect(run(['render', '--check'])).rejects.toThrow('missing');
    await run(['render']);
    await run(['render', '--check']);
    expect(readFileSync(machineMarkdownPath(root), 'utf8')).toBe(renderLedgerMarkdown(loadMachineLedger(root)));
    writeFileSync(machineMarkdownPath(root), 'stale');
    await expect(run(['render', '--check'])).rejects.toThrow('stale');
    await run(['ledger-set', 'mbp', 'role', 'control']);
    await run(['render', '--check']);
    expect(loadMachineLedger(root).machines[0]?.role).toBe('control');
  } finally { process.chdir(previous); console.log = original; rmSync(root, { recursive: true, force: true }); }
});

test('registered --test CLI sets and shows an isolated profile end-to-end', () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-cli-process-'));
  try {
    const env = { ...process.env, NODE_ENV: 'test', ELANOUS_STATE_DIR: root };
    const run = (args: string[]) => spawnSync('bun', ['bin/elanous.mjs', '--test', ...args], { encoding: 'utf8', env });
    const set = run(['machine', 'set', '--id', 'demo', '--duty', 'workstation', '--seat', 'control:1']);
    expect(set.status).toBe(0);
    expect(set.stdout).toContain('demo · workstation · control:1');
    const show = run(['machine', 'show']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('demo · config · workstation · control:1');
    const captureHelp = run(['machine', 'capture', '--help']);
    expect(captureHelp.status).toBe(0);
    expect(captureHelp.stdout).toContain('Capture a machine profile without reading credential values');
    expect(captureHelp.stdout).toContain('--out <file>');
    const plan = run(['machine', 'setup', 'plan', '--platform', 'macos', '--profile', 'default', '--json']);
    expect(plan.status).toBe(0);
    expect(JSON.parse(plan.stdout)).toMatchObject({ kind: 'machine-setup-plan', platform: 'macos', profile: 'default', dryRun: true });
    const planHelp = run(['machine', 'setup', 'plan', '--help']);
    expect(planHelp.status).toBe(0);
    expect(planHelp.stdout).toContain('--platform <platform>');
    const apply = run(['machine', 'setup', 'apply', '--platform', 'linux', '--json']);
    expect(apply.status).toBe(0);
    expect(JSON.parse(apply.stdout)).toMatchObject({ kind: 'machine-setup-apply-result', platform: 'linux', applied: false, attempted: 0 });
    const source = join(root, 'source-machine.json');
    writeFileSync(source, JSON.stringify({ kind: 'machine-capture', schemaVersion: 1, platform: 'darwin', packages: {
      status: 'captured', formulaeStatus: 'captured', casksStatus: 'captured', tapsStatus: 'captured',
      formulae: [{ name: 'ripgrep' }], casks: [], taps: ['homebrew/cask'],
    } }));
    const copy = run(['machine', 'apply', '--from', source, '--json']);
    expect(copy.status).toBe(0);
    expect(JSON.parse(copy.stdout)).toMatchObject({ kind: 'machine-setup-apply-result', applied: false, attempted: 0 });
    const applyHelp = run(['machine', 'apply', '--help']);
    expect(applyHelp.stdout).toContain('--from <capture>');
    expect(applyHelp.stdout).toContain('--yes');
    expect(applyHelp.stdout).toContain('--distribution <name>');
    expect(applyHelp.stdout).toContain('--wsl-user <name>');
    expect(applyHelp.stdout).toContain('--resume');
    const doctorHelp = run(['doctor', '--help']);
    expect(doctorHelp.status).toBe(0);
    expect(doctorHelp.stdout).not.toMatch(/^\s+capture\b/m);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('machine command includes capture and both apply surfaces', () => {
  const program = new Command();
  registerMachineCommands(program);
  const machine = program.commands.find(command => command.name() === 'machine');
  expect(machine?.commands.map(command => command.name())).toEqual(expect.arrayContaining(['setup', 'apply', 'capture']));
  expect(machine?.commands.find(command => command.name() === 'setup')?.commands.map(command => command.name()))
    .toEqual(expect.arrayContaining(['plan', 'apply']));
});

test('joined machine refuses a different profile id and leaves its join identity intact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-cli-joined-'));
  try {
    mkdirSync(join(root, 'control'));
    writeFileSync(join(root, 'control', 'join.json'), JSON.stringify({ url: 'http://127.0.0.1:31413/', machine: 'msb1', token: 'a'.repeat(64) }), { mode: 0o600 });
    const program = new Command();
    registerMachineCommands(program, root);
    await expect(program.parseAsync(['node', 'elanous', 'machine', 'set', '--id', 'demo', '--duty', 'compute', '--seat', 'control:1']))
      .rejects.toThrow('machine id demo differs from joined machine msb1');
    expect(readMachineProfile(root)).toBeUndefined();
    const original = console.log;
    console.log = () => {};
    try {
      await program.parseAsync(['node', 'elanous', 'machine', 'set', '--id', 'msb1', '--duty', 'compute', '--seat', 'control:1']);
      expect(readMachineProfile(root)).toEqual({ id: 'msb1', duties: ['compute'], seats: { control: { rank: 1 } } });
    } finally { console.log = original; }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('machine set migrates a legacy identifier without losing the previous id', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-cli-legacy-'));
  const old = console.log;
  console.log = () => {};
  try {
    mkdirSync(join(root, 'control'));
    writeFileSync(machineConfigPath(root), '{"machine":"mbp"}');
    const program = new Command();
    registerMachineCommands(program, root);
    await program.parseAsync(['node', 'elanous', 'machine', 'set', '--id', 'msb1', '--duty', 'compute', '--duty', 'character', '--seat', 'control:2']);
    expect(readMachineProfile(root)).toEqual({ id: 'msb1', duties: ['compute', 'character'], seats: { control: { rank: 2 } } });
  } finally { console.log = old; rmSync(root, { recursive: true, force: true }); }
});

test('machine set patches only given fields and show reports id, source, duties and ranked seats', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-cli-'));
  const output: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
  const run = async (args: string[]) => {
    const program = new Command();
    registerMachineCommands(program, root);
    await program.parseAsync(['node', 'elanous', 'machine', ...args]);
  };
  try {
    await run(['set', '--id', 'msb1', '--duty', 'compute', '--duty', 'character', '--seat', 'control:2']);
    expect(readMachineProfile(root)).toEqual({ id: 'msb1', duties: ['compute', 'character'], seats: { control: { rank: 2 } } });
    expect(statSync(machineConfigPath(root)).mode & 0o777).toBe(0o600);
    await run(['show', '--json']);
    expect(JSON.parse(output.at(-1)!)).toEqual({ id: 'msb1', source: 'config', duties: ['compute', 'character'], seats: { control: { rank: 2 } } });
    await run(['set', '--duty', 'edge', '--seat', 'bot:3']);
    expect(readMachineProfile(root)).toEqual({ id: 'msb1', duties: ['compute', 'character', 'edge'], seats: { control: { rank: 2 }, bot: { rank: 3 } } });
    await run(['set', '--clear-duties', '--clear-seats']);
    expect(readMachineProfile(root)).toEqual({ id: 'msb1', duties: [], seats: {} });
    await expect(run(['set', '--seat', 'control:100'])).rejects.toThrow('invalid seat');
  } finally { console.log = original; rmSync(root, { recursive: true, force: true }); }
});

test('machine capture and apply transfer the macOS terminal kit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-terminal-kit-'));
  try {
    await exerciseTerminalKit(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
