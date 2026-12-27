import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function abandon(root: string) {
  const f = fixture(root, 3, 'death');
  const ready = await Promise.all(f.cars.slice(0, 2).map(c => f.ports.prepareLand(c, { main: f.main, commit: c.head, prs: { [c.pr]: c.head }, checks: FAST_CHECKS })));
  assert(ready.every(p => !('result' in p)), `children did not reach go: ${JSON.stringify(ready)}`);
  process.exit(0);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BUNDLE-DIES-IN-THE-MIDDLE', title: 'Children stop when their parent dies; closing the lane returns waiters', async run(ctx) {
  try {
    const root = join(ctx.universeRoot, `${ctx.engine}-death`);
    const child = Bun.spawn([process.execPath, import.meta.path, root], { stdout: 'ignore', stderr: 'ignore', env: process.env });
    assert(await child.exited === 0, 'parent did not leave two ready children');
    const rc = join(root, 'rc'), until = Date.now() + 2_500;
    while ((!existsSync(rc) || readFileSync(rc, 'utf8').trim().split('\n').length < 2) && Date.now() < until) await Bun.sleep(50);
    assert(existsSync(rc) && readFileSync(rc, 'utf8').trim().split('\n').length === 2, 'children did not stop promptly when parent died');
    const codes = readFileSync(rc, 'utf8').trim().split('\n').sort();
    assert(JSON.stringify(codes) === JSON.stringify(['1 75', '2 75']), `children: ${codes}`);
    assert(!existsSync(join(root, 'events')) || !readFileSync(join(root, 'events'), 'utf8').includes('merge-start'), 'a child merged after parent death');
    const expiry = join(root, 'expiry'), runDir = join(root, 'expiry-run');
    mkdirSync(expiry); mkdirSync(runDir); writeFileSync(join(runDir, 'main'), 'main');
    const timed = Bun.spawn([process.execPath, resolve(import.meta.dir, '../../../land-guard/land-go.ts')], { stdout: 'ignore', stderr: 'ignore',
      env: { ...process.env, LAND_GO_DIR: expiry, LAND_GO_PARENT: String(process.pid), LAND_GO_UNTIL: String(Date.now() + 400), OPS_IN_PR: '1', OPS_IN_HEAD: 'head', OPS_RUN_DIR: runDir } });
    const timedRc = await Promise.race([timed.exited, Bun.sleep(2_000).then(() => null)]);
    if (timedRc === null) { timed.kill(); await timed.exited; }
    assert(timedRc === 75, `expired child rc=${timedRc}`);
    const unlock = tryAdvisoryFileLock(join(root, 'land.lock')); assert(unlock, 'lock remains held'); unlock();
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-zero`), 3, 'zero'), r = await f.run(fixtureCarsLimit());
    assert(r.landed.length === 1 && r.sentBack.length === 2, JSON.stringify(r));
    return { ok: true };
    function fixtureCarsLimit() { return f.cars.slice(0, 3); }
  } catch (e) { return simWorldFailure(String(e)); }
} }];
if (import.meta.main) await abandon(process.argv[2]!);
