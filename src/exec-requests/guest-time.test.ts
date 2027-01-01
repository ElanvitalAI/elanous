import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestsOn } from '../device-door/guest-day.js';
import { GUEST_TOO_LONG } from './ask-model.js';
import { GUEST_DRAWING_GRAPH } from './guest-drawing.js';
import { installedGraphs } from './planner.js';
import { ExecRequestRunner } from './runner.js';
import { ExecRequestStore } from './store.js';
import { firstToSpeak, type Brain } from './two-brains.js';
import { GUEST_NOTE, inGuestTime } from './guest-time.js';

const nap = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); }); // wait-reason: a played time

test('a quick wish hears nothing; a long one hears once that it goes on, and ends', async () => {
  const log: string[] = [], run = (ms: number) => inGuestTime(async (signal) => { await nap(ms); log.push(signal.aborted ? 'late' : 'work'); }, () => log.push('note'), () => log.push('over'), { note: 40, end: 120 });
  await run(1); await nap(150); expect(log.splice(0)).toEqual(['work']);
  await run(80); await nap(80); expect(log.splice(0)).toEqual(['note', 'work']);
  await run(200); expect(log).toEqual(['note', 'over']); await nap(120); expect(log).toEqual(['note', 'over', 'late']);
});

test('work that breaks is told as it is, and its clock is gone', async () => {
  const log: string[] = [];
  await expect(inGuestTime(async () => { throw new Error('broke'); }, () => log.push('note'), () => log.push('over'), { note: 10, end: 20 })).rejects.toThrow('broke');
  await nap(40); expect(log).toEqual([]);
});

test('the end reaches both brains, and one asked afterwards does not begin', async () => {
  const stop = new AbortController(), log: string[] = [];
  const brain = (name: string): Brain => ({ ask: (_tell, signal) => { log.push(name); return new Promise((_go, no) => signal.addEventListener('abort', () => { log.push(`${name} stopped`); no(new Error('stopped')); })); } });
  const ask = () => firstToSpeak(brain('a'), () => brain('b'), async () => new Error('silent'), undefined, { second: 10, silent: 900 }, stop.signal);
  const one = ask(); setTimeout(() => stop.abort(new Error('over')), 40); // wait-reason: both are asked by then
  await expect(one).rejects.toThrow('over'); expect(log).toEqual(['a', 'b', 'a stopped', 'b stopped']);
  await expect(ask()).rejects.toThrow('over'); expect(log).toHaveLength(4);
});

test('a guest whose wish cannot even be planned hears it, and a plan that comes later starts nothing; the owner has no such clock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-time-'));
  try {
    const started: string[] = [], store = new ExecRequestStore(root), graph = (await installedGraphs()).find((g) => g.id === GUEST_DRAWING_GRAPH)!;
    const runner = new ExecRequestRunner({ root, store, graphs: async () => [graph], guestTime: { note: 20, end: 100 },
      plan: async () => { await nap(200); return [{ seat: '화가', title: '그림', graphId: graph.id, inputs: { ask: '고래 그려 줘' } }]; },
      run: (async (_path: string, o: { runId?: string }) => { started.push(o.runId!); return { graphId: graph.id, runId: o.runId!, status: 'done', path: [], nodes: [] }; }) as never });
    guestsOn(root, '저녁');
    const guest = runner.submit('고래 그려 줘', undefined, 'device').id, owner = runner.submit('고래 그려 줘', undefined, 'phone').id;
    await nap(60); expect(store.get(guest)!.note).toBe(GUEST_NOTE); expect(store.get(owner)!.note).toBeUndefined();
    await nap(400); expect([store.get(guest)!.status, store.get(guest)!.summary]).toEqual(['failed', GUEST_TOO_LONG]);
    expect(store.get(owner)!.status).toBe('done'); expect(started).toEqual([store.get(owner)!.seats[0]!.runId]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
