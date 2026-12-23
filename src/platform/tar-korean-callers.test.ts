// WIN-KOREAN-USER-FILES — Windows tar.exe on an English PC reads its arguments in the ANSI code page, so a Korean account folder
// passed as an argument cannot be opened. A stand-in tar refuses such arguments; the product code must still make its archives.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { applyChatLogs, loadChatLogPolicy, planChatLogs } from '../mss/logging/chat-archive.js';
import { bundleInstalledWizardPlugin } from '../plugins/maker/market-bundle.js';

const kept = { PATH: process.env.PATH, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_EXPORT_REDACTIONS: process.env.ELANOUS_EXPORT_REDACTIONS };
const roots: string[] = [];
afterEach(() => {
  for (const [key, value] of Object.entries(kept)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function koreanHome(): string {
  const root = mkdtempSync(join(tmpdir(), 'tar-korean-')); roots.push(root);
  const real = spawnSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim();
  const bin = join(root, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'tar'), `#!/bin/sh\nif printf '%s' "$*" | LC_ALL=C grep -q '[^ -~]'; then echo 'Error opening archive: Failed to open' >&2; exit 1; fi\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'tar'), 0o755);
  process.env.PATH = `${bin}${delimiter}${kept.PATH}`;
  const home = join(root, '홍길동'); mkdirSync(home);
  expect(spawnSync('tar', ['-czf', join(home, 'x.tgz'), '-C', bin, 'tar'], { env: process.env }).status).toBe(1);
  return home;
}

test.skipIf(process.platform === 'win32')('old chat logs of a Korean account are bundled', () => {
  const dir = koreanHome();
  writeFileSync(join(dir, 'chat-20261101010101.log'), '안녕\n');
  const policy = loadChatLogPolicy();
  expect(applyChatLogs(dir, planChatLogs(dir, policy, Date.parse('2026-12-22T12:00:00Z'))).map(r => [r.files, r.error])).toEqual([[1, undefined]]);
});

test.skipIf(process.platform === 'win32')('a plugin made in a Korean account is bundled for the market', () => {
  const home = koreanHome(), plugin = join(home, 'plugin'), output = join(home, 'out');
  process.env.ELANOUS_STATE_DIR = home;
  process.env.ELANOUS_EXPORT_REDACTIONS = join(home, 'private.tsv');
  writeFileSync(process.env.ELANOUS_EXPORT_REDACTIONS, '# empty\n');
  mkdirSync(plugin);
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'demo-plugin', version: '0.1.0', description: 'Demo', extensions: { 'ai.elanous': { capabilities: ['fs:workdir'] } } }));
  const { artifact } = bundleInstalledWizardPlugin(plugin, output, join(home, 'no-config.json'));
  expect(spawnSync('tar', ['-tzf', '-'], { input: readFileSync(artifact), encoding: 'utf8' }).stdout.split('\n')).toContain('plugin.json');
});

test('the support bundle names its work folder as the working folder', () => {
  const source = readFileSync(join(import.meta.dir, '../cli/doctor-bundle.ts'), 'utf8');
  expect(source).toContain("spawnSync('tar', ['-czf', '-', ...files], { cwd: work,");
});
