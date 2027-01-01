// Done when: A server whose worker list is damaged takes work again by itself, and the damaged list is kept beside it.
// Done when: A program that had the list open goes on with the new one, and the list is still whole after that program stops.
// Done when: Two starts that find the damage at the same time both end in one whole list, and neither takes the other's row away.
// Done when: Two programs that make a new list at the same moment both have it.
// Done when: A damaged database that is not the worker list keeps every byte after its first page (SQLite counts openings there), and the old error is told.
// Done when: A body that runs through the mending is never told to be gone: until it writes again the answer is «cannot tell», then the same row stands there again.
// Done when: A program whose log file was removed under it writes to the list that is there now, and its stop leaves that list whole.
// Done when: On a headquarters and off Linux nothing is changed: the old error stays and the damage is told once, not by each program.
import { constants, Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, utimesSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { empty } from '../../../nexus/worker-registry/mend.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { workerStopDoor } from '../../../worker/stall-door.js';
import type { SimWorldScenario } from '../types.js';

const storePath = new URL('../../../nexus/worker-registry/store.ts', import.meta.url).pathname;
/** Another program of the server: opens the list, and for each line on stdin registers that row or, on «stop», closes. */
const program = `const { WorkerRegistryStore } = await import(${JSON.stringify(storePath)});
const s = new WorkerRegistryStore(process.argv[1]); console.log('> open');
const fs = await import('node:fs');
for await (const id of console) { if (id === 'stop') break;
  if (id === 'beat') { s.touchWorker('body'); console.log('> beat'); continue; }
  // What reading the folder beside SQLite does: every file lock of this process on the list is gone.
  if (id === 'lose') { for (const x of ['', '-wal', '-shm']) fs.closeSync(fs.openSync(process.argv[1] + x, 'r')); console.log('> lost'); continue; }
  try { s.registerWorker({ id, kind: 'cli' }); console.log('> wrote'); } catch (e) { console.log('> ' + e.message); } }
s.close(); console.log('> closed');`;

function start(path: string, role = 'spot') {
  const p = Bun.spawn([process.execPath, '-e', program, path], { env: { ...process.env, ELANOUS_HOST_ROLE: role }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }), r = p.stdout.getReader();
  let text = '';
  return { p, say: (line: string) => { p.stdin.write(line + '\n'); p.stdin.flush(); }, async hear(): Promise<string> {
    for (;;) {
      const [line, ...rest] = text.split('\n');
      if (rest.length) { text = rest.join('\n'); if (line!.startsWith('> ')) return line!.slice(2); continue; }
      const got = await r.read();
      if (got.done) return `ended: ${await new Response(p.stderr).text()}`;
      text += new TextDecoder().decode(got.value);
    }
  } };
}
const fill = (path: string) => { const s = new WorkerRegistryStore(path); for (let i = 0; i < 300; i++) s.registerWorker({ id: `old-${i}`, kind: 'cli', goal: 'g'.repeat(400) }); s.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); s.close(); };
/** What an old copy written over a newer list leaves: the first page is good, the pages after it are not. */
const damage = (path: string, from = 4096) => { const f = openSync(path, 'r+'), n = statSync(path).size - from; try { writeSync(f, Buffer.alloc(n, 0x5a), 0, n, from); } finally { closeSync(f); } };
/** Off Linux no program empties the list by itself, so there the scene does that step and the rest is the same. */
const linux = process.platform === 'linux';
const emptied = async (path: string) => { if (!linux) await empty(path); };
const check = (path: string) => { const db = new Database(path); try { return (db.query('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check; } finally { db.close(); } };
const rows = (path: string) => { const s = new WorkerRegistryStore(path); try { return s.listWorkers().map(w => w.id).sort(); } finally { s.close(); } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DAMAGED-WORKER-LIST-STARTS-ANEW',
  title: 'A server whose worker list is damaged takes work again by itself',
  async run(ctx) {
    const running: ReturnType<typeof start>[] = [];
    try {
      const dir = join(ctx.universeRoot, 'one'); mkdirSync(dir, { recursive: true });
      const path = join(dir, 'worker-registry.sqlite');
      fill(path); damage(path);
      copyFileSync(path, join(ctx.universeRoot, 'damaged'));
      for (const [i, name] of ['broken-worker-registry-9', 'broken-worker-registry-8', 'broken-worker-registry-1', 'broken-worker-registry-2'].entries()) { mkdirSync(join(dir, name)); utimesSync(join(dir, name), 1000 + i, 1000 + i); }
      await emptied(path);
      const holder = start(path); running.push(holder);
      assert.equal(await holder.hear(), 'open');
      const batch = start(path); running.push(batch);
      assert.equal(await batch.hear(), 'open');
      batch.say('batch'); assert.equal(await batch.hear(), 'wrote');
      const copies = readdirSync(dir).filter(f => f.startsWith('broken-worker-registry-')), aside = copies.filter(f => /-\d{17}-/.test(f));
      assert.deepEqual([aside.length, copies.filter(f => !aside.includes(f)).sort()], [1, ['broken-worker-registry-1', 'broken-worker-registry-2']]); // the newest by their time, not by their name
      assert.ok(readFileSync(join(dir, aside[0]!, 'worker-registry.sqlite')).equals(readFileSync(join(ctx.universeRoot, 'damaged'))));
      holder.say('holder'); assert.equal(await holder.hear(), 'wrote');
      holder.say('stop'); assert.equal(await holder.hear(), 'closed'); await holder.p.exited;
      batch.say('later'); assert.equal(await batch.hear(), 'wrote');
      batch.say('stop'); await batch.p.exited;
      const said = (await Promise.all([holder, batch].map(x => new Response(x.p.stderr).text()))).join('');
      ctx.recorder.event('one-server', { rows: rows(path), check: check(path), said: said.split('put aside').length - 1 });
      assert.deepEqual([rows(path), check(path)], [['batch', 'holder', 'later'], 'ok']);
      if (linux) assert.match(said, /worker list was damaged: put aside in .*broken-worker-registry-\S+, a new one is in use/);

      const two = join(ctx.universeRoot, 'two'); mkdirSync(two, { recursive: true });
      const shared = join(two, 'worker-registry.sqlite');
      fill(shared); damage(shared); await emptied(shared);
      const both = [start(shared), start(shared)]; running.push(...both);
      for (const b of both) assert.equal(await b.hear(), 'open');
      both.forEach((b, i) => b.say(`start-${i}`));
      for (const b of both) assert.equal(await b.hear(), 'wrote');
      for (const b of both) { b.say('stop'); await b.p.exited; }
      ctx.recorder.event('two-starts', { rows: rows(shared), check: check(shared) });
      assert.deepEqual([rows(shared), check(shared)], [['start-0', 'start-1'], 'ok']);

      // Not even a database any more.
      const gone = join(ctx.universeRoot, 'three'); mkdirSync(gone, { recursive: true });
      const list = join(gone, 'worker-registry.sqlite');
      fill(list); damage(list, 0); await emptied(list);
      const anew = start(list); running.push(anew);
      assert.equal(await anew.hear(), 'open');
      anew.say('anew'); assert.equal(await anew.hear(), 'wrote');
      anew.say('stop'); await anew.p.exited;
      assert.deepEqual([rows(list), check(list)], [['anew'], 'ok']);

      // A body runs through the mending.
      const four = join(ctx.universeRoot, 'four'); mkdirSync(four, { recursive: true });
      const lived = join(four, 'worker-registry.sqlite');
      fill(lived);
      const body = start(lived); running.push(body);
      assert.equal(await body.hear(), 'open');
      body.say('body'); assert.equal(await body.hear(), 'wrote');
      body.say('body'); assert.equal(await body.hear(), 'wrote'); // its second generation
      { const s = new Database(lived); s.exec('PRAGMA wal_checkpoint(TRUNCATE)'); s.close(); }
      damage(lived); await emptied(lived);
      const next = start(lived); running.push(next);
      assert.equal(await next.hear(), 'open');
      next.say('next'); assert.equal(await next.hear(), 'wrote');
      const outside = new WorkerRegistryStore(lived);
      try {
        const ask = async (id: string) => { const a = await workerStopDoor([], outside)(id, { who: 'scene', target: `worker:${id}`, reason: 'scene' }); return a.stopped ? 'stopped' : a.refused; };
        const gap = [outside.getWorker('body') === undefined, await ask('body')];
        body.say('beat'); assert.equal(await body.hear(), 'beat');
        const back = outside.getWorker('body');
        ctx.recorder.event('body-through-the-mending', { gap, back: [back?.actualState, back?.generation], after: await ask('body') });
        assert.deepEqual([gap, back?.actualState, back?.generation, await ask('body')], [[true, 'cannot-tell'], 'working', 2, 'not-owner']);
      } finally { outside.close(); }

      // (The SQLite of a Mac leaves the log there, so nothing is cut off on one.)
      // The cause of 12-30: file locks lost, the log removed by another program, an outdated copy written at the stop.
      const five = join(ctx.universeRoot, 'five'); mkdirSync(five, { recursive: true });
      const cut = join(five, 'worker-registry.sqlite');
      const old = start(cut); running.push(old);
      assert.equal(await old.hear(), 'open');
      old.say('before'); assert.equal(await old.hear(), 'wrote');
      old.say('lose'); assert.equal(await old.hear(), 'lost');
      { const s = new Database(cut); s.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0); s.query('SELECT COUNT(*) FROM workers').get(); s.close(true); }
      const removed = !existsSync(`${cut}-wal`);
      old.say('after'); assert.equal(await old.hear(), 'wrote');
      fill(cut);
      old.say('stop'); assert.equal(await old.hear(), 'closed'); await old.p.exited;
      ctx.recorder.event('log-removed', { removed, rows: rows(cut).length, check: check(cut) });
      assert.deepEqual([removed, rows(cut).length, rows(cut).filter(x => !x.startsWith('old-')), check(cut)], [process.platform !== 'darwin', 302, ['after', 'before'], 'ok']);

      // Both lost their locks and the log is still there: the first stop leaves it to the second. (On a Mac the second open is refused.)
      if (linux) {
        const seven = join(ctx.universeRoot, 'seven'); mkdirSync(seven, { recursive: true });
        const loose = join(seven, 'worker-registry.sqlite'), pair = [start(loose), start(loose)]; running.push(...pair);
        for (const [i, p] of pair.entries()) {
          assert.equal(await p.hear(), 'open'); p.say(`p${i}`); assert.equal(await p.hear(), 'wrote'); p.say('lose'); assert.equal(await p.hear(), 'lost');
        }
        for (const [i, p] of pair.entries()) { p.say(`late-${i}`); assert.equal(await p.hear(), 'wrote'); p.say('stop'); assert.equal(await p.hear(), 'closed'); await p.p.exited; }
        ctx.recorder.event('locks-lost', { rows: rows(loose), check: check(loose) });
        assert.deepEqual([rows(loose), check(loose)], [['late-0', 'late-1', 'p0', 'p1'], 'ok']);
      }

      // A headquarters, and a Mac whose environment calls it a server: a person decides.
      const six = join(ctx.universeRoot, 'six'); mkdirSync(six, { recursive: true });
      const hq = join(six, 'worker-registry.sqlite');
      fill(hq); damage(hq);
      const kept = readFileSync(hq).subarray(4096), told: string[] = [];
      for (const _ of [1, 2]) {
        const p = start(hq, linux ? 'hq' : 'spot'); running.push(p);
        let heard = await p.hear();
        if (heard === 'open') { p.say('x'); heard = await p.hear(); p.say('stop'); heard += await new Response(p.p.stderr).text(); }
        await p.p.exited; assert.match(heard, /malformed/); told.push(heard);
      }
      ctx.recorder.event('headquarters', { told: told.map(t => t.split('a person decides').length - 1) });
      assert.deepEqual([told.map(t => t.split('a person decides').length - 1), readdirSync(six).some(f => f.startsWith('broken-')), readFileSync(hq).subarray(4096).equals(kept)], [[1, 0], false, true]);

      const other = join(two, 'notes.sqlite');
      fill(other); damage(other);
      const before = readFileSync(other).subarray(4096);
      assert.throws(() => { const kept = new WorkerRegistryStore(other); try { kept.registerWorker({ id: 'x', kind: 'cli' }); } finally { kept.close(); } }, /malformed/);
      assert.ok(readFileSync(other).subarray(4096).equals(before));
      return { ok: true };
    } catch (error) { return { ok: false, diff: String((error as Error).stack ?? error) }; }
    finally { for (const r of running) { if (r.p.exitCode === null) r.p.kill(); await r.p.exited; } }
  },
}];
