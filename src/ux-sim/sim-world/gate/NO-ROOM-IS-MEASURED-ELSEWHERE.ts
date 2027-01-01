// NO-ROOM-IS-MEASURED-ELSEWHERE (12-31): a scene that found no place for its type check was counted like a failure: three pull requests were RED
// although nothing in them had failed. The real check script runs here in a small repository, and its answer goes through the desk's own reader.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Job } from '../../../kit/gate-desk/index.js';
import { buildPregateLightScript, e4Measured, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { NO_TYPE_ROOM, TOOL_MISSING_EXIT } from '../scene-tools.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-ROOM-IS-MEASURED-ELSEWHERE',
  title: 'A scene without a place for its type check is measured on another server and is no failure',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'checkout');
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const put = (path: string, body: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), `${body}\n`); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    const scene = (name: string) => `src/ux-sim/sim-world/judge/${name}.ts`;
    for (const name of ['one', 'two']) {
      put(scene(name), 'export const value = "old";');
      put(`src/ux-sim/worlds/packs/judge/${name}.yaml`, `schema: 1\nworld: judge\nscenarios:\n  - id: ${name.toUpperCase()}\n    module: ${scene(name)}`);
    }
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);');
    // SIM_DEVICE names the answer of each scene: <one>,<two>
    put('bin/elanous.mjs', `
      const says = process.env.SIM_DEVICE.split(',')[process.argv[4] === 'judge/one' ? 0 : 1];
      const totals = { green: { pass: 5, failures: 0 }, room: { pass: 4, failures: 0 }, red: { pass: 4, failures: 1 } }[says];
      const verdict = says === 'room' ? 'not-measured' : says;
      console.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict, totals }));
      process.exit({ green: 0, room: ${TOOL_MISSING_EXIT}, red: 1 }[says]);`);
    git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    for (const name of ['one', 'two']) put(scene(name), 'export const value = "new";');
    git('add', '-A'); git('commit', '-qm', 'two scenes');
    const head = git('rev-parse', 'HEAD');

    const check = (device: string) => {
      const ran = spawnSync(process.execPath, ['-e', buildPregateLightScript()], { cwd, encoding: 'utf8', env: { ...process.env, SIM_DEVICE: device } });
      const job: Job = { schema: 1, key: `scene-${device}`, kind: 'pregate-light', by: 'test', params: { pr: '1', head }, status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'server-a' };
      const out = runPregateLightJob(job, { stateRoot: join(ctx.universeRoot, 'state'), seatState: join(ctx.universeRoot, 'seat'), timeoutMs: Infinity, ratchet: null,
        ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr }) });
      if ('busy' in out) throw new Error(`the desk called the server busy: ${JSON.stringify(out)}`);
      return { rc: out.rc, failed: out.failed === true, why: out.why ?? null };
    };
    const seen = Object.fromEntries(['green,green', 'green,room', 'room,room', 'room,red', 'red,room'].map(device => [device, check(device)]));
    const elsewhere = { rc: null, failed: true, why: `infra pregate-unmeasured on server-a: focused ${NO_TYPE_ROOM}` };
    assert.equal(seen['green,green']!.rc, 0, JSON.stringify(seen['green,green']));
    assert.deepEqual(seen['green,room'], elsewhere);
    assert.deepEqual(seen['room,room'], elsewhere);
    // A scene that really failed stays a failure, whichever came first.
    for (const device of ['room,red', 'red,room']) assert.deepEqual([seen[device]!.rc, seen[device]!.failed], [1, false], `${device}: ${JSON.stringify(seen[device])}`);

    // The judge's run of a cell's scene takes the same road; a refused run (2) does not.
    const said = `UNMEASURED: ${NO_TYPE_ROOM} · judge/ONE`;
    const judged = { room: e4Measured({ rc: TOOL_MISSING_EXIT }, said, TOOL_MISSING_EXIT), refused: e4Measured({ rc: 2 }, said, 2) };
    assert.deepEqual([judged.room.rc, judged.room.why, judged.room.failed], [null, `infra ${NO_TYPE_ROOM}`, true]);
    assert.deepEqual([judged.refused.rc, judged.refused.why], [2, undefined]);
    ctx.recorder.event('answers', { seen });
    return { ok: true };
  },
}];
