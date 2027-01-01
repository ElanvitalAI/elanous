// GUARDIAN-DISK-LOOK — every review of the machines (about two hours) reads what fills each server that is under its disk line, and names
// the kind that grew since the reading before. Reading only: nothing is deleted from here.
// Who is short comes from HEAL's own measurement (loop-agents/heal/room.json) and the one table of disk lines (host-room.yaml `act_gb`).
// A reading takes minutes, so the pulse starts it as a process of its own (`eln hand workspace disk --short-servers`) and its next review shows it.
// The headquarters machine is left out: reading its folders would cost the work that runs there.
// 세 얼굴: 관측 = <state>/loop-agents/guardian/disk-look.json ⊕ `eln logs` guardian.disk-look · 판단 근거 = host-room.yaml ⊕ macrophage-hygiene.yaml#disk_kinds ·
//   수복과 인계 = the text on the machine's review row; a server that could not be read says so and is read again at the next review.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import type { DiskMeasurement } from '../kit/hand-workspace/disk.js';
import type { SshPort } from '../kit/host-readiness/live.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { loadRoomPolicy, roomClass, type RoomPolicy } from './host-room-table.js';

export interface DiskLook {
  readonly at: string;
  readonly freeGb: number;
  /** kind → GB. A kind that was not measured to the end is not here, so it is never compared. */
  readonly kinds: Readonly<Record<string, number>>;
  readonly said: string;
}
export interface DiskLooks { readonly at: string; readonly hosts: Readonly<Record<string, DiskLook & { readonly error?: string }>> }
const lookPath = (root: string): string => join(root, 'loop-agents', 'guardian', 'disk-look.json');

export function readDiskLooks(root: string): DiskLooks | null {
  try { return JSON.parse(readFileSync(lookPath(root), 'utf8')) as DiskLooks; } catch { return null; }
}

/** The servers under their disk line in HEAL's last measurement. One that measurement does not know, or an old measurement, names nobody. */
export function shortOfDisk(root: string, now: Date, hosts: readonly HostFact[], room: RoomPolicy = loadRoomPolicy(root)): string[] {
  let seen: { at?: string; hosts?: Record<string, { reading?: { freeGb: number; totalGb: number } }> };
  try { seen = JSON.parse(readFileSync(join(root, 'loop-agents', 'heal', 'room.json'), 'utf8')) as typeof seen; } catch { return []; }
  if (!(+now - Date.parse(seen.at ?? '') <= room.hold_min * 60_000)) return [];
  return hosts.filter(h => {
    const r = seen.hosts?.[h.host]?.reading;
    return !h.hq && !!r && r.freeGb < Math.min(room.classes[roomClass(h)].act_gb, r.totalGb * room.small_disk_share);
  }).map(h => h.host).sort();
}

const gb = (n: number): string => `${Math.round(n * 10) / 10} GB`;
/** What this reading says beside the one before. The kind that grew most; without an earlier reading, the largest kind. */
export function diskSaid(now: DiskMeasurement, before: DiskLook | undefined): string {
  const measured = now.kinds.filter(k => k.gb !== null).sort((a, b) => b.gb! - a.gb!);
  const missing = now.kinds.filter(k => k.gb === null).map(k => k.kind);
  const tail = missing.length ? ` · not measured to the end: ${missing.join(', ')}` : '';
  const free = `${gb(now.free)} free`;
  if (!measured.length) return `${free}${tail}`;
  const grew = measured.filter(k => before?.kinds[k.kind] !== undefined).map(k => ({ ...k, by: k.gb! - before!.kinds[k.kind]! })).sort((a, b) => b.by - a.by)[0];
  if (!grew) return `${free} · the most is in ${measured[0]!.kind} (${gb(measured[0]!.gb!)}), first reading${tail}`;
  if (!(grew.by > 0)) return `${free} · no kind grew since ${before!.at}${tail}`;
  return `${free} · ${grew.kind} grew by ${gb(grew.by)} to ${gb(grew.gb!)} since ${before!.at}${grew.largest[0] ? `, most in ${grew.largest[0].name}` : ''}${tail}`;
}

/** Reads the named servers side by side and keeps the result. A server that gives no answer keeps its earlier reading and says why. */
export async function lookAtDisks(root: string, now: Date, hosts: readonly string[], ssh: SshPort, timeoutMs: number): Promise<DiskLooks> {
  const earlier = readDiskLooks(root)?.hosts ?? {};
  const read = await Promise.all(hosts.map(async host => {
    const before = earlier[host];
    const r = await ssh(host, 'bash -lc "eln hand workspace disk --json"', timeoutMs).catch(() => ({ status: null, stdout: '', stderr: '' }));
    try {
      if (r.status !== 0) throw new Error(r.status === null ? 'no answer in time' : /unknown command|unknown option|too many arguments/iu.test(r.stderr) ? 'its install cannot read this yet' : `exit ${r.status}`);
      const m = JSON.parse(r.stdout) as DiskMeasurement;
      if (!Array.isArray(m.kinds) || typeof m.free !== 'number') throw new Error('unreadable answer');
      const kinds = Object.fromEntries(m.kinds.filter(k => k.gb !== null).map(k => [k.kind, k.gb!]));
      return [host, { at: now.toISOString(), freeGb: m.free, kinds, said: diskSaid(m, before) }] as const;
    } catch (error) {
      const why = error instanceof SyntaxError ? 'unreadable answer' : (error as Error).message;
      return [host, { ...(before ?? { at: now.toISOString(), freeGb: 0, kinds: {} }), said: `not read: ${why}`, error: why }] as const;
    }
  }));
  // A server above its line again keeps its last reading: when it is short once more, that is what it is compared with.
  const next: DiskLooks = { at: now.toISOString(), hosts: { ...earlier, ...Object.fromEntries(read) } };
  const file = lookPath(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(next)); renameSync(`${file}.tmp`, file);
  for (const [host, look] of read) debug.log('guardian.disk-look', look.said.startsWith('not read') ? 'not-read' : 'named', { host, said: look.said });
  return next;
}

/** The pulse's part: starts the reading in a process of its own and does not wait for it. false = no server is short, or it did not start. */
export function startDiskLook(root: string, now: Date, hosts: readonly HostFact[]): boolean {
  const short = shortOfDisk(root, now, hosts);
  if (!short.length) return false;
  const child = spawnElanous(['hand', 'workspace', 'disk', '--short-servers', '--json'], { detached: true, stdio: 'ignore' });
  child.on('error', () => { /* the next review starts it again */ });
  child.unref();
  debug.log('guardian.disk-look', 'started', { hosts: short.join(','), ok: child.pid !== undefined });
  return child.pid !== undefined;
}
