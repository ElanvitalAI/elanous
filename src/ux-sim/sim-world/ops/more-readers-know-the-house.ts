import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

/** A headquarters as it is: `~/.elanous` is a link and the check receipts lie in `~/elanous-hq/seat-state`. Beside it a test house. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MORE-READERS-KNOW-THE-HOUSE', title: 'Under either name of the operating house a pull request card shows its check, and a window server is never tied to a test',
  run: async ({ universeRoot, recorder }) => {
    mkdirSync(join(universeRoot, 'home'), { recursive: true });
    const home = realpathSync(join(universeRoot, 'home')), link = join(home, '.elanous'), real = join(home, '.elanous-hqstate'), test = join(home, 'a-test-house');
    for (const dir of [real, test]) mkdirSync(dir); symlinkSync(real, link);
    const head = 'a'.repeat(40), green = join(home, 'elanous-hq/seat-state/RES/evidence/PREGATE-GREEN', `7-${head}`);
    mkdirSync(green, { recursive: true }); writeFileSync(join(green, 'receipt.json'), JSON.stringify({ pr: 7, head, status: 'LIGHT_PASS', at: '2026-12-29T03:00:00.000Z' }));
    const work = join(home, 'work'), probe = join(work, 'probe.ts'), from = (path: string) => JSON.stringify(join(REPO, path));
    mkdirSync(work);
    writeFileSync(probe, `import { effectiveInstanceRoot } from ${from('src/instance/resolve.ts')};
import { endWithTestOwner } from ${from('src/els/test-holder-cleanup.ts')};
import { readPrCard } from ${from('src/kit/pr-card/live.ts')};
console.log('RESULT ' + JSON.stringify({ check: JSON.stringify(readPrCard(7)).includes('LIGHT_PASS'), tiedToATest: endWithTestOwner(effectiveInstanceRoot(), () => {}) }));
process.exit(0);`);
    const ask = (stateDir: string): unknown => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, ELANOUS_STATE_DIR: stateDir, ELS_TEST_OWNER_PID: String(process.pid) };
      for (const key of Object.keys(env)) if (key !== 'ELANOUS_STATE_DIR' && key !== 'ELS_TEST_OWNER_PID' && /^(ELANOUS|ELS)_/u.test(key)) delete env[key];
      env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      const run = Bun.spawnSync([process.execPath, probe], { cwd: work, env });
      const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '));
      return line ? JSON.parse(line.slice('RESULT '.length)) : run.stderr.toString().slice(-600);
    };
    const r = { link: ask(link), realFolder: ask(real), testHouse: ask(test) };
    recorder.event('houses', r);
    const house = { check: true, tiedToATest: false };
    return { ok: JSON.stringify(r) === JSON.stringify({ link: house, realFolder: house, testHouse: { check: false, tiedToATest: true } }), diff: JSON.stringify(r) };
  },
}];
