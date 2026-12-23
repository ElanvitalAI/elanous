import { liveProfilePorts } from '../agent-rights/live.js';
import { afterEach, expect, test } from 'bun:test';
import { agentRightsFor, profilePrompt, runProfileCommand, type ProfilePorts } from '../agent-rights/profile.js';
import { commandSource, installedCommands, vocabularyGap } from './action-commands.js';

import { Command } from 'commander';
import { registerMsgCommands } from '../../cli/msg-cli.js';
import { registerWorkCommands } from '../../cli/work-cli.js';
import { collectCommandEntrances } from '../../self-dev/entrance-inventory.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { simWorldScenarios as organActionProofScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-ORGAN-ACTION-COMMANDS-EXIST-PROOF.js';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new Command();
registerMsgCommands(cli);
registerWorkCommands(cli);
const rights = { ...agentRightsFor('steward-mail')!, commands: () => collectCommandEntrances(cli) };
const ctx = { agent: 'COS', by: 'OP' };
for (const argv of [['eln', 'msg', 'read', '401810'], ['eln', 'work', 'show', 'CELL']]) {
  test(`COS refuses ${argv.join(' ')} before exec`, async () => {
    const calls: string[][] = [];
    const ports: ProfilePorts = {
      hosts: () => [], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
      exec(args) { calls.push([...args]); return { rc: 2, out: 'unknown command' }; },
    };
    const result = await runProfileCommand(rights, { cmd: 'run', argv }, ports, ctx);
    expect(calls).toEqual([]);
    expect(result?.line).toContain('vocabulary gap');
  });
}
test('COS sees registered one-item reads', () => {
  const text = profilePrompt(rights);
  expect(text).toContain('eln msg thread <id>');
  expect(text).toContain('eln work who <cell>');
});

