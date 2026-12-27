// BODY-PARKS-AND-FREES-ITS-SEAT — one command moves the bodies of a server that HQ wants empty.
// S: a server that is turned off keeps its seats until its last body ends, which takes up to an hour. Q: how does the work leave it now, once?
// A: the way of a server that a cloud takes back (spot-move.ts), said by HQ: nothing new starts there, each body stops, saves its work and says so in its
//    last copy, and only then its goal starts elsewhere from that copy. No attempt is counted. Without a free seat the goal waits first in line.
//    A body that does not stop in time stays where it is and ends as always: no second body works beside it.
//    Nothing here deletes the server or ends a process that is not a fleet body.
// 세 얼굴: 관측 = `park-server` ⊕ `spot-move` events / 판단 근거 = the word in the last copy / 수복과 인계 = the order ends by itself at `until`.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { parkedServer, parkServerFrom } from '../../worker/spot-park.js';
import { event, type ConductorDeps } from './graph-nodes.js';
import { alive, bodiesOn, moveServer, type MovePolicy, type SpotNotice } from './spot-move.js';

export interface ParkResult { readonly outcome: 'parked' | 'some-stay' | 'refused' | 'unreachable'; readonly why?: string; readonly host: string; readonly bodies: string[]; readonly placed: string[]; readonly waiting: string[]; readonly stay: string[]; readonly sec?: number }

/** One command empties a server at a time. The file of one that died is taken over. */
function hold(d: ConductorDeps, host: string): (() => void) | null {
  const dir = join(d.dir, 'parking'), file = join(dir, `${host}.pid`); mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { const fd = openSync(file, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd); return () => rmSync(file, { force: true }); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0; try { pid = Number(readFileSync(file, 'utf8')); } catch { /* it ended just now */ }
      if (pid > 0 && alive(pid)) return null;
      rmSync(file, { force: true });
    }
  }
  return null;
}

/** `minutes` = how long the bodies get to finish the step they are in, save and stop. */
export async function parkServer(fresh: () => ConductorDeps, stateRoot: string, p: MovePolicy, host: string, reason: string, minutes: number): Promise<ParkResult> {
  const start = fresh(), clock = () => fresh().ports.clock?.() ?? Date.now(), none = { host, bodies: [], placed: [], waiting: [], stay: [] };
  if (!start.ports.tellServer || !start.ports.stopAndSave) return { outcome: 'refused', why: 'this world cannot tell a server to stop', ...none };
  if (start.ports.watchedSpot?.(host)) return { outcome: 'refused', why: `${host} is a spot: its guardian parks it`, ...none };
  const free = hold(start, host);
  if (!free) return { outcome: 'refused', why: 'another command is parking this server', ...none };
  let told = false, completed = false;
  try {
    const at = clock(), goneBy = new Date(at + minutes * 60_000).toISOString(), notice: SpotNotice = { noticeAt: new Date(at).toISOString(), goneBy, provider: 'park' };
    const until = at + (minutes + 5) * 60_000;   // not-policy: the end of the move comes `afterSec` after goneBy; past this HQ died and the order is void
    if (!parkServerFrom(stateRoot, host, goneBy, at, until)) return { outcome: 'refused', why: 'its cloud is taking it back', ...none };
    // the capsules first hear it from this file; a mission is stopped by HQ's own question
    told = await start.ports.tellServer(host, notice).catch(() => false);
    if (!told) { event(start, { kind: 'park-server', step: 'unreachable', host, reason }); return { outcome: 'unreachable', why: 'the server did not take the word: nothing was stopped, and it gets no new work', ...none }; }
    const bodies = bodiesOn(fresh(), host).map(b => b.goal);
    event(start, { kind: 'park-server', step: 'told', host, reason, goals: bodies, goneBy });
    const got = await moveServer(() => { const d = fresh(); return { ...d, ports: { ...d.ports, noteNotice: undefined } }; }, p, host, notice);
    const placed = [...new Set(got.placed)], waiting = [...new Set(got.handed)].filter(id => !placed.includes(id)), sec = Math.round((clock() - at) / 1000);
    completed = got.left.length === 0;
    const r: ParkResult = { outcome: completed ? 'parked' : 'some-stay', ...(completed ? {} : { why: 'Work has not been saved on HQ for every body' }), host, bodies, placed, waiting, stay: got.left, sec };
    event(start, { kind: 'park-server', step: 'done', ...r, reason });
    return r;
  } finally {
    if (told) for (let i = 0; i < 3 && !await start.ports.tellServer(host, null).catch(() => false); i++);   // else a body that starts there later would stop at once, until the word is old
    if (completed) parkedServer(stateRoot, host, clock());
    free();
  }
}
