import { expect, test } from 'bun:test';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { constants, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const scene = 'supervisors/GOAL-CASE-REPAIR-1C487E00-4928-1-PROOF';
const fixed = "      if (f.way !== 'done' && ((f.way === 'again' && f.times > 1) || f.before.some(b => b.cause === f.cause) || f.before.length >= waysMax)) {";
const broken = "      if ((f.way === 'again' && f.times > 1) || f.before.some(b => b.cause === f.cause) || f.before.length >= waysMax) {";

test('SimKit is red without the repeated-done fix and green when restored', async () => {
  const root = resolve(import.meta.dir, '../../..');
  const temp = mkdtempSync(join(tmpdir(), 'run-repair-sim-cut-'));
  const copy = join(temp, 'repo');
  try {
    cpSync(root, copy, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: path => path !== join(root, '.git') && path !== join(root, 'node_modules') });
    symlinkSync(realpathSync(join(root, 'node_modules')), join(copy, 'node_modules'), 'dir');
    const file = join(copy, 'src/kit/elan-organ/run-repair.ts');
    const source = readFileSync(file, 'utf8');
    expect(source.split(fixed)).toHaveLength(2);
    const run = () => simCli(['sim', 'run', scene, '--cell', 'CASE-REPAIR-1C487E00-4928-1'], { mode: 'spawn', cwd: copy, entrypoint: join(copy, 'bin/elanous.mjs'), allowPaths: [['sim', 'run']] });
    writeFileSync(file, source.replace(fixed, broken));
    const red = await run();
    writeFileSync(file, source);
    const green = await run();
    expect([red.exitCode, `${red.stdout}${red.stderr}`.includes('AssertionError [ERR_ASSERTION]: repeated green chooses completion instead of escalation'), green.exitCode, `${green.stdout}${green.stderr}`.includes('pass 5/5')]).toEqual([1, true, 0, true]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 180_000);
