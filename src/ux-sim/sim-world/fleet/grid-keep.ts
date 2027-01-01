// GRID-CAPTAIN-KEEPS-AT-HQ. 12-24 02:32: the guardian saw no work on three captains' servers and deleted them, and every commit they had called green
// was only there. Here the server goes away the moment the first piece is green, and the commit is at HQ.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorking, workingHosts } from '../../../kit/elan-organ/captain-working.js';
import { carryOnce } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from './grid-borrows.js';

const MB20 = 20 * 1024 * 1024, KEEP = 'refs/op-keep/grid/';
const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const rows = (dir: string) => existsSync(join(dir, 'receipts.jsonl')) ? readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { settled: string; envelope: string; head: string; why?: string }) : [];

async function keeps(root: string): Promise<unknown> {
  // 1: no piece is called green before HQ has its commit. The server is gone right after the first green one: HQ still has it.
  const one = await chunkOf(root, 'vanish', { pieces: 3, want: 0, hosts: 1, keepMost: MB20 }), hq = one.w.repo('hq'), cap = one.w.repo('cap-server'), first = new Promise<void>((ok, no) => {
    void one.run(async () => { if (rows(one.w.dir).some(r => r.settled === 'taken')) { ok(); await new Promise(() => {}); }
      for (const r of rows(one.w.dir).filter(x => x.settled === 'taken')) assert.equal(git(hq, 'rev-parse', `${KEEP}fc-vanish/${r.envelope}`), r.head, 'called green before HQ had it');
      await one.tick(); }).then(() => no(new Error('no piece was called green'))).catch(no); });
  await first; const [green] = rows(one.w.dir).filter(r => r.settled === 'taken'); renameSync(cap, `${cap}-deleted`);
  const at = `${KEEP}fc-vanish/${green!.envelope}`, n = one.w.work.findIndex(e => envelopeId(e) === green!.envelope);
  assert.deepEqual([git(hq, 'rev-parse', at), git(hq, 'show', `${at}:src/${n}.txt`)], [green!.head, 'cap-server'], 'the commit outlives its server');
  // 2: a whole chunk. Each green piece is at HQ, no seat was asked for, and while bodies work the server is named to whoever deletes idle ones.
  const two = await chunkOf(root, 'whole', { pieces: 3, want: 0, hosts: 1, keepMost: MB20 }), state = join(root, 'state'), record = recordWorking(state, 'grid-fc-whole'), seen: unknown[] = [];
  const working = two.carry.working; Object.assign(two.carry, { working: (hosts: readonly string[]) => { working(hosts); record(new Map(hosts.map(h => [h, 1]))); seen.push(workingHosts(state).hosts); }, renew: () => { throw new Error('this chunk wants no seat'); } });
  const end = await two.run(); assert.deepEqual([end.done, end.stuck, end.said], [3, 0, 0], JSON.stringify(end));
  const greens = rows(two.w.dir).filter(r => r.settled === 'taken'); assert.equal(greens.length, 3);
  for (const r of greens) assert.equal(git(two.w.repo('hq'), 'rev-parse', `${KEEP}fc-whole/${r.envelope}`), r.head);
  assert.ok(seen.length > 0 && seen.every(h => JSON.stringify(h) === '{"cap-server":1}'), JSON.stringify(seen));
  await two.tick(); assert.deepEqual([two.book.over, workingHosts(state).hosts], ['the captain has ended', {}], 'after its end the server is free to go');
  assert.deepEqual([git(two.w.repo('hq'), 'for-each-ref', 'refs/grid-carry'), git(two.w.repo('cap-server'), 'for-each-ref', 'refs/grid-keep')], ['', ''], 'no name of the carrying is left');
  // 3: more than HQ takes. The piece was seen, but it is not called green, and the reason stands there.
  const big = await chunkOf(root, 'big', { pieces: 1, want: 0, hosts: 1, keepMost: 1 }), end3 = await big.run();
  assert.deepEqual([end3.done, end3.said, git(big.w.repo('hq'), 'for-each-ref', KEEP)], [0, 1, '']); assert.match(end3.read[0]!.why, /HQ does not have its commit, so it is not called green: it holds \d+ bytes, more than 1/u);
  // 4: HQ gets it at the third try. A captain asks once and waits.
  const slow = await chunkOf(root, 'slow', { pieces: 1, want: 0, hosts: 1, keepMost: MB20 }), keep = slow.carry.keep; let tries = 0;
  Object.assign(slow.carry, { keep: (p: string, h: string) => ++tries < 3 ? { again: 'the line was cut' } : keep(p, h) }); assert.deepEqual([(await slow.run()).done, tries], [1, 3]);
  // 5: HQ never answers. The lease ends, and nothing is called green.
  const mute = await chunkOf(root, 'mute', { pieces: 1, want: 0, hosts: 1, keepMost: MB20 }); const end5 = await mute.run(async () => { mute.w.now += 100 * 60_000; });
  assert.deepEqual([end5.done, end5.stopped, rows(mute.w.dir).filter(r => r.settled === 'taken').length], [0, 'lease-lost', 0], JSON.stringify(end5));
  // 6: a commit of nowhere, and one of another chunk, get no name at HQ.
  const odd = await chunkOf(root, 'odd', { pieces: 1, want: 0, hosts: 1, keepMost: MB20 }), oc = odd.w.repo('cap-server'), tree = `${odd.w.base}^{tree}`, stray = git(oc, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit-tree', tree, '-m', 'x'), id = envelopeId(odd.w.work[0]!);
  git(oc, 'update-ref', `refs/grid-keep/${id}`, stray); assert.deepEqual(odd.carry.keep(id, stray), { no: 'it does not come after the start of the chunk' });
  Object.assign(odd.carry, { look: () => ({ out: [], keep: [{ envelope: '0'.repeat(64), head: stray }], without: [], ended: false, quiet: 0 }), keep: () => { throw new Error('nobody keeps that'); } }); await carryOnce(odd.book, odd.carry);
  assert.equal(git(odd.w.repo('hq'), 'for-each-ref', 'refs/op-keep', 'refs/grid-carry'), '');
  return { kept: greens.length, tries };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-CAPTAIN-KEEPS-AT-HQ', title: 'A server that goes away right after a piece is green takes no commit with it, and a server that works for a chunk is not idle', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await keeps(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'a green piece is lost with its server', diff: String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
