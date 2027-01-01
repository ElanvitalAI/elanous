// THE-LEDGER-IS-CHECKED-AGAINST-THE-MACHINES (대표 31 December: «I doubt that the ledgers are kept right»). That evening all 42 active
// rows of the world ledger were compared by hand with the machines themselves: disk right for 34 of 37 that answered, memory for 35;
// HQ's own row said 0 GB free while 45 were free; three machines the clouds had deleted stood as «stopped»; and on 1 January a
// leftover «being taken away» notice on one machine had stopped 512 checks in 20 hours. Nothing compared the ledger with the
// machines by itself.
// Once an hour, inside the guardian's book comparison, each active row is read from its machine by a short line of its own, a few at
// a time and only in what is left of the round's time; a look that does not finish goes on in the next round from where it stopped.
// The look says how many answered and for how many disk, memory and build are right, with the NAMES that differ. A name that still
// differs at the third look is told once to the seat that can act; it ends with a reading that agrees again, never with an
// acknowledgement. This check only tells: it never writes a row. Roles are not compared (a machine does not say its roles).
// Pure core here; `liveLedgerCheck` at the end reads the machines and sends the letters.

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { MEM_AVAIL_KB, WORK_DISK_FREE_KB } from '../kit/resource-facts/capacity.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { liveSsh } from '../kit/host-readiness/live.js';
import { appendOnce } from '../msg/append-once.js';
import { openMsgStore } from '../msg/msg-store.js';


export interface LedgerCheckPolicy {
  /** minutes between two looks */ everyMin: number;
  /** machines read at one time */ atOnce: number;
  /** disk agrees within this share of the machine's number, or this many GB, whichever is larger */ diskPct: number; diskGb: number;
  memPct: number; memGb: number;
  /** a difference is told at this look in a row */ looks: number;
  /** minutes after the first letter until it rises, unless a reading agreed */ riseMin: number;
  /** a row younger than this (minutes) is no difference yet */ youngMin: number;
  /** a row that does not answer is told again after this many days */ silentAgainDays: number;
  /** seconds a «being taken away» notice may lie past its time before it is named */ noticePastSec: number;
  askTo: string; riseTo: string;
}

/** What the world ledger says of one active machine. */
export interface LedgerRow {
  host: string; health?: string; hq?: boolean; tags?: readonly string[];
  diskFreeGb?: number | null; memAvailGb?: number | null; registeredAt?: string | null;
}
/** What the machine itself said just now. `answered: false` = it could not be read; that is never a difference of a number. */
export interface MachineReading { host: string; answered: boolean; at: string; diskFreeGb?: number | null; memAvailGb?: number | null; build?: string | null; noticeGoneBy?: string | null }
/** What the clouds' own lists say (the round has them already). */
export interface CloudSeen { measured: readonly string[]; running: readonly { host: string; provider: string }[] }

export type DifferKind = 'disk' | 'memory' | 'build' | 'no-answer' | 'notice-past' | 'cloud-unknown' | 'cloud-gone';
export interface Differ { host: string; kind: DifferKind; ledger: string; machine: string }
export interface LedgerCheckState {
  /** the look in progress: when it began, which machines are still to read, what was read so far */
  look?: { at: string; left: string[]; readings: Record<string, MachineReading> };
  lastDoneAt?: string;
  /** host|kind → since when it differs, at how many looks in a row, and what was told */
  names: Record<string, { since: string; looks: number; asked?: string; risen?: true }>;
}
export interface Letter { to: string; key: string; body: string }
export interface LookRow {
  at: string; lookedAt: number; of: number; answered: number; diskRight: number; memoryRight: number; buildSame: number; buildRead: number;
  clouds: { running: number; unknown: string[]; gone: string[] } | null;
  differ: Differ[]; notCompared: string[]; line: string;
}

const STANDBY = 'reserved';
const young = (row: LedgerRow, nowMs: number, p: LedgerCheckPolicy): boolean => !!row.registeredAt && nowMs - Date.parse(row.registeredAt) < p.youngMin * 60_000;
/** A spot that is ending (its health is no longer «healthy») is on its way out: its numbers are no difference. A machine we keep
 *  (no spot) that is not healthy is read like any other: if it does not answer, that is said. */
const ending = (row: LedgerRow): boolean => (row.tags ?? []).includes('billing:spot') && row.health !== 'healthy' && row.health !== STANDBY;
const gb = (n: number): string => `${Math.round(n)} GB`;

/** Which rows a look reads: every active row but HQ's standby machines, the young and the ending. */
export function rowsToRead(rows: readonly LedgerRow[], nowMs: number, p: LedgerCheckPolicy): LedgerRow[] {
  return rows.filter(row => row.health !== STANDBY && !young(row, nowMs, p) && !ending(row));
}

