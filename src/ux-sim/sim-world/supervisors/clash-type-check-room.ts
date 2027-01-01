import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOM = fileURLToPath(new URL('../../../land-graph/smart-merge/type-room.ts', import.meta.url));

/** Three solves of one check server reach their type check together. Each is a process of its own, the server has memory for one. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-TYPE-CHECK-ROOM', title: 'Type checks of solves on one server go one after another, and a check that was killed leaves its place',
  async run(ctx) {
    const root = join(ctx.universeRoot, `room-${ctx.seed}`), log = join(root, 'log'), lock = join(root, 'lock'), body = join(root, 'solve.ts');
    try {
      mkdirSync(root, { recursive: true }); writeFileSync(log, '');
      writeFileSync(body, `import { appendFileSync } from 'node:fs';
import { withTypeRoom, ROOM_KB } from ${JSON.stringify(ROOM)};
const [log, lock, name] = process.argv.slice(2);
withTypeRoom(() => { appendFileSync(log!, 'in ' + name + '\\n'); Bun.sleepSync(name === 'killed' ? 60_000 : 120); appendFileSync(log!, 'out ' + name + '\\n'); },
  { lock: lock!, now: Date.now, sleep: () => { appendFileSync(log + '.waits', name + '\\n'); Bun.sleepSync(20); }, freeKb: () => ROOM_KB });
`);
      const solve = (name: string) => Bun.spawn([process.execPath, body, log, lock, name], { stdout: 'ignore', stderr: 'pipe' });
      const read = (f: string) => existsSync(f) ? readFileSync(f, 'utf8') : '';
      const until = async (ok: () => boolean) => { for (let i = 0; !ok(); i++) { if (i > 1500) throw Error(`no end: ${read(log)} waits ${read(`${log}.waits`)}`); await Bun.sleep(20); } }; // not-policy: thirty seconds
      const first = solve('killed'); await until(() => read(log).includes('in killed'));
      const three = ['a', 'b', 'c'].map(solve); await until(() => ['a', 'b', 'c'].every(n => read(`${log}.waits`).includes(n)));
      assert.equal(read(log).trim(), 'in killed', 'nobody goes in while one checks');
      first.kill('SIGKILL'); await first.exited;
      for (const p of three) assert.equal(await p.exited, 0, await new Response(p.stderr).text());
      const rows = readFileSync(log, 'utf8').trim().split('\n');
      assert.equal(rows[0], 'in killed'); assert.equal(rows.length, 7, rows.join()); // not-policy: one killed, three that went in and out
      for (let i = 1; i < rows.length; i += 2) assert.equal(rows[i]!.replace('in ', ''), rows[i + 1]!.replace('out ', ''), `two checks at once: ${rows.join()}`);
      ctx.recorder.event('clash-type-check-room', { solves: three.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
