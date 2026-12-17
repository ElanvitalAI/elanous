// TC-ACT-DOORS r1d — a child process for the two-process scenes: runs ONE mail-drain door call (or one organ tick) on the given state
// root and prints its result as JSON. Each action sleeps a little so two processes overlap for real.
import { runActDoor } from '../act-doors.js';

const [mode, root, tag, ...rest] = process.argv.slice(2);
const sleep = (ms: number) => Bun.sleepSync(ms);
if (mode === 'door') {
  const door = { id: 'close', door: 'd', perHourMax: Number(rest[0] ?? 3), undo: 'u', verify: 'probe:door-ran:close#x' };
  const items = JSON.parse(rest[1] ?? '[]') as { id: string; why: string; version: string }[];
  const r = runActDoor({ stateRoot: root!, organ: 'tc', door, items, now: new Date('2026-12-17T04:00:00.000Z'), port: { run: () => { sleep(150); return true; } } });
  console.log(JSON.stringify({ tag, ok: r.acted.filter(a => a.ok).map(a => a.item), busy: r.busy ?? false, undo: r.undoFile }));
}
