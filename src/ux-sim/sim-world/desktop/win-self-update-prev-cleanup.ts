import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { relinkInstallCurrent } from '../../../cli/self-update.js';
import { debug } from '../../../debug/log.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SELF-UPDATE-PREV-CLEANUP',
  title: 'Windows relink removes stale links and tolerates a locked backup',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'relink-prev-'));
    const original = debug.log;
    try {
      const version = '0.4.16-aaaaaaaaaaaa';
      const next = '0.4.17-bbbbbbbbbbbb';
      const target = join(root, 'versions', version);
      const other = join(root, 'versions', next);
      const entry = join('node_modules', 'elanous', 'bin', 'elanous.mjs');
      for (const dir of [target, other]) {
        mkdirSync(join(dir, 'node_modules', 'elanous', 'bin'), { recursive: true });
        writeFileSync(join(dir, entry), '// intact');
      }
      const current = join(root, 'current');
      const record = join(root, 'install.json');
      const metadata = '{"version":"0.4.16"}\n';
      writeFileSync(record, metadata);
      symlinkSync(target, current, 'junction');
      const dead = process.pid + 1;
      const stale = () => readdirSync(root).filter(name => name.startsWith('.current-'));
      symlinkSync(target, join(root, `.current-prev-${dead}`), 'junction');
      symlinkSync(other, join(root, `.current-dev-${dead}`), 'junction');
      assert.equal(stale().length, 2);
      const before = realpathSync(current);
      relinkInstallCurrent(root, version, 'win32', { isPidAlive: () => false });
      assert.deepEqual(stale(), []);
      assert.equal(realpathSync(current), before);
      assert.equal(readFileSync(record, 'utf8'), metadata);
      ctx.recorder.event('relink.cleaned', { remaining: stale().length });

      const directory = join(root, '.current-prev-x');
      const active = join(root, `.current-prev-${process.pid}`);
      const busy = join(root, `.current-prev-${dead}`);
      mkdirSync(directory);
      symlinkSync(other, active, 'junction');
      symlinkSync(target, busy, 'junction');
      const logs: unknown[] = [];
      debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
        if (category === 'self-update' && event === 'relink-prev-cleanup-failed') logs.push([data?.path, data?.code]);
      }) as typeof debug.log;
      relinkInstallCurrent(root, next, 'win32', {
        isPidAlive: () => false,
        unlinkSync(path) {
          if (path === busy) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
          unlinkSync(path);
        },
      });
      assert.deepEqual(logs, [[busy, 'EBUSY']]);
      assert.ok(lstatSync(directory).isDirectory());
      assert.equal(realpathSync(active), realpathSync(other));
      assert.ok(lstatSync(busy).isSymbolicLink());
      assert.equal(realpathSync(current), realpathSync(other));
      assert.equal(readFileSync(record, 'utf8'), metadata);
      for (const dir of [target, other]) assert.equal(readFileSync(join(dir, entry), 'utf8'), '// intact');
      ctx.recorder.event('relink.locked', { failures: logs.length });
      return { ok: true };
    } finally {
      debug.log = original;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
