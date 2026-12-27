// Partial CHECK-BOX-MAC-WATCH: a Mac must not silently run an unboxed check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECK-BOX-MAC-WATCH',
  title: 'A Mac without a watcher refuses to run an unboxed check',
  async run(ctx) {
    try {
      const bin = join(ctx.universeRoot, 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
      chmodSync(join(bin, 'uname'), 0o755);
      const result = spawnSync('sh', [resolve('scripts/land/check-box.sh'), '24', '16', '0:0:15', 'sh', '-c', 'echo CHECK_RAN; exit 7'], {
        encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot, ELN_BOX_ROOT: ctx.universeRoot, PATH: `${bin}:${process.env.PATH}` }, timeout: 5000,
      });
      assert.equal(result.status, 125, 'unmonitored Mac check must be unmeasured');
      assert.equal(result.stdout, '', 'unboxed command must not run');
      assert.equal(result.stderr.trim(), 'CHECK_BOX_MEMORY macOS memory box unavailable; check not run');
      const normal = spawnSync('sh', [resolve('scripts/land/check-box.sh'), '24', '16', '0:0:15', 'sh', '-c', 'echo CHECK_RAN; exit 7'], {
        encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot, ELN_BOX_ROOT: '', PATH: `${bin}:${process.env.PATH}` }, timeout: 5000,
      });
      assert.equal(normal.status, 7, 'normal Mac invocation must preserve the check exit code');
      assert.equal(normal.stdout, 'CHECK_RAN\n', 'normal Mac invocation must run the check');
      assert.equal(normal.stderr.trim(), 'CHECK_BOX none: not a Linux host', 'normal Mac invocation must use the ordinary unboxed fallback');
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'Mac check ran without a memory box'); }
  },
}];
