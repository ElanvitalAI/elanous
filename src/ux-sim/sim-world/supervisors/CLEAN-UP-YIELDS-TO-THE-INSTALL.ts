import { strict as assert } from 'node:assert';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { debug } from '../../../debug/log.js';
import { defaultPruneVersions, installDevBuild, startDevCleanup } from '../../../cli/self-update.js';
import type { SimWorldScenario } from '../types.js';
import { directoryLease } from '../../../version/directory-lease.js';

const name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`;
const waitFor = async (condition: () => boolean, attempts = 1000) => {
  for (let i = 0; i < attempts; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 10)); }
  throw Error('worker did not reach deletion');
};
const ended = (child: ChildProcess) => new Promise<void>((done, fail) => {
  child.once('error', fail); child.once('close', () => done());
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAN-UP-YIELDS-TO-THE-INSTALL', title: 'A slow deletion yields to the next install and recovers after a kill',
  async run(ctx) {
    const ordinary = join(ctx.universeRoot, 'ordinary');
    mkdirSync(join(ordinary, '1.0.0-333333333333'), { recursive: true });
    mkdirSync(join(ordinary, '.deleting-1.0.0-111111111111-x'));
    const ordinaryPlan = { current: '1.0.0-333333333333', daemonSha: '333333333', keep: 1 };
    const held = directoryLease(ordinary, true);
    assert.ok(held);
    try {
      assert.equal(defaultPruneVersions(ordinaryPlan, ordinary).skipped, 'another clean-up is running');
      assert.equal(existsSync(join(ordinary, '.deleting-1.0.0-111111111111-x')), true);
    } finally { held(); }
    defaultPruneVersions(ordinaryPlan, ordinary);
    assert.deepEqual(readdirSync(ordinary), ['1.0.0-333333333333']);
    defaultPruneVersions(ordinaryPlan, ordinary);
    assert.deepEqual(readdirSync(ordinary), ['1.0.0-333333333333']);
    const root = join(ctx.universeRoot, 'house'), dir = join(root, 'versions');
    const marker = join(root, 'deleting'), script = join(root, 'worker.ts');
    for (const c of '12ab') mkdirSync(join(dir, name(c)), { recursive: true });
    writeFileSync(join(dir, name('1'), 'first'), 'one');
    writeFileSync(join(dir, name('1'), 'second'), 'two');
    mkdirSync(join(dir, '.retired-still-in-use'));
    symlinkSync(`versions/${name('b')}`, join(root, 'current'));
    writeFileSync(join(root, 'install.json'), JSON.stringify({ versionDir: `versions/${name('b')}`, previous: `versions/${name('a')}` }));
    const worker = resolve(import.meta.dir, '../../../cli/dev-cleanup-worker.ts');
    const updater = resolve(import.meta.dir, '../../../cli/self-update.ts');
    const env = { ...process.env };
    if (process.platform === 'darwin') {
      // The network sandbox refuses setuid programs; an unprivileged copy still reads the real process list.
      const bin = join(root, 'bin'); mkdirSync(bin);
      copyFileSync('/bin/ps', join(bin, 'ps')); chmodSync(join(bin, 'ps'), 0o755);
      const signed = spawnSync('/usr/bin/codesign', ['-f', '-s', '-', join(bin, 'ps')], { encoding: 'utf8' });
      assert.equal(signed.status, 0, signed.stderr || String(signed.error));
      env.PATH = `${bin}${delimiter}${env.PATH ?? ''}`;
    }
    writeFileSync(script, `import { work } from ${JSON.stringify(worker)};
import { pruneDevVersions } from ${JSON.stringify(updater)};
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const [root, marker] = process.argv.slice(2);
work({root, current: '${name('b')}', previous: '${name('a')}', proven: ['${'2'.repeat(40)}'], keepHours: 12, most: 1, maxMs: 120000, now: Date.now() + 172800000},
 (p, d) => pruneDevVersions(p, d, undefined, undefined, undefined, undefined, true, path => { rmSync(join(path, 'first')); writeFileSync(marker, path); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000); rmSync(path, {recursive:true, force:true}); }));`);
    const first = spawn(process.execPath, [script, root, marker], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let workerOutput = '';
    first.stdout!.on('data', chunk => { workerOutput += String(chunk); });
    first.stderr!.on('data', chunk => { workerOutput += String(chunk); });
    const firstDone = ended(first);
    try {
      await waitFor(() => {
        if (first.exitCode !== null || first.signalCode !== null) throw Error(`worker exited before deletion: ${workerOutput.trim().replace(/\s*\n\s*/g, ' | ')}`);
        return existsSync(marker);
      }, 6000);
      const result = installDevBuild(root, 'c'.repeat(40), { installRoot: root, noScreen: true, runInstaller: () => {
        const installed = name('c');
        mkdirSync(join(dir, installed, 'node_modules/elanous/bin'), { recursive: true });
        writeFileSync(join(dir, installed, 'node_modules/elanous/bin/elanous.mjs'), '// fixture');
        rmSync(join(root, 'current')); symlinkSync(`versions/${installed}`, join(root, 'current'));
        writeFileSync(join(root, 'install.json'), JSON.stringify({ versionDir: `versions/${installed}`, commit: 'c'.repeat(40) }));
        return { status: 0, stderr: '' };
      } });
      assert.equal(result.versionName, name('c'));
      const blockedPlan = { root, current: name('c'), previous: name('b'), proven: ['2'.repeat(40)], keepHours: 12, most: 0, maxMs: 120000 };
      const blocked = spawn(process.execPath, [worker, 'work', JSON.stringify(blockedPlan)], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
      let output = '';
      blocked.stdout!.on('data', chunk => { output += String(chunk); });
      await ended(blocked);
      assert.match(output, /another clean-up is running/);
      assert.ok(readdirSync(dir).some(n => n.startsWith('.deleting-')));
      first.kill('SIGKILL'); await firstDone;
      assert.ok(!existsSync(join(dir, name('1'))));
      assert.ok(readdirSync(dir).some(n => n.startsWith('.deleting-')));
      const plan = { root, current: name('c'), previous: name('b'), proven: ['2'.repeat(40)], keepHours: 12, most: 0, maxMs: 120000 };
      const next = spawn(process.execPath, [worker, 'work', JSON.stringify(plan)], { cwd: root, stdio: 'ignore' });
      await ended(next);
      assert.ok(!readdirSync(dir).some(n => n.startsWith('.deleting-')));
      assert.ok(existsSync(join(dir, '.retired-still-in-use')));
      const rows: Array<{ event: string; data: unknown }> = [];
      const off = debug.registerSink({ name: 'cleanup-start-scene', emit: row => rows.push({ event: row.event, data: row.data }) });
      try {
        startDevCleanup(join(root, 'missing'), name('c'), name('b'));
        await waitFor(() => rows.some(row => row.event === 'dev-cleanup-finished'));
        const end = rows.find(row => row.event === 'dev-cleanup-finished')!;
        assert.equal((end.data as { removed: number }).removed, 0);
        assert.match(String((end.data as { skipped: string }).skipped), /ENOENT/);
      } finally { off(); }
      ctx.recorder.event('cleanup.yields', { installed: result.versionName, recovered: true });
      return { ok: true };
    } finally { if (first.exitCode === null && first.signalCode === null) { first.kill('SIGKILL'); await firstDone; } }
  },
}];
