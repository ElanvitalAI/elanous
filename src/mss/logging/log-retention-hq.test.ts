// LOG-SAYS-IT-ONCE: only headquarters keeps three days and 3,000 MB of log; every other computer keeps the defaults.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HQ_LOG_RETENTION, LOG_RETENTION_DEFAULTS, retentionHere } from './log-store.js';

test('a person keeps 500 MB and 24 hours, headquarters 3,000 MB and 72, and a retention that was asked for stays', () => {
  expect(Object.values(LOG_RETENTION_DEFAULTS)).toEqual([7, 500, 24]);
  expect(retentionHere(LOG_RETENTION_DEFAULTS, () => false)).toBe(LOG_RETENTION_DEFAULTS);
  expect(retentionHere(LOG_RETENTION_DEFAULTS, () => true)).toBe(HQ_LOG_RETENTION);
  expect(Object.values(HQ_LOG_RETENTION)).toEqual([7, 3_000, 72]);
  expect(retentionHere(LOG_RETENTION_DEFAULTS, () => { throw new Error('unreadable'); })).toBe(LOG_RETENTION_DEFAULTS);
  const own = { ...LOG_RETENTION_DEFAULTS };
  expect(retentionHere(own, () => true)).toBe(own);
});

test('the computer is told by its own federation: none, another one, itself', () => {
  const home = mkdtempSync(join(tmpdir(), 'log-retention-hq-')), dir = join(home, '.elanous');
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ hq: { hostName: 'desk-one' } }));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ELANOUS_STATE_DIR: dir };
    const kept = (): number => {
      const run = Bun.spawnSync([process.execPath, '-e', `const s = await import(${JSON.stringify(join(import.meta.dir, 'log-store.ts'))});
        console.log('MB ' + s.retentionHere(s.LOG_RETENTION_DEFAULTS).maxDbMb);`], { env });
      return Number(/^MB (\d+)$/mu.exec(run.stdout.toString())?.[1]);
    };
    expect(kept()).toBe(LOG_RETENTION_DEFAULTS.maxDbMb);
    writeFileSync(join(dir, 'federation.yaml'), 'hq:\n  authorityLocation: desk-two\n');
    expect(kept()).toBe(LOG_RETENTION_DEFAULTS.maxDbMb);
    writeFileSync(join(dir, 'federation.yaml'), 'hq:\n  authorityLocation: desk-one\n');
    expect(kept()).toBe(HQ_LOG_RETENTION.maxDbMb);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