/** Pure: what differs between the rows and the readings of one finished look. */
export function differences(rows: readonly LedgerRow[], readings: Readonly<Record<string, MachineReading>>, hqBuild: string | null, cloud: CloudSeen | null, nowMs: number, p: LedgerCheckPolicy): Differ[] {
  const out: Differ[] = [];
  const off = (a: number, b: number, pct: number, least: number): boolean => Math.abs(a - b) > Math.max(least, Math.abs(b) * pct / 100);
  for (const row of rowsToRead(rows, nowMs, p)) {
    const m = readings[row.host];
    if (!m) continue;                                    // not read in this look: says nothing
    if (!m.answered) { out.push({ host: row.host, kind: 'no-answer', ledger: `active, ${row.health ?? 'no health'}`, machine: 'did not answer' }); continue; }
    if (typeof m.diskFreeGb === 'number' && typeof row.diskFreeGb === 'number' && off(row.diskFreeGb, m.diskFreeGb, p.diskPct, p.diskGb))
      out.push({ host: row.host, kind: 'disk', ledger: gb(row.diskFreeGb), machine: gb(m.diskFreeGb) });
    if (typeof m.memAvailGb === 'number' && typeof row.memAvailGb === 'number' && off(row.memAvailGb, m.memAvailGb, p.memPct, p.memGb))
      out.push({ host: row.host, kind: 'memory', ledger: gb(row.memAvailGb), machine: gb(m.memAvailGb) });
    if (hqBuild && m.build && m.build !== hqBuild) out.push({ host: row.host, kind: 'build', ledger: hqBuild, machine: m.build });
    if (m.noticeGoneBy && nowMs - Date.parse(m.noticeGoneBy) > p.noticePastSec * 1000)
      out.push({ host: row.host, kind: 'notice-past', ledger: 'active', machine: `a «being taken away» notice, gone by ${m.noticeGoneBy}` });
  }
  if (cloud) {
    const active = new Map(rows.map(row => [row.host, row]));
    for (const seen of cloud.running) if (!active.has(seen.host)) out.push({ host: seen.host, kind: 'cloud-unknown', ledger: 'no active row', machine: `running in ${seen.provider}` });
    const runs = new Set(cloud.running.map(seen => seen.host));
    for (const row of rows) {
      const provider = (row.tags ?? []).find(t => t.startsWith('cloud:'))?.slice(6);
      if (!provider || !cloud.measured.includes(provider) || row.health === STANDBY || young(row, nowMs, p) || ending(row) || runs.has(row.host)) continue;
      out.push({ host: row.host, kind: 'cloud-gone', ledger: 'active', machine: `not running in ${provider}` });
    }
  }
  return out;
}

const WHAT: Record<DifferKind, string> = { disk: 'free disk', memory: 'free memory', build: 'the installed build', 'no-answer': 'whether it is there', 'notice-past': 'a leftover notice', 'cloud-unknown': 'a machine the ledger does not know', 'cloud-gone': 'a machine the cloud no longer runs' };
export const ENDS = 'This ends with a reading that agrees again, not with an acknowledgement.';

