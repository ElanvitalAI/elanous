import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withTestEnv } from '../../../../test/helpers/with-test-home.js';
import { SCENE_CHILD_ROOT_ENV } from '../scene-children.js';
import { runSimWorldPackInProcess } from '../kernel.js';

test('alias requests reach the canonical loop voice once, including across restart', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'alias-reply-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const only = 'GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF';
  try {
    // A non-PID marker exercises kernel cleanup without registering a real process group.
    const inherited = join(runDir, 'caller');
    const runner = join(inherited, String(process.pid));
    mkdirSync(runner, { recursive: true });
    const marker = join(runner, 'caller-owned');
    writeFileSync(marker, '');
    const out = await withTestEnv({ [SCENE_CHILD_ROOT_ENV]: inherited }, async () => {
      const result = await withTestEnv({
        HOME: runDir, TMPDIR: runDir, ELANOUS_STATE_DIR: runDir, ELANOUS_STATE_DIR_SOURCE: 'explicit', [SCENE_CHILD_ROOT_ENV]: join(runDir, 'children'),
      }, () =>
        runSimWorldPackInProcess({
          world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
          expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
        }));
      expect(process.env[SCENE_CHILD_ROOT_ENV]).toBe(inherited);
      return result;
    });
    expect(existsSync(marker)).toBe(true);
    expect(out.rows.filter(row => row.actual !== 'pass')).toEqual([]);
    expect(out.rows.map(row => row.engine)).toEqual(['legacy', 'graph']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
