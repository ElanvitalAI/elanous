import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './CLEAN-UP-DOES-NOT-FAIL-THE-INSTALL.js';
import { pruneDevVersions } from '../../../cli/self-update.js';

test('the install returns while a separate cleanup is bounded and exclusive', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'install-budget-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    if (!result.ok) throw new Error('scene failed');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('the installed worker records its outcome in the logs database', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-launch-'));
  const current = `0.4.25-dev.0-${'b'.repeat(12)}`, previous = `0.4.25-dev.0-${'a'.repeat(12)}`;
  const currentRoot = join(root, 'versions', current), state = join(root, 'state');
  try {
    mkdirSync(join(currentRoot, 'node_modules/elanous'), { recursive: true });
    mkdirSync(join(root, 'versions', previous), { recursive: true });
    symlinkSync(resolve(import.meta.dir, '../../..'), join(currentRoot, 'node_modules/elanous/src'), 'dir');
    symlinkSync(`versions/${current}`, join(root, 'current'), 'dir');
    writeFileSync(join(root, 'install.json'), JSON.stringify({ versionDir: `versions/${current}`, previous: `versions/${previous}` }));
    const source = resolve(import.meta.dir, '../../../cli/self-update.ts');
    const code = `import { startDevCleanup } from ${JSON.stringify(source)}; startDevCleanup(${JSON.stringify(root)}, ${JSON.stringify(current)}, ${JSON.stringify(previous)});`;
    const env = { ...process.env, NODE_ENV: 'production', ELANOUS_STATE_DIR: state, ELANOUS_PROVEN_VERSIONS: 'a'.repeat(40) };
    const child = spawn(process.execPath, ['-e', code], { cwd: root, env, stdio: 'ignore' });
    await new Promise<void>((done, fail) => { child.once('error', fail); child.once('close', code => code === 0 ? done() : fail(Error(`launcher exited ${code}`))); });
    const dbPath = join(state, 'logs', 'logs.db');
    let found: { data: string } | null = null;
    for (let i = 0; i < 1000 && !found; i++) {
      if (existsSync(dbPath)) try {
        const db = new Database(dbPath, { readonly: true });
        try { found = db.query("SELECT data FROM logs WHERE category = 'self-update' AND event = 'dev-cleanup-finished'").get() as { data: string } | null; } finally { db.close(); }
      } catch { /* the worker may still be creating the database */ }
      if (!found) await new Promise(done => setTimeout(done, 10));
    }
    expect(found).not.toBeNull();
    expect(JSON.parse(found!.data).removed).toBe(0);
    expect(existsSync(join(root, 'versions', current))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a changed install record protects the newly previous version', () => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-recheck-'));
  const name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`;
  const dir = join(root, 'versions'), original = { versionDir: `versions/${name('b')}`, previous: `versions/${name('a')}` };
  try {
    for (const c of '12ab') mkdirSync(join(dir, name(c)), { recursive: true });
    symlinkSync(original.versionDir, join(root, 'current'));
    writeFileSync(join(root, 'install.json'), JSON.stringify(original));
    const through = () => { writeFileSync(join(root, 'install.json'), JSON.stringify({ ...original, previous: `versions/${name('1')}` })); return { status: 0, stdout: '00:01 bun\n', stderr: '' }; };
    const list = () => ({ status: 0, stdout: `${process.pid} ${process.getuid?.() ?? 0} bun\n`, stderr: '' });
    const scan = (pid: string) => ({ status: 0, stdout: `p${pid}\nfcwd\nn${root}\nftxt\nn${process.execPath}\n`, stderr: '' });
    const state = () => ({ status: 0, stdout: 'S\n', stderr: '' });
    const result = pruneDevVersions({ current: name('b'), previous: name('a'), proven: ['2'.repeat(40)], keepHours: 12, most: 10, now: Date.now() + 48 * 3_600_000 }, dir, list, scan, through, state, true);
    expect(result.removed).toEqual([]);
    expect(existsSync(join(dir, name('1')))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