/** One round. `read` is called only while `hasTime()` says so; the rest of a look waits for the next round. */
export async function ledgerCheckRound(prev: LedgerCheckState, rows: readonly LedgerRow[], hqBuild: string | null, cloud: CloudSeen | null,
  ports: { read(host: string): Promise<MachineReading>; hasTime(): boolean; now(): number }, p: LedgerCheckPolicy): Promise<{ state: LedgerCheckState; row: LookRow | null; letters: Letter[]; partial: string | null }> {
  const state: LedgerCheckState = { ...prev, names: { ...prev.names } }, now = ports.now(), iso = new Date(now).toISOString();
  if (!state.look) {
    if (state.lastDoneAt && now - Date.parse(state.lastDoneAt) < p.everyMin * 60_000) return { state, row: null, letters: [], partial: null };
    state.look = { at: iso, left: rowsToRead(rows, now, p).map(row => row.host), readings: {} };
  }
  const look = { at: state.look.at, left: [...state.look.left], readings: { ...state.look.readings } };
  while (look.left.length && ports.hasTime()) {
    const batch = look.left.splice(0, Math.max(1, p.atOnce));
    const read = await Promise.all(batch.map(host => ports.read(host).catch((): MachineReading => ({ host, answered: false, at: new Date(ports.now()).toISOString() }))));
    for (const m of read) look.readings[m.host] = m;
  }
  const of = Object.keys(look.readings).length + look.left.length;
  if (look.left.length) {
    state.look = look;
    return { state, row: null, letters: [], partial: `ledger against machine: looked at ${Object.keys(look.readings).length} of ${of}, the rest in the next round` };
  }
  // The look is whole: compare, count, and decide who is told.
  const differ = differences(rows, look.readings, hqBuild, cloud, now, p);
  const read = Object.values(look.readings), answered = read.filter(m => m.answered);
  const wrong = (kind: DifferKind) => new Set(differ.filter(d => d.kind === kind).map(d => d.host));
  const built = answered.filter(m => !!m.build);
  const letters: Letter[] = [], here = new Set(differ.map(d => `${d.host}|${d.kind}`));
  for (const key of Object.keys(state.names)) if (!here.has(key)) delete state.names[key];   // a reading that agrees again ends it
  for (const d of differ) {
    const key = `${d.host}|${d.kind}`, before = state.names[key];
    const name = state.names[key] = { since: before?.since ?? iso, looks: (before?.looks ?? 0) + 1, ...(before?.asked ? { asked: before.asked } : {}), ...(before?.risen ? { risen: true as const } : {}) };
    // a leftover notice and a machine the ledger does not know are said at the first look; a number may differ for a moment
    const due = d.kind === 'notice-past' || d.kind === 'cloud-unknown' ? 1 : p.looks;
    const said = `The world ledger and ${d.host} disagree on ${WHAT[d.kind]} since ${name.since}: the ledger says «${d.ledger}», the machine says «${d.machine}» (read ${iso}).`;
    const again = d.kind === 'no-answer' && name.asked && now - Date.parse(name.asked) >= p.silentAgainDays * 86_400_000;
    if ((!name.asked && name.looks >= due) || again) {
      letters.push({ to: p.askTo, key: `ledger-check:ask:${key}:${again ? iso : name.since}`, body: `${said} ${ENDS}` });
      name.asked = iso; if (again) delete name.risen;
    } else if (name.asked && !name.risen && now - Date.parse(name.asked) >= p.riseMin * 60_000) {
      letters.push({ to: p.riseTo, key: `ledger-check:rise:${key}:${name.since}`, body: `${p.askTo} was asked at ${name.asked} and no reading that agrees came since. ${said} ${ENDS}` });
      name.risen = true;
    }
  }
  const names = (kind: DifferKind) => [...wrong(kind)].sort().join(', ');
  const part = (label: string, right: number, all: number, kind: DifferKind) => `${label} right ${right} of ${all}${wrong(kind).size ? ` (differs: ${names(kind)})` : ''}`;
  const row: LookRow = {
    at: iso, lookedAt: read.length, of, answered: answered.length,
    diskRight: answered.length - wrong('disk').size, memoryRight: answered.length - wrong('memory').size,
    buildSame: built.length - wrong('build').size, buildRead: built.length,
    clouds: cloud ? { running: cloud.running.length, unknown: [...wrong('cloud-unknown')].sort(), gone: [...wrong('cloud-gone')].sort() } : null,
    differ, notCompared: ['roles'],
    line: [`ledger against machine: looked at ${read.length} of ${of}`, `answered ${answered.length}${wrong('no-answer').size ? ` (silent: ${names('no-answer')})` : ''}`,
      part('disk', answered.length - wrong('disk').size, answered.length, 'disk'), part('memory', answered.length - wrong('memory').size, answered.length, 'memory'),
      `build the same as HQ's ${built.length - wrong('build').size} of ${built.length}${wrong('build').size ? ` (differs: ${names('build')})` : ''}`,
      cloud ? `clouds: ${cloud.running.length} run${wrong('cloud-unknown').size ? `, unknown to the ledger: ${names('cloud-unknown')}` : ''}${wrong('cloud-gone').size ? `, in the ledger but not running: ${names('cloud-gone')}` : ''}` : 'clouds: not read this round',
      ...(wrong('notice-past').size ? [`leftover notice on: ${names('notice-past')}`] : []), 'not compared: roles'].join(' · '),
  };
  delete state.look; state.lastDoneAt = iso;
  return { state, row, letters, partial: null };
}

// ── live ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `ledger_check:` of guardian-host-sanity.yaml · absent or incomplete = the check does not run. */
export function loadLedgerCheckPolicy(): LedgerCheckPolicy | null {
  try {
    const raw = (parse(withOpsValuesText('guardian-host-sanity.yaml', readFileSync(join(policiesDir(), 'guardian-host-sanity.yaml'), 'utf8'))) as { ledger_check?: Record<string, unknown> }).ledger_check;
    if (!raw) return null;
    const n = (key: string): number => { const v = Number(raw[key]); if (!Number.isFinite(v) || v <= 0) throw Error(`ledger_check.${key} must be a positive number`); return v; };
    const t = (key: string): string => { const v = raw[key]; if (typeof v !== 'string' || !v.trim()) throw Error(`ledger_check.${key} must name a seat`); return v; };
    return { everyMin: n('every_min'), atOnce: Math.floor(n('at_once')), diskPct: n('disk_pct'), diskGb: n('disk_gb'), memPct: n('mem_pct'), memGb: n('mem_gb'), looks: Math.floor(n('looks')),
      riseMin: n('rise_min'), youngMin: n('young_min'), silentAgainDays: n('silent_again_days'), noticePastSec: n('notice_past_sec'), askTo: t('ask_to'), riseTo: t('rise_to') };
  } catch { return null; }
}

