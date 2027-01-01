import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handTurn, personContinues, writeHandStop } from '../browser-shared/hand-hold.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { closedPlaceProfile } from './closed-place.js';
import { handFileCallReject, handFileCommandReject, handFileReject, handFileRules, handFilesShut, standsBehindHandFiles } from './hand-files.js';
import { unwrapSandboxArgv } from './runshell-invocation-hold.js';
import { applySandbox, buildMacOsProfile, resolveBwrapPath } from './sandbox.js';

let root = '', prior: string | undefined, config: string | undefined;
beforeEach(() => { prior = process.env.ELANOUS_STATE_DIR; config = getElanousConfigDirOverride() ?? undefined; root = realpathSync(mkdtempSync(join(tmpdir(), 'hand-files-'))); process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root); });
afterEach(() => { if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior; if (config) setElanousConfigDir(config); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });

test('a file tool never writes there, a command only while the stop holds', () => {
  const file = join(root, 'computer-use', 'hand-go-on.json');
  for (const path of [file, `${file}.x`, join(root, 'computer-use'), join(root, 'x', '..', 'computer-use', 'hand-stop.json')]) expect(handFileReject(path)).toBeString();
  for (const path of [join(root, 'computer-users'), join(root, 'notes.md')]) expect(handFileReject(path)).toBeNull();
  expect(handFileCallReject({ file_path: file, content: 'x' }, '/')).toBeString();
  expect(handFileCallReject({ file_path: file }, '/')).toBeNull(); // reading
  expect(handFilesShut()).toBe(false);
  expect(handFileCommandReject(`rm ${file}`)).toBeNull();
  expect(applySandbox({ command: ['true'], cwd: root }).command).toEqual(['true']);
  writeHandStop(root, 'tray');
  expect(handFilesShut()).toBe(true);
  expect(handFileCommandReject(`rm ${file}`)).toBeString();
  expect(handFileCommandReject(['rm', '-r', join(root, 'computer-use')])).toBeString();
  expect(handFileCommandReject('rg computer-use src')).toBeNull();
  expect(handTurn.run({ begunAt: Date.now() + 1000, said: true }, handFilesShut)).toBe(false);
  personContinues(root);
  expect(handFilesShut()).toBe(false);
});

test('while it holds every command stands behind the shut folder, and the approval still reads the command inside', () => {
  mkdirSync(join(root, 'work')); writeFileSync(join(root, 'work', 'a'), '');
  const inside = (command: string[]) => unwrapSandboxArgv(command[0]!, command.slice(1), join(root, 'work'));
  const before = applySandbox({ command: ['/bin/cat', 'a'], cwd: join(root, 'work'), sandbox: 'auto' }).command;
  writeHandStop(root, 'tray');
  const read = inside(before);
  for (const sandbox of ['off', 'auto'] as const) {
    const { command } = applySandbox({ command: ['/bin/cat', 'a'], cwd: join(root, 'work'), sandbox });
    if (process.platform === 'darwin' || resolveBwrapPath()) expect(command[0]).not.toBe('/bin/cat');
    expect(inside(command)).toEqual(sandbox === 'off' ? ['/bin/cat', 'a'] : read); // as without a stop
  }
  const mac = applySandbox({ command: ['/bin/cat'], cwd: root }, { platform: 'darwin' }).command;
  if (process.platform !== 'darwin') { expect(mac[0]).toBe('/usr/bin/sandbox-exec'); expect(mac[2]).toEndWith(handFileRules().join('\n')); }
  expect(applySandbox({ command: ['x'], cwd: root }, { platform: 'win32' }).command).toEqual(['x']);
});

test('macOS: no rule that opens a file follows the shut folder', () => {
  const rules = handFileRules().join('\n');
  expect(rules).toContain(`(subpath "${join(root, 'computer-use')}")`);
  expect(rules).toContain(`(literal "${root}")`);
  for (const profile of [buildMacOsProfile({ cwd: root, network: 'inherit' }), closedPlaceProfile('/tmp/x', '/home/x', undefined, ['/home/x/new.txt'])]) {
    expect(standsBehindHandFiles(['/usr/bin/sandbox-exec', '-p', profile, 'sh'], [])).toBe(true);
    expect(standsBehindHandFiles(['/usr/bin/sandbox-exec', '-p', `${profile}\n(allow file-write*)`, 'sh'], [])).toBe(false);
  }
  expect(standsBehindHandFiles(['sh'], [])).toBe(false);
});
