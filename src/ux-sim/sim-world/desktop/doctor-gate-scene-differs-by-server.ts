import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { liveHqMailBase } from '../../../kit/remote-hand/hq-mail-client.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-GATE-SCENE-DIFFERS-BY-SERVER',
  title: 'A late mail lease answer cannot undo the gate move',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'hand');
    const bin = join(home, '.local/share/elanous/bin');
    mkdirSync(bin, { recursive: true });
    const [p0, p1] = simkitPorts();
    const calls: string[] = [];
    const servers = [p0, p1].map((port, i) => Bun.serve({ hostname: '127.0.0.1', port: port!, fetch(req) {
      calls.push(`${i}:${new URL(req.url).pathname}`);
      return new Response(`gate-${i}`, { headers: { 'x-eln-exit': '0' } });
    } }));
    const holder = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
    const gate = hostPathAbsolute(hostPath('hq', { id: 'gate-url' }), home);
    const wrapper = join(home, 'wrapper');
    const real = join(bin, 'eln');
    const shim = join(home, 'shim'); mkdirSync(shim, { recursive: true });
    const flock = Bun.spawnSync(['sh', '-c', 'command -v flock']).stdout.toString().trim();
    if (!flock.startsWith('/')) throw new Error('flock is required');
    writeFileSync(join(shim, 'flock'), `#!/bin/sh\n"${flock}" "$@"\nr=$?\n[ "$r" = 0 ] || : > "$HOME/contended"\nexit "$r"\n`, { mode: 0o755 });
    const answer = (port: number | undefined) => JSON.stringify({ ok: true, expired: false, record: { holder: 'fixture', hqGateUrl: `http://127.0.0.1:${port}` } });
    const waitFile = async (path: string) => {
      for (let i = 0; i < 500 && !existsSync(path); i++) await Bun.sleep(10);
      if (!existsSync(path)) throw new Error(`timed out waiting for ${path}`);
    };
    try {
      mkdirSync(dirname(holder), { recursive: true }); mkdirSync(dirname(gate), { recursive: true });
      writeFileSync(holder, 'fixture\n'); writeFileSync(gate, `http://127.0.0.1:${p0}\n`); utimesSync(holder, 0, 0);
      writeFileSync(join(home, 'lease'), answer(p0));
      writeFileSync(real, `#!/bin/sh\nif [ "$*" = 'hq lease status --json' ]; then\n  if [ "${'${ELANOUS_HQ_FORWARDED:-}'}" = 1 ]; then\n    cat "$HOME/lease" > "$HOME/old-answer"\n    : > "$HOME/mail-started"\n    while [ ! -e "$HOME/release-mail" ]; do sleep 0.01; done\n    cat "$HOME/old-answer"\n  else cat "$HOME/lease"; fi\nelse echo model; fi\n`, { mode: 0o755 });
      writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-SIM', home, { gateDomain: 'gate.example' }), { mode: 0o755 });
      const mail = liveHqMailBase(wrapper, { ...process.env, HOME: home })(0);
      await waitFile(join(home, 'mail-started'));
      writeFileSync(join(home, 'lease'), answer(p1));
      const command = async (path = process.env.PATH) => {
        const proc = Bun.spawn(['bash', wrapper, 'work', 'next'], { env: { ...process.env, PATH: path, HOME: home, ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
        const out = await new Response(proc.stdout).text();
        const err = await new Response(proc.stderr).text();
        const code = await proc.exited;
        return { out, code, err };
      };
      const lock = Bun.spawn(['flock', '-x', holder + '.ask.lock', 'sh', '-c', ': > "$HOME/locked"; while [ ! -e "$HOME/release-lock" ]; do sleep 0.01; done'], { env: { ...process.env, HOME: home }, stdout: 'ignore', stderr: 'pipe' });
      await waitFile(join(home, 'locked'));
      const firstPending = command(`${shim}:${process.env.PATH}`);
      await waitFile(join(home, 'contended'));
      // The lock holder publishes the old lease it started before the move.
      utimesSync(holder, new Date(), new Date());
      writeFileSync(join(home, 'release-lock'), '');
      await lock.exited;
      const first = await firstPending;
      const oldAnswer = readFileSync(join(home, 'old-answer'), 'utf8');
      const cacheBeforeMail = readFileSync(gate, 'utf8').trim();
      writeFileSync(join(home, 'release-mail'), '');
      const mailResult = await mail;
      const cacheAfterMail = readFileSync(gate, 'utf8').trim();
      const observedAtMs = Date.now();
      const holderStat = statSync(holder);
      const gateStat = statSync(gate);
      ctx.recorder.event('cache-before-second-command', {
        observedAtMs,
        holder: readFileSync(holder, 'utf8').trim(),
        holderMtimeMs: holderStat.mtimeMs,
        holderAgeMs: observedAtMs - holderStat.mtimeMs,
        gate: cacheAfterMail,
        gateMtimeMs: gateStat.mtimeMs,
        gateAgeMs: observedAtMs - gateStat.mtimeMs,
      });
      const second = await command();
      const detail = { first, second, mailResult, cacheAfterMail, calls };
      ctx.recorder.event('gate-move-and-late-mail', detail);
      const expectedGate = `http://127.0.0.1:${p1}`;
      if (oldAnswer !== answer(p0) || cacheBeforeMail !== expectedGate || cacheAfterMail !== expectedGate)
        return { ok: false, reason: 'lease overlap: expected old mail answer and new gate before and after mail', diff: JSON.stringify({ expected: { oldAnswer: answer(p0), cacheBeforeMail: expectedGate, cacheAfterMail: expectedGate }, observed: { oldAnswer, cacheBeforeMail, cacheAfterMail } }) };
      if (first.code !== 0 || first.out !== 'gate-1' || second.code !== 0 || second.out !== 'gate-1' || cacheAfterMail !== `http://127.0.0.1:${p1}` || calls.join(',') !== '1:/hq/q,1:/hq/q')
        return { ok: false, reason: 'late mail replaced the moved gate', diff: JSON.stringify(detail) };
      return { ok: true };
    } finally {
      writeFileSync(join(home, 'release-mail'), '');
      servers.forEach(s => s.stop(true));
    }
  },
}];