test('supervisors proof on both engines', async () => {
  expect(organActionProofScenarios.map(s => s.id)).toEqual(['GOAL-ORGAN-ACTION-COMMANDS-EXIST-PROOF']);
  const root = mkdtempSync(join(tmpdir(), 'organ-actions-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-ORGAN-ACTION-COMMANDS-EXIST-PROOF', engine: 'both', seed: 1,
      stateRoot: root, runId: 'organ-action-commands', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual([
      ['pass', 'pass', null], ['pass', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, rights.profile.timeoutSec * 1000);

test('missing inventory, aliases, nested verbs and option values', () => {
  const root = new Command();
  const group = root.command('mail').alias('m').option('--to <seat>');
  group.command('thread <id>');
  const table = collectCommandEntrances(root);
  expect(vocabularyGap(table, ['m', '--to', 'COS', 'thread', '401810'])).toBeNull();
  expect(vocabularyGap(table, ['--config-dir', 'state', 'm', '--to', 'COS', 'read'])).toContain('vocabulary gap');
  expect(vocabularyGap(table, ['invented'])).toContain('vocabulary gap');
  expect(vocabularyGap(rights.commands(), ['work', 'cell', 'missing'])).toContain('vocabulary gap');
  let revision = 'working';
  const source = commandSource(() => revision, () => {
    if (revision === 'working') return table;
    throw Error('inventory unavailable');
  });
  expect(source('eln', rights.profile.timeoutSec)).toEqual(table);
  revision = 'broken';
  expect(vocabularyGap(source('eln', rights.profile.timeoutSec), ['mail', 'thread'])).toContain('vocabulary gap');
});

test('SSH and tree actions consult only their target inventory before refusing', async () => {
  for (const prefix of [['ssh', 'fixture', 'eln'], ['bun', 'bin/elanous.mjs']]) {
    const calls: string[][] = [];
    const ports: ProfilePorts = {
      hosts: () => ['fixture'], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
      exec(args) {
        calls.push([...args]);
        return { rc: 0, out: JSON.stringify({ entrances: rights.commands() }) };
      },
    };
    const result = await runProfileCommand(rights, { cmd: 'run', argv: [...prefix, 'msg', 'read', '401810'] }, ports, ctx);
    expect(result?.line).toContain('vocabulary gap');
    expect(calls).toEqual([[...prefix, 'self', 'entrances', '--json']]);
  }
});

const savedCwd = process.cwd();
const savedPath = process.env.PATH;
const tempDirs: string[] = [];
afterEach(() => {
  process.chdir(savedCwd);
  process.env.PATH = savedPath;
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

test('incomplete table without parent command is rejected with 0 exec calls', async () => {
  const incomplete = [{ path: ['msg', 'thread'], aliases: [], options: [] }];
  expect(vocabularyGap(incomplete, ['msg', 'read', '401810'])).toContain('vocabulary gap');
  const source = commandSource(() => 'v1', () => incomplete);
  expect(source('eln', rights.profile.timeoutSec)).toEqual([]);
  const calls: string[][] = [];
  const ports: ProfilePorts = {
    hosts: () => [], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
    exec(args) { calls.push([...args]); return { rc: 0, out: 'ok' }; },
  };
  const r = await runProfileCommand({ ...rights, commands: () => incomplete }, { cmd: 'run', argv: ['eln', 'msg', 'read', '401810'] }, ports, ctx);
  expect(calls).toEqual([]);
  expect(r?.status).toBe('refused');
  expect(r?.line).toContain('vocabulary gap');
});

test('PATH switch between two eln installs invalidates cache, updates prompt and refuses old command', async () => {
  const writeEln = (dir: string, entrances: unknown[]) => {
    const bin = join(dir, 'eln');
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ entrances })}'\n`);
    chmodSync(bin, 0o755);
  };
  const dirA = mkdtempSync(join(tmpdir(), 'eln-a-'));
  const dirB = mkdtempSync(join(tmpdir(), 'eln-b-'));
  tempDirs.push(dirA, dirB);
  const cliA = new Command();
  cliA.command('msg').command('thread <id>');
  cliA.command('work').command('who <cell>');
  const cliB = new Command();
  cliB.command('msg').command('conversation <id>');
  cliB.command('work').command('who <cell>');
  writeEln(dirA, collectCommandEntrances(cliA));
  writeEln(dirB, collectCommandEntrances(cliB));

  const liveRights = { ...agentRightsFor('steward-mail')!, commands: installedCommands };
  const calls: string[][] = [];
  const ports: ProfilePorts = {
    hosts: () => [], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
    exec(args) { calls.push([...args]); return { rc: 0, out: 'ok' }; },
  };

  process.env.PATH = `${dirA}:${savedPath ?? ''}`;
  expect(profilePrompt(liveRights)).toContain('eln msg thread <id>');
  const okA = await runProfileCommand(liveRights, { cmd: 'run', argv: ['eln', 'msg', 'thread', '401810'] }, ports, ctx);
  expect(okA?.status).toBe('done');
  expect(calls).toEqual([['eln', 'msg', 'thread', '401810']]);

  process.env.PATH = `${dirB}:${savedPath ?? ''}`;
  const promptB = profilePrompt(liveRights);
  expect(promptB).toContain('conversation');
  expect(promptB).not.toContain('thread');
  const refusedOld = await runProfileCommand(liveRights, { cmd: 'run', argv: ['eln', 'msg', 'thread', '401810'] }, ports, ctx);
  expect(refusedOld?.status).toBe('refused');
  expect(refusedOld?.line).toContain('vocabulary gap');
  expect(calls).toEqual([['eln', 'msg', 'thread', '401810']]);
});

test('supervisors/GOAL-REPAIR-46835-PROOF · relative PATH uses the profile installation for both inventory and action', async () => {
  const caller = mkdtempSync(join(tmpdir(), 'eln-caller-'));
  const target = mkdtempSync(join(tmpdir(), 'eln-target-'));
  tempDirs.push(caller, target);
  for (const [dir, verb] of [[caller, 'thread'], [target, 'conversation']] as const) {
    const entrances = [['msg'], ['msg', verb]].map(path => ({ path, aliases: [], options: [] }));
    writeFileSync(join(dir, 'eln'), `#!/bin/sh
if [ "$*" = "self entrances --json" ]; then
  echo '${JSON.stringify({ entrances })}'
else
  echo "${verb} install ran $*"
fi
`, { mode: 0o755 });
  }
  process.chdir(caller);
  process.env.PATH = '.';
  const eff = agentRightsFor('steward-mail')!;
  const local = { ...eff, profile: { ...eff.profile, cwd: target } };
  const ports = liveProfilePorts(target, { sshHosts: [] });
  const act = (verb: string) => runProfileCommand(local, { cmd: 'run', argv: ['eln', 'msg', verb, '401810'] }, ports, ctx);
  expect((await act('thread'))?.status).toBe('refused');
  expect((await act('conversation'))?.line).toContain('conversation install ran msg conversation 401810');
});

test('an unchanged launcher follows its own current link across upgrades', async () => {
  const prefix = mkdtempSync(join(tmpdir(), 'eln-prefix-'));
  tempDirs.push(prefix);
  const bin = join(prefix, 'bin');
  mkdirSync(bin);
  const current = join(prefix, 'current');
  const launcher = join(bin, 'eln');
  writeFileSync(launcher, '#!/bin/sh\nexec /bin/cat "' + current + '/inventory.json"\n');
  chmodSync(launcher, 0o755);
  for (const verb of ['thread', 'conversation']) {
    const root = new Command();
    root.command('msg').command(verb);
    const version = join(prefix, 'versions', verb);
    mkdirSync(version, { recursive: true });
    writeFileSync(join(version, 'inventory.json'), JSON.stringify({ entrances: collectCommandEntrances(root) }));
  }
  process.env.PATH = bin + ':' + savedPath;
  const live = agentRightsFor('steward-mail')!;
  symlinkSync('versions/thread', current);
  expect(profilePrompt(live)).toContain('eln msg thread <id>');
  unlinkSync(current);
  symlinkSync('versions/conversation', current);
  const calls: string[][] = [];
  const ports: ProfilePorts = {
    hosts: () => [], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
    exec(args) { calls.push([...args]); return { rc: 0, out: 'ok' }; },
  };
  const result = await runProfileCommand(live, { cmd: 'run', argv: ['eln', 'msg', 'thread', '401810'] }, ports, ctx);
  expect(calls).toEqual([['eln', 'self', 'entrances', '--json']]);
  expect(result?.status).toBe('refused');
  expect(profilePrompt(live)).toContain('eln msg {conversation}');
});

test('a group with its entire subtree missing cannot authorize arbitrary verbs', () => {
  const partial = [{ path: ['msg'], aliases: [], options: [] }];
  expect(vocabularyGap(partial, ['msg', 'read', '401810'])).toContain('vocabulary gap');
  expect(commandSource(() => 'v1', () => partial)('eln', 1000)).toEqual([]);
});
