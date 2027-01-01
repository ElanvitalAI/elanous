// CHAT-LIST-SURVIVES-A-POWER-CUT — a disk without second names for a file (exFAT, some network folders): the kept list is flushed before it takes its place.
// The disk is played in a program of its own, so that no other test sees it.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'chat-list-links-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const WRITES = `
import { mock } from 'bun:test';
import * as disk from 'node:fs';
const real = { ...disk }, [root, module] = process.argv.slice(-2), did = [], open = new Map();
const short = (path) => String(path).slice(root.length + 1).replace(/\\.\\d+\\.[0-9a-f]{8}\\.tmp$/u, '~');
const played = { ...real,
  openSync: (path, flags, mode) => { const fd = real.openSync(path, flags, mode); open.set(fd, short(path)); return fd; },
  fsyncSync: (fd) => { if (open.get(fd)) did.push('flush ' + open.get(fd)); real.fsyncSync(fd); },
  renameSync: (from, to) => { did.push(short(from) + ' > ' + short(to)); real.renameSync(from, to); },
  linkSync: () => { throw Object.assign(new Error('not here'), { code: 'EPERM' }); },
};
mock.module('node:fs', () => ({ ...played, default: played }));
(await import(module)).writeChatList(root, [{ id: 'a' }]);
const list = did.splice(0);
const { jsonObject, writeKept } = await import(module.replace(/session.chat-list-file\\.ts$/u, 'storage/kept-file.ts'));
writeKept(root + '/config.json', '{}', jsonObject);
console.log(JSON.stringify([list, did]));`;

test('without links: flushed, then renamed, and the same rows in both', () => {
  const ran = Bun.spawnSync([process.execPath, '-e', WRITES, root, join(import.meta.dir, 'chat-list-file.ts')]);
  expect(ran.stderr.toString()).toBe('');
  const [list, settings] = JSON.parse(ran.stdout.toString()) as string[][];
  expect(list).toEqual(['flush index.json~', 'index.json~ > index.json', 'flush index.kept.json~', 'index.kept.json~ > index.kept.json']);
  expect(settings).toEqual(['flush config.json~', 'config.json~ > config.json', 'flush config.json.kept~', 'config.json.kept~ > config.json.kept']); // SETTINGS-SURVIVE-A-POWER-CUT
  expect(readdirSync(root).sort()).toEqual(['config.json', 'config.json.kept', 'index.json', 'index.kept.json']);
  expect(readFileSync(join(root, 'index.kept.json'), 'utf8')).toBe(readFileSync(join(root, 'index.json'), 'utf8'));
}, 30_000);