/** The short line a machine is read with: its own, not the probe's result. */
export const READ_LINE = [`echo "disk_kb=$(${WORK_DISK_FREE_KB})"`, `echo "mem_kb=$(${MEM_AVAIL_KB})"`,
  'echo "build=$(basename "$(readlink "$HOME/.local/share/elanous/current" 2>/dev/null)" 2>/dev/null)"',
  'echo "notice=$(head -c 400 "$HOME/.elanous/spot/notice.json" 2>/dev/null | tr -d "\\n")"'].join('; ');

/** Pure: the answer of READ_LINE → a reading. A line that is missing leaves its number unread, never zero. */
export function parseReading(host: string, at: string, status: number | null, stdout: string): MachineReading {
  const line = (key: string): string | undefined => new RegExp(`^${key}=(.*)$`, 'mu').exec(stdout)?.[1]?.trim();
  const kb = (key: string): number | null => { const v = Number(line(key)); return line(key) && Number.isFinite(v) && v >= 0 ? v / 1048576 : null; };
  if (status !== 0 || (line('disk_kb') === undefined && line('mem_kb') === undefined)) return { host, answered: false, at };
  let goneBy: string | null = null;
  try { const n = JSON.parse(line('notice') || 'null') as { goneBy?: unknown } | null; if (n && typeof n.goneBy === 'string' && Number.isFinite(Date.parse(n.goneBy))) goneBy = n.goneBy; } catch { goneBy = null; }
  return { host, answered: true, at, diskFreeGb: kb('disk_kb'), memAvailGb: kb('mem_kb'), build: line('build') || null, noticeGoneBy: goneBy };
}

/** The guardian's round calls this with what is left of its time. It tells and writes its own two files; it never writes a row of the ledger. */
export async function liveLedgerCheck(root: string, registry: readonly HostFact[], census: { measured: readonly string[]; matches?: readonly { host: string; provider: string; state: string }[] } | undefined,
  now: () => number, msLeft: () => number): Promise<LookRow | string | null> {
  const p = loadLedgerCheckPolicy();
  if (!p) return null;
  const dir = join(root, 'host-registry'), file = join(dir, 'ledger-check.json'); mkdirSync(dir, { recursive: true });
  let state: LedgerCheckState = { names: {} };
  try { const s = JSON.parse(readFileSync(file, 'utf8')) as LedgerCheckState; if (s && typeof s.names === 'object') state = s; } catch { state = { names: {} }; }
  const active = registry.filter(h => h.state === 'active');
  const rows: LedgerRow[] = active.map(h => ({ host: h.host, health: h.health, hq: h.hq, tags: h.tags ?? [], diskFreeGb: typeof h.diskFreeMb === 'number' ? h.diskFreeMb / 1024 : null,
    memAvailGb: h.memAvailGb ?? null, registeredAt: (h as { registeredAt?: string }).registeredAt ?? null }));
  const hq = new Set(active.filter(h => h.hq).map(h => h.host));
  let hqBuild: string | null = null;
  try { hqBuild = basename(readlinkSync(join(homedir(), '.local/share/elanous/current'))); } catch { hqBuild = null; }
  const cloud: CloudSeen | null = census ? { measured: census.measured, running: (census.matches ?? []).filter(m => m.state.toLowerCase() === 'running').map(m => ({ host: m.host, provider: m.provider })) } : null;
  const READ_MS = 12_000, KEEP_MS = 25_000; // not-policy: one read is bounded so that a silent machine costs little; the round keeps this much for its own last steps
  const out = await ledgerCheckRound(state, rows, hqBuild, cloud, {
    now, hasTime: () => msLeft() > KEEP_MS + READ_MS,
    read: async host => {
      const at = new Date(now()).toISOString();
      if (hq.has(host)) { const r = spawnSync('sh', ['-c', READ_LINE], { encoding: 'utf8', timeout: READ_MS }); return parseReading(host, at, r.status, String(r.stdout ?? '')); }
      const r = await liveSsh(host, READ_LINE, READ_MS);
      return parseReading(host, at, r.status, String(r.stdout ?? ''));
    },
  }, p);
  const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(out.state)); renameSync(tmp, file);
  if (out.row) appendFileSync(join(dir, 'ledger-check.jsonl'), JSON.stringify(out.row) + '\n');
  if (out.letters.length) {
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    try { for (const l of out.letters) appendOnce(mail, l.key, () => ({ from: 'WATCH', to: l.to, intent: 'request', needsAck: true, body: l.body })); } finally { mail.close(); }
  }
  return out.row ?? out.partial;
}
