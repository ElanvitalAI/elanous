// TEST-LEFTOVERS-REMOVED: a run leaves nothing of the preload behind, and its folders stay until the last file is done.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (outcome: 'pass' | 'fail') => {
  const root = mkdtempSync(join(tmpdir(), 'preload-leftovers-')), temp = join(root, 'tmp');
  mkdirSync(temp);
  const file = (name: string) => { const path = join(root, `${name}.test.ts`);
    writeFileSync(path, `import { afterAll, expect, test } from 'bun:test'; import { existsSync } from 'node:fs'; import { conatusDataDir } from ${JSON.stringify(join(process.cwd(), 'src/domains/conatus-data-dir.js'))};
      const own = [process.env.ELANOUS_STATE_DIR!, process.env.CODEX_HOME!, process.env.GH_CONFIG_DIR!];
      const here = () => own.filter(p => p.startsWith(${JSON.stringify(temp)}) && existsSync(p)).length;
      afterAll(() => console.log('LAST ${name} ' + here()));
      test('${name}', () => { expect(here()).toBe(3); const kept = process.env.ELANOUS_STATE_DIR; delete process.env.ELANOUS_STATE_DIR; delete process.env.CONATUS_DATA_DIR;
        expect(existsSync(conatusDataDir())).toBe(true); process.env.ELANOUS_STATE_DIR = kept; expect('${outcome}').toBe('pass'); });`);
    return path; };
  const env: Record<string, string | undefined> = { ...process.env, TMPDIR: temp };
  for (const key of ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'CODEX_HOME', 'GH_CONFIG_DIR']) delete env[key];
  try {
    const r = Bun.spawnSync({ cmd: [process.execPath, 'test', file('a'), file('b')], cwd: process.cwd(), env, stdout: 'pipe', stderr: 'pipe' });
    return { code: r.exitCode, last: r.stdout.toString().match(/LAST \w \d/g), left: readdirSync(temp), out: r.stderr.toString() };
  } finally { rmSync(root, { recursive: true, force: true }); }
};

for (const outcome of ['pass', 'fail'] as const) {
  test(`a run that ends in ${outcome} removes its own folders, after the last file`, () => {
    const r = run(outcome);
    expect(r.code === 0, r.out).toBe(outcome === 'pass');
    expect(r.last, r.out).toEqual(['LAST a 3', 'LAST b 3']);
    expect(r.left).toEqual([]);
  });
}
