// 12-31: servers were reserved and then waited up to six minutes, because each text check after a minute fetched the newest main and wrote its files again.
// The live ports on a real repository; main moves on between two checks and the clock is turned forward.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'ONE-MAIN-FOR-ONE-ROUND', title: 'A round checks every text against the main it began with, and the next round asks for the newest', async run(ctx) {
  const real = Date.now, saved = { head: process.env.ELANOUS_UNIVERSE_HEAD_SHA, patch: process.env.ELANOUS_UNIVERSE_PATCH_HASH };
  try {
    delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;   // the round of headquarters, not that of a test body
    const root = join(ctx.universeRoot, `one-main-${ctx.seed}`), hq = join(root, 'hq'), origin = join(root, 'origin.git'), other = join(root, 'other'); mkdirSync(hq, { recursive: true });
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(hq, 'init', '-q', '-b', 'main'); writeFileSync(join(hq, 'a.txt'), 'first'); git(hq, 'add', '.'); git(hq, 'commit', '-qm', 'first');
    git(root, 'clone', '-q', '--bare', hq, origin); git(hq, 'remote', 'add', 'origin', origin); git(root, 'clone', '-q', origin, other);
    let landed = 0; const land = (): string => { writeFileSync(join(other, 'a.txt'), `landed ${++landed} ${ctx.seed}`); git(other, 'commit', '-qam', `landed ${landed}`); git(other, 'push', '-q', 'origin', 'main'); return git(other, 'rev-parse', 'HEAD'); };
    const policy = loadFleetConductorPolicy(), { ports } = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } } as never, { policy: { ...policy, ship: { ...policy.ship, cwd: hq, remote: 'origin' } } });
    const started = real.call(Date); let ahead = 0; Date.now = () => real.call(Date) + ahead;
    const check = async (id: string): Promise<string | undefined> => { await ports.prepareProofs!(undefined, true); return ports.capsulePreflight!('nowhere', [{ id, goal: `Goal ${id}`, files: ['a.txt'] }] as never, 'mission').base; };
    const known = (sha: string): boolean => { try { git(hq, 'cat-file', '-e', sha); return true; } catch { return false; } };

    // The round asks once before its turn. Main then moves with every start, two minutes apart: no check fetches it, and all bodies get one commit.
    const first = (await ports.prepareProofs!()).main; assert.equal(first, git(origin, 'rev-parse', 'main'));
    const bases: (string | undefined)[] = [], newer: string[] = [];
    for (const id of ['A', 'B', 'C', 'D']) { newer.push(land()); ahead += 2 * MIN; bases.push(await check(id)); }
    assert.deepEqual([bases, newer.map(known)], [[first, first, first, first], [false, false, false, false]], 'a check after the places were taken asked for main again');

    // The next round starts from the newest main, and so do its checks.
    const next = (await ports.prepareProofs!()).main; assert.equal(next, newer[3]); land(); ahead += 2 * MIN; assert.equal(await check('E'), next);
    // A main that old is no round's any more: it is asked again.
    ahead += 16 * MIN; assert.equal(await check('F'), git(origin, 'rev-parse', 'main'));
    assert.ok(real.call(Date) - started < 60_000);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a round does not keep the main it began with', diff: String((error as Error)?.stack ?? error).slice(0, 1200) }; }
  finally {
    Date.now = real;
    if (saved.head === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; else process.env.ELANOUS_UNIVERSE_HEAD_SHA = saved.head;
    if (saved.patch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH; else process.env.ELANOUS_UNIVERSE_PATCH_HASH = saved.patch;
  }
} }];
