import { expect, test } from 'bun:test';
import { constants, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';

// Run the actual SimKit CLI in a disposable source tree, not a switch in production or the live checkout.
test('undo measurement scene goes red without the legacy fallback and green when restored', async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  const copy = mkdtempSync(join(tmpdir(), 'undo-heading-takeout-'));
  try {
    for (const name of readdirSync(repo)) {
      if (name === 'src' || name === 'bin' || name === 'scripts') cpSync(join(repo, name), join(copy, name), { recursive: true, mode: constants.COPYFILE_FICLONE });
      else symlinkSync(join(repo, name), join(copy, name));
    }
    const file = join(copy, 'src/kit/fleet-conductor/graph-nodes.ts');
    const original = readFileSync(file, 'utf8');
    const repair = " || (g.external === true && /^UNDO-MEASURE-[a-f0-9]{24}\\n/u.test(g.goal) && g.id === `ELAN-JUDGE-UNDO-MEASURE-${g.goal.split('\\n')[0]!.toUpperCase()}`)";
    expect(original.split(repair)).toHaveLength(2);
    const run = async () => {
      const p = await simCli(['sim', 'run', 'supervisors/GOAL-CASE-REPAIR-5D09CDAA-23265-1-PROOF', '--cell', 'CASE-REPAIR-5D09CDAA-23265-1', '--seeds', '1'], { mode: 'spawn', entrypoint: join(copy, 'bin/elanous.mjs'), cwd: copy, allowPaths: [['sim', 'run']] });
      return { status: p.exitCode, text: p.stdout + p.stderr };
    };
    writeFileSync(file, original.replace(repair, ''));
    const red = await run();
    expect(red.status, red.text).toBe(1);
    expect(red.text).toContain('legacy shipment refused:');
    expect(red.text).toContain('Goal heading is missing; pull request creation refused.');
    writeFileSync(file, original);
    const green = await run();
    console.info(`takeout red (exit ${red.status}):\n${red.text}\nrestored (exit ${green.status}):\n${green.text}`);
    expect(green.status).toBe(0);
    expect(green.text).toContain('pass 1/1');
    expect([red.status, red.text.includes('legacy shipment refused:'), red.text.includes('Goal heading is missing; pull request creation refused.'), green.status, green.text.includes('pass 1/1')]).toEqual([1, true, true, 0, true]);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
// source: 내부 문서 `SIMKIT` — two isolated SimKit runs plus a disposable source copy.
}, 180_000);
