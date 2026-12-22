import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopAppNeeded, desktopOnly } from './desktop-only.js';

const missing = (path: string) => Object.assign(new Error(`Cannot find module '${path}' from '/x/node_modules/elanous/src/a.ts'`), { code: 'ERR_MODULE_NOT_FOUND' });

test('a command-line install without the desktop source answers in one plain sentence', async () => {
  const run = desktopOnly(async () => { throw missing('../../apps/desktop/src/computer-use-ledger.js'); });
  await expect(run).rejects.toBeInstanceOf(DesktopAppNeeded);
  await expect(run).rejects.toThrow('This works in the Elanous desktop app, not in the command-line install.');
});

test('every other failure and the loaded module pass through', async () => {
  const other = missing('sharp');
  await expect(desktopOnly(async () => { throw other; })).rejects.toBe(other);
  const broken = new Error('apps/desktop/src policy is invalid');
  await expect(desktopOnly(async () => { throw broken; })).rejects.toBe(broken);
  expect(await desktopOnly(async () => 1)).toBe(1);
});

const outcome = (load: () => Promise<unknown>) => desktopOnly(load).then(() => null, (error: unknown) => error as Error & { cause?: unknown });

test('real loads: only a missing desktop file is explained; a desktop file that fails keeps its own error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-only-'));
  try {
    const src = join(root, 'apps/desktop/src');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'needs-package.mjs'), "import 'elanous-package-that-is-not-installed';\n");
    writeFileSync(join(src, 'throws.mjs'), "throw new Error('the ledger is locked');\n");
    expect(await outcome(() => import(join(src, 'gone.mjs')))).toBeInstanceOf(DesktopAppNeeded);
    const dependency = await outcome(() => import(join(src, 'needs-package.mjs')));
    expect(dependency).not.toBeInstanceOf(DesktopAppNeeded);
    expect(dependency?.message).toContain('elanous-package-that-is-not-installed');
    const own = await outcome(() => import(join(src, 'throws.mjs')));
    expect(own).not.toBeInstanceOf(DesktopAppNeeded);
    expect(own?.message).toBe('the ledger is locked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The texts Node 26 and Bun 1.4 give. Node has no `specifier`.
const esm = (message: string, extra: object = {}) => Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND', ...extra });
const FROM = '/x/apps/desktop/src/computer-use-ledger.js';
test.each([
  ['Node, desktop file', esm(`Cannot find module '${FROM}' imported from /x/src/a.js`), true],
  ['Node, package a desktop file needs', esm(`Cannot find package 'sharp' imported from ${FROM}`), false],
  ['Node require, package a desktop file needs', Object.assign(new Error(`Cannot find module 'sharp'\nRequire stack:\n- ${FROM}`), { code: 'MODULE_NOT_FOUND' }), false],
  ['Node on Windows, desktop file', esm("Cannot find module 'C:\\x\\apps\\desktop\\src\\a.js' imported from C:\\x\\src\\a.js"), true],
  ['Bun, desktop file', esm("Cannot find module '../../apps/desktop/src/a.js' imported from /x/src/a.ts", { specifier: '../../apps/desktop/src/a.js', referrer: '/x/src/a.ts' }), true],
  ['Bun, package a desktop file needs', esm(`Cannot find package 'sharp' imported from ${FROM}`, { specifier: 'sharp', referrer: FROM }), false],
])('%s', async (_name, error, explained) => {
  const got = await outcome(async () => { throw error; });
  if (explained) expect(got).toBeInstanceOf(DesktopAppNeeded);
  else expect(got).toBe(error);
});
