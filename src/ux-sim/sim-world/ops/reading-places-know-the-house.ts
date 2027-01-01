import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const registry = (...names: string[]): string => JSON.stringify({ version: 1, seats: names.map(address => ({ address, host: 'local', wake: 'none', replyBody: 'agent', optIn: false })) });
const federation = (seat: string): string => JSON.stringify({ version: 1, seats: { [seat]: { runtime: 'shell', host: 'local', cwd: '/tmp', title: seat } }, spaces: { main: { coordinator: seat, seats: [seat] } } });
const fleet = (host: string): string => JSON.stringify({ workers: [{ host, state: 'gone' }] });

/** A headquarters as it is: `~/.elanous` is a link, its state lies in another folder, its seats in `~/elanous-hq/seat-state`. Beside it a test house. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READING-PLACES-KNOW-THE-HOUSE', title: 'A run that was given the real folder of the operating house reads its seats, declaration and spot list; a test house reads its own',
  run: async ({ universeRoot, recorder }) => {
    mkdirSync(join(universeRoot, 'home'), { recursive: true });
    const home = realpathSync(join(universeRoot, 'home')), link = join(home, '.elanous'), real = join(home, '.elanous-hqstate'), test = join(home, 'a-test-house');
    const put = (dir: string, name: string, text: string): void => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), text); };
    put(real, 'federation.json', federation('HOUSEDECLARED')); symlinkSync(real, link);
    put(join(home, 'elanous-hq/seat-state'), 'seat-registry.json', registry('HOUSESEATA', 'HOUSESEATB')); put(join(home, 'elanous-hq/seat-state/RES/graph-state/spot-workers'), 'fleet.json', fleet('house-spot'));
    put(join(test, '.elanous'), 'federation.json', federation('TESTDECLARED')); put(join(test, 'seat-state'), 'seat-registry.json', registry('TESTSEATA'));
    const work = join(home, 'work'), probe = join(work, 'probe.ts'), from = (path: string) => JSON.stringify(join(REPO, path));
    put(work, 'probe.ts', `import { effectiveInstanceRoot, prodInstanceRoot } from ${from('src/instance/resolve.ts')};
import { declaredFederationSeats } from ${from('src/msg/seat-mail-trust.ts')};
import { parseOwner } from ${from('src/release-loop/checklist.ts')};
import { readRetiredPlacementHosts } from ${from('src/resource-ledger/host-registry.ts')};
const owner = (seat: string) => { try { return parseOwner(seat).seat === seat; } catch { return false; } };
console.log('RESULT ' + JSON.stringify({ seats: [...declaredFederationSeats()].sort(), owners: ['HOUSEDECLARED', 'TESTDECLARED'].filter(owner),
  gone: [...readRetiredPlacementHosts(effectiveInstanceRoot(), new Date())], oldNameQuestion: effectiveInstanceRoot() === prodInstanceRoot() }));
process.exit(0);`);
    const ask = (stateDir: string): unknown => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, ELANOUS_STATE_DIR: stateDir };
      for (const key of ['ELANOUS_CONFIG_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_HQ_UNIVERSE', 'ELANOUS_SEAT_STATE', 'ELANOUS_TEST_USER_HOME', 'ELANOUS_TEST_USER_HOME_PID']) delete env[key];
      const run = Bun.spawnSync([process.execPath, probe], { cwd: work, env });
      const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '));
      return line ? JSON.parse(line.slice('RESULT '.length)) : run.stderr.toString().slice(-600);
    };
    const r = { link: ask(link), realFolder: ask(real), testHouse: ask(test) };
    recorder.event('houses', r);
    const house = { seats: ['HOUSEDECLARED', 'HOUSESEATA', 'HOUSESEATB'], owners: ['HOUSEDECLARED'], gone: ['house-spot'] };
    // The question the other places ask keeps its answer: nothing that starts, removes or spends is woken by this change.
    const want = { link: { ...house, oldNameQuestion: true }, realFolder: { ...house, oldNameQuestion: false }, testHouse: { seats: ['TESTDECLARED', 'TESTSEATA'], owners: ['TESTDECLARED'], gone: [], oldNameQuestion: false } };
    return { ok: JSON.stringify(r) === JSON.stringify(want), diff: JSON.stringify(r) };
  },
}];
