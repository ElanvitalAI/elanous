import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { captureMachineProfile } from '../../../cli/machine-capture.js';
import { registerMachineCommands } from '../../../cli/machine-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseTerminalKit(root: string) {
  const source = join(root, 'source');
  const target = join(root, 'target');
  const capture = join(root, 'machine.json');
  const bundle = `${capture}.terminal-kit`;
  const ghostty = '.config/ghostty/config';
  const starship = '.config/starship.toml';
  const d2 = 'Library/Fonts/D2Coding.ttc';
  const nerd = 'Library/Fonts/nested/FiraCodeNerdFont.ttf';
  const installed = new Set<string>();
  const installs: string[][] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const output: string[] = [];
  const fixtures = new Map([
    [ghostty, 'font-family = D2Coding\n'],
    [starship, 'add_newline = false\n'],
    [d2, 'fixture D2 bytes\n'],
    [nerd, 'fixture Nerd bytes\n'],
  ]);
  mkdirSync(target, { recursive: true });
  for (const [path, value] of fixtures) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), value);
  }
  writeFileSync(join(source, '.zshrc'), 'example token outside the allowlist');
  symlinkSync(join(source, '.zshrc'), join(source, 'Library/Fonts/linked.ttf'));
  const run = async (args: string[]) => {
    const program = new Command();
    const out = { log: (line: string) => output.push(line) };
    const err = { error: (line: string) => errors.push(line) };
    const setExitCode = (code: number) => exits.push(code);
    registerMachineCommands(program, root, {
      capture: {
        home: source, out, err, setExitCode,
        capture: () => {
          const inventory = captureMachineProfile({ platform: 'darwin', home: source, path: join(root, 'no-brew') });
          return { ...inventory, packages: { ...inventory.packages, tapsStatus: 'captured', taps: [], formulae: [{ name: 'outside-kit' }] } };
        },
      },
      apply: {
        home: target, out, err, setExitCode,
        run: (command, args) => {
          assert.equal(command, 'brew');
          if (args[0] === 'list') return { status: installed.has(args.at(-1)!) ? 0 : 1 };
          if (args[0] === 'install') {
            installs.push([...args]);
            installed.add(args.at(-1)!);
          }
          return { status: 0 };
        },
      },
    });
    await program.parseAsync(['node', 'eln', 'machine', ...args]);
    assert.deepEqual(errors, []);
  };
  const apply = async (file: string, ...flags: string[]) => {
    await run(['apply', '--from', file, '--platform', 'macos', '--json', ...flags]);
    return JSON.parse(output.at(-1)!);
  };
  await run(['capture', '--out', capture]);
  const manifest = JSON.parse(readFileSync(capture, 'utf8'));
  const legacy = join(root, 'legacy.json');
  const { terminalKit, ...inventory } = manifest;
  writeFileSync(legacy, JSON.stringify(inventory));
  assert.equal((await apply(legacy)).terminalKit, undefined);
  assert.equal(installs.length, 0);
  const preview = await apply(capture);
  assert.deepEqual(preview.terminalKit?.files.map((row: { path: string; status: string }) => [row.path, row.status]),
    [...fixtures.keys()].map(path => [path, 'missing']));
  assert.equal(installs.length, 0);
  assert.equal(existsSync(join(target, ghostty)), false);
  assert.equal(existsSync(join(bundle, '.zshrc')), false);
  assert.equal(existsSync(join(bundle, 'Library/Fonts/linked.ttf')), false);
  assert.equal(terminalKit.length, fixtures.size);
  // The destination receives only the export, with no access to the source tree.
  renameSync(source, join(root, 'offline-source'));
  const result = await apply(capture, '--yes');
  assert.deepEqual(exits, []);
  assert.deepEqual(result.failures, []);
  for (const [path, value] of fixtures) {
    assert.equal(readFileSync(join(target, path), 'utf8'), value);
  }
  assert.deepEqual(result.terminalKit.files.map((row: { status: string }) => row.status),
    ['copied', 'copied', 'copied', 'copied']);
  const kitInstalls = [
    ['install', 'homebrew/core/starship'],
    ['install', 'homebrew/core/typst'],
    ['install', '--cask', 'homebrew/cask/antigravity-cli'],
  ];
  assert.deepEqual(installs.slice(-kitInstalls.length), kitInstalls);
  assert.deepEqual(result.terminalKit.brew.map((row: { status: string }) => row.status),
    ['installed', 'installed', 'installed']);
  assert.equal(installs.some(args => args.includes('outside-kit')), false);
  writeFileSync(join(target, starship), 'add_newline = true\n');
  const retry = await apply(capture, '--yes');
  assert.deepEqual(retry.terminalKit.files.map((row: { status: string }) => row.status),
    ['matching', 'different', 'matching', 'matching']);
  assert.deepEqual(retry.terminalKit.brew.map((row: { status: string }) => row.status),
    ['matching', 'matching', 'matching']);
  assert.equal(readFileSync(join(target, starship), 'utf8'), 'add_newline = true\n');
  return { files: result.terminalKit.files, brew: result.terminalKit.brew, legacyUnchanged: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-ONBOARD-TERMINAL-KIT',
  title: 'Transfer the allowlisted macOS terminal kit into a new machine',
  async run(ctx) {
    const observed = await exerciseTerminalKit(mkdtempSync(join(ctx.universeRoot, 'terminal-kit-')));
    ctx.recorder.event('machine.terminal-kit', observed);
    return { ok: true, reason: 'The machine CLI copied missing files, preserved a conflict, installed approved packages and preserved legacy apply behavior.' };
  },
}];
