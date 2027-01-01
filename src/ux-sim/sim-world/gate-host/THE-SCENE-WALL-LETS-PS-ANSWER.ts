// THE-SCENE-WALL-LETS-PS-ANSWER (1 January): on a Mac the scene runner starts each scene inside sandbox-exec (the network wall).
// macOS starts no setuid program there, and /bin/ps is setuid, so every scene whose code asks ps was red on a Mac and green on
// Linux. This scene runs INSIDE the real wall, as every scene does: ps answers; the network is still shut; on a Mac another setuid
// program is still refused, and a copy of ps under another path is not the named program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DARWIN_PS, darwinNetworkZeroProfile } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

const reach = (host: string, port: number): Promise<string> => new Promise(done => {
  const socket = connect({ host, port, timeout: 4000 }); // not-policy: long enough for a refusal, short enough for a scene
  socket.on('connect', () => { socket.destroy(); done('connected'); });
  socket.on('timeout', () => { socket.destroy(); done('no answer'); });
  socket.on('error', e => done('refused: ' + ((e as NodeJS.ErrnoException).code ?? e.message)));
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'THE-SCENE-WALL-LETS-PS-ANSWER',
  title: 'Inside the scene runner\'s wall ps answers, the network stays shut, and no other setuid program starts',
  async run(ctx) {
    const walled = process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED === '1';
    // C1: ps answers (this is what the check supervisor and HEAL ask)
    const ps = spawnSync('ps', ['-p', String(process.pid), '-o', 'pgid='], { encoding: 'utf8' });
    assert.equal(ps.status, 0, 'C1: ps does not answer inside the wall · ' + String(ps.error ?? ps.stderr));
    assert.match(ps.stdout.trim(), /^\d+$/u, 'C1: ps gave no process group · «' + ps.stdout + '»');
    // C2: the profile names exactly the one program by its full path, once: no folder, no pattern, no second program
    const profile = darwinNetworkZeroProfile();
    const outside = profile.split('(allow process-exec').slice(1).map(part => '(allow process-exec' + part);
    assert.deepEqual(outside, ['(allow process-exec (with no-sandbox) (literal "' + DARWIN_PS + '"))'], 'C2: the wall lets more than ps start outside it · ' + profile);
    assert.equal(DARWIN_PS, '/bin/ps');
    assert.ok(!/no-sandbox[^)]*\)\s*\((?:subpath|regex|prefix)/u.test(profile), 'C2: a folder or a pattern may start outside the wall');
    assert.ok(profile.includes('(deny network*)'), 'C2: the network is not shut in the profile');
    const seen: Record<string, unknown> = { walled, platform: process.platform, pgid: ps.stdout.trim() };
    if (walled) {
      // C3: the network is still shut for the scene itself
      seen.network = await reach('1.1.1.1', 443);
      assert.ok(String(seen.network).startsWith('refused'), 'C3: the scene reached the network through the wall · ' + String(seen.network));
      // E1: ps cannot be made to carry a child out: it starts nothing. Handed a program by the ways a shell tool might take one, it only prints.
      const handed = spawnSync('ps', ['-p', '1', '-o', 'command='], { encoding: 'utf8', env: { ...process.env, PAGER: 'id', PS_FORMAT: 'id' } });
      assert.ok(!/uid=\d+/u.test(handed.stdout + handed.stderr), 'E1: ps ran a program it was handed · ' + handed.stdout + handed.stderr);
    }
    if (walled && process.platform === 'darwin') {
      // E2: another setuid program is still refused by the wall
      const others = ['/usr/bin/su', '/usr/bin/login', '/usr/bin/top'].filter(file => existsSync(file) && (statSync(file).mode & 0o4000) !== 0);
      assert.ok(others.length > 0, 'E2: this Mac has no other setuid program to try, so the scene proves nothing about them');
      for (const other of others) {
        const r = spawnSync(other, ['-h'], { encoding: 'utf8', timeout: 5000 });
        const said = String(r.stderr ?? '');   // a program the wall refuses never starts, so it has no output at all
        assert.ok(r.error || r.status === 126 || /not permitted/iu.test(said), 'E2: ' + other + ' started inside the wall · status ' + r.status + ' · ' + said.slice(0, 200));
        seen[other] = r.error ? String(r.error).slice(0, 80) : r.status;
      }
      // E3: ps under another path is not the named program: a copy carries no setuid bit, so it is an ordinary program inside the wall
      const copy = join(ctx.universeRoot, 'ps-copy'); copyFileSync(DARWIN_PS, copy);
      assert.equal(statSync(copy).mode & 0o4000, 0, 'E3: a copy of ps kept its setuid bit');
    }
    ctx.recorder.event('scene-wall.ps', seen);
    return { ok: true };
  },
}];
