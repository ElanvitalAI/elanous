import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landGo } from './land-go.js';

test('go admits only the pinned PR and head, and remains valid on a revisit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-go-'));
  try {
    writeFileSync(join(dir, 'main'), 'base\n');
    const env = { LAND_GO_DIR: dir, OPS_RUN_DIR: dir, OPS_IN_PR: '12', OPS_IN_HEAD: 'abc', LAND_GO_PARENT: String(process.pid), LAND_GO_UNTIL: String(Date.now() + 5000) };
    writeFileSync(join(dir, 'go'), JSON.stringify({ pr: 12, head: 'abc' }));
    expect(await landGo(env)).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'ready'), 'utf8'))).toEqual({ pr: '12', head: 'abc', main: 'base' });
    expect(await landGo(env)).toBe(0);
    writeFileSync(join(dir, 'go'), 'no: held');
    expect(await landGo(env)).toBe(75);
    writeFileSync(join(dir, 'go'), JSON.stringify({ pr: 12, head: 'other' }));
    expect(await landGo({ ...env, LAND_GO_UNTIL: '0' })).toBe(75);
    expect(await landGo({ ...env, LAND_GO_PARENT: '999999999' })).toBe(75);
    expect(await landGo({})).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
