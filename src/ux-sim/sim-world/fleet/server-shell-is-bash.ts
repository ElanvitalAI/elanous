import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostBodyProbe, liveDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { CarryBook } from '../../../kit/grid/carry.js';
import { livePorts } from '../../../kit/grid/carry-live.js';
import type { SimWorldScenario } from '../types.js';

/** 12-28 21:47: two captains of a trial worked on a Mac of ours, and HQ wrote «its server does not answer» a minute after they began. The login shell
 *  there is zsh, which ends the whole look at `out/*.json` when no such file is there yet. Here «ssh» hands the command to such a shell. */
async function macAnswers(root: string): Promise<unknown> {
  const home = join(root, 'mac'), dir = '~/fleet-work/fc-1-t1', chunk = join(home, 'fleet-work/fc-1-t1'), log = join(root, 'asked.log'), door = join(root, 'ssh');
  for (const d of ['out', 'in', 'ask', 'keep', 'kept']) mkdirSync(join(chunk, d), { recursive: true });
  writeFileSync(log, '');
  // zsh as it is on a Mac; where there is none, bash with the same rule for a pattern without a file.
  writeFileSync(door, `#!/bin/sh\nfor last; do :; done\nprintf '%s\\0' "$last" >> '${log}'\nexport HOME='${home}'\ncase "$last" in *fleet-work*) ;; *) exit 1;; esac\nif command -v zsh >/dev/null 2>&1; then exec zsh -f -c "$last"; fi\nexec bash -O failglob -c "$last"\n`); chmodSync(door, 0o755);
  writeFileSync(join(chunk, 'captain.json'), JSON.stringify({ run: 'r', pid: process.pid, turn: 1 }));
  const row = JSON.stringify({ at: '2026-12-28T12:48:11.796Z', settled: 'unread', envelope: 'a'.repeat(64), view: 'running', why: "it's at work" });
  writeFileSync(join(chunk, 'receipts.jsonl'), `${row}\n`);
  const live = liveDeps({ input: { vars: {} } }), policy = { ...live.policy, ship: { ...live.policy.ship, gitSsh: door }, placement: { ...live.policy.placement, sshArgv: [door] } }, deps = { ...live, policy };
  const book = { batch: 'fc-1', captain: 'captain-1', at: 'mac', dir, chunk: { batch: 'fc-1', captain: 'captain-1', base: 'b'.repeat(40), envelopes: [] } } as unknown as CarryBook;
  const ports = livePorts(root, book, () => {}, () => true, () => deps);
  // C1: no result yet. HQ still reads the captain's rows and that it runs.
  const first = await ports.look('mac', dir, 0);
  assert.ok(first, 'a working captain on a Mac was taken for a server that does not answer'); assert.deepEqual([first.running, first.rows, first.out.length], [true, [row], 0]);
  // C2: what HQ puts there arrives, and the next look finds a commit to keep.
  assert.equal(await ports.put('mac', dir, 'seats.json', { seats: ["it's one"] }), true); assert.deepEqual(JSON.parse(readFileSync(join(chunk, 'seats.json'), 'utf8')), { seats: ["it's one"] });
  writeFileSync(join(chunk, 'keep/one.json'), JSON.stringify({ envelope: 'a'.repeat(64), head: 'c'.repeat(40) }));
  assert.deepEqual((await ports.look('mac', dir, 1))?.keep.map(k => k.head), ['c'.repeat(40)]);
  // E1: a captain whose process is gone is still told from one that works.
  writeFileSync(join(chunk, 'captain.json'), JSON.stringify({ run: 'r', pid: 2 ** 22 + 1, turn: 1 })); assert.equal((await ports.look('mac', dir, 1))?.running, false);
  // C3: the conductor's own questions go through bash as well. This one gets no answer here, so no login of a real body is written down.
  assert.match(hostBodyProbe(policy)('mac', 'grok') ?? '', /did not answer/u);
  const asked = readFileSync(log, 'utf8').split('\0').filter(Boolean); assert.ok(asked.length >= 5, `${asked.length} commands`); assert.deepEqual(asked.filter(c => !c.startsWith("exec bash -c '")), []);
  return { commands: asked.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SERVER-SHELL-IS-BASH', title: 'HQ reads a captain on a server whose login shell is zsh', async run(ctx) {
  try { ctx.recorder.event('shell', { seen: await macAnswers(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'HQ does not read a server whose login shell is zsh', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900) }; }
} }];
