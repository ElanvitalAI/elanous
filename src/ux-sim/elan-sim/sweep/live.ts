// ELAN-SIM-SWEEP-LIVE-DETECTORS (대표 12-12 16:0x) — 정본 내부 문서 `ELAN-SIM` §12b.
// S: the 12-12 audit measured each Elan's own ledger by hand (python over cases.jsonl · prescriptions.jsonl) and found the TC
//    shape (ticks · actions 0 · prescriptions to bodiless addresses · organ-to-organ echo) in four Elans, a zombie, three stopped.
// C: those yardsticks lived in a /tmp script; nothing ran them again an hour later.
// Q: what is the smallest pure piece that turns one reading per Elan into the same findings, every hour?
// A: `readLive` (files only — the Elans' own homes under the state root · liaison-map · RETIRED.yaml · never logs.db, never
//    mail CLI) → `ElanLedgerReading[]` → `detectLive` (pure · every number from elan-sim-sweep.yaml) → findings.
//    A reader that cannot read leaves the field null («?» — never 0, never a finding).
//
// 세 얼굴: 관측 = the reading per Elan (ticks · actions · breach ticks · prescriptions by actor · intake edges · file sizes) /
//          판단 근거 = graphs/policies/elan-sim-sweep.yaml live.* / 수복과 인계 = findings → the sweep ledger → one cell per new
//          shape (owner = the Elan's liaison up) · no page to a person.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { LiaisonMap } from '../../../kit/liaison/index.js';
import { severityOf, type SweepPolicy } from './policy.js';
import type { Finding } from './findings.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MB = 1_048_576;

export interface LedgerFile { readonly path: string; readonly bytes: number }
export interface IntakeEdge { readonly from: string; readonly to: string; readonly n: number }
export interface ElanLedgerReading {
  readonly id: string;
  /** the mail address the Elan answers as (agent.yaml identity.address · organ id upper-cased) */
  readonly address: string;
  readonly kind: 'loop' | 'organ';
  readonly retired: boolean;
  /** Effective operator level; null means it could not be read. Undefined is a legacy synthetic reading. */
  readonly level?: 'live' | 'L1' | 'shadow' | 'off' | null;
  readonly lastTickAt: string | null;
  /** counts inside the window · null = not read («?») */
  readonly ticks: number | null;
  /** For a retired home, confirmed ticks of its old address and ticks with no writer, within the window. */
  readonly retiredOwnedTicks?: number;
  readonly unknownWriterTicks?: number;
  readonly actions: number | null;
  readonly breachTicks: number | null;
  readonly breachZeroTicks: number | null;
  /** prescriptions in the window by actor (organs) */
  readonly rxActors: Readonly<Record<string, number>>;
  /** rows that came in from another address (organ mail intake · voice turns) — the echo / self-loop reading */
  readonly edges: readonly IntakeEdge[];
  readonly files: readonly LedgerFile[];
  /** this Elan keeps no cases.jsonl (an organ body · a graph-only loop) — not a tick reader's Elan, not «unreadable» */
  readonly noLedger?: boolean;
  /** The organ ledger exists but could not be read. */
  readonly unreadable?: boolean;
}
export interface LiveContext {
  /** address → reads mail? (`false` = no reading body: not on the map, or answerable false) */
  readonly hasBody: (address: string) => boolean;
  /** previous sweep's file sizes (path → bytes · at) — the growth reading */
  readonly prevSizes: Readonly<Record<string, { readonly bytes: number; readonly at: string }>>;
  readonly now: Date;
}

const f = (p: SweepPolicy, elan: string, shape: string, subject: string, evidence: string): Finding =>
  ({ elan, shape, subject, evidence: evidence.slice(0, 400), severity: severityOf(p, shape), source: 'live' });

/** Pure: readings → findings. Deterministic order (elan · shape · subject). */
export function detectLive(readings: readonly ElanLedgerReading[], ctx: LiveContext, p: SweepPolicy): Finding[] {
  const L = p.live;
  const out: Finding[] = [];
  const nowMs = ctx.now.getTime();
  for (const r of readings) {
    const who = r.address;
    // 좀비 — retired beside it and still ticking
    const retiredTicks = r.retiredOwnedTicks ?? r.ticks;
    if (r.retired && retiredTicks !== null && retiredTicks >= L.zombie.minTicks) out.push(f(p, who, 'zombie', r.id, `${r.id}: RETIRED.yaml 인데 창 ${p.windowH}h 안 틱 ${retiredTicks}`));
    // N일 틱 없음 (retired = expected quiet)
    if (!r.retired && r.level !== 'off' && r.level !== null && r.lastTickAt) {
      const ageD = (nowMs - Date.parse(r.lastTickAt)) / DAY_MS;
      if (ageD >= L.stalled.days) out.push(f(p, who, 'stalled', r.id, `${r.id}: 마지막 틱 ${r.lastTickAt.slice(0, 16)}Z · ${ageD.toFixed(1)}일 ≥ ${L.stalled.days}일`));
    }
    if (!r.retired && r.ticks !== null && r.actions !== null && r.ticks >= L.tickNoAction.minTicks && r.actions === 0
      && r.breachZeroTicks !== null && r.breachZeroTicks > 0) {
      out.push(f(p, who, 'tick-no-action', r.id, `${r.id}: 창 안 틱 ${r.ticks} · 행동 행 0`));
    }
    if (!r.retired && r.breachTicks !== null && r.breachZeroTicks !== null && r.breachZeroTicks >= L.breachNoAction.minTicks
      && r.breachZeroTicks * 100 >= r.breachTicks * L.breachNoAction.minRatioPct) {
      out.push(f(p, who, 'breach-no-action', r.id, `${r.id}: KPI 위반 틱 ${r.breachTicks} 중 행동 0 틱 ${r.breachZeroTicks} (${Math.round(r.breachZeroTicks * 100 / Math.max(1, r.breachTicks))}% ≥ ${L.breachNoAction.minRatioPct}%) — «행동 없음: 이유» 행 없음`));
    }
    // 읽는 몸 없는 주소로 처방
    const orphans = Object.entries(r.rxActors).filter(([a, n]) => n >= L.orphanAddress.minRows && !ctx.hasBody(a)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (orphans.length) {
      const total = Object.values(r.rxActors).reduce((s, n) => s + n, 0);
      const lost = orphans.reduce((s, [, n]) => s + n, 0);
      out.push(f(p, who, 'orphan-address', orphans.map(([a]) => a).join(','), `${r.id}: 처방 ${total} 중 ${lost}(${Math.round(lost * 100 / Math.max(1, total))}%)가 읽는 몸 없는 주소로 — ${orphans.map(([a, n]) => `${a} ${n}`).join(' · ')}`));
    }
    // 원장 폭증
    for (const file of r.files) {
      const prev = ctx.prevSizes[file.path];
      const days = prev ? (nowMs - Date.parse(prev.at)) / DAY_MS : 0;
      const growth = prev && days > 0 ? (file.bytes - prev.bytes) / MB / days : null;
      if (file.bytes >= L.ledgerBloat.sizeMb * MB || (growth !== null && growth >= L.ledgerBloat.growthMbPerDay)) {
        const name = file.path.split('/').slice(-1)[0]!;
        out.push(f(p, who, 'ledger-bloat', name, `${r.id}/${name}: ${(file.bytes / MB).toFixed(1)}MB${growth !== null ? ` · +${growth.toFixed(1)}MB/일` : ''} (상한 ${L.ledgerBloat.sizeMb}MB · ${L.ledgerBloat.growthMbPerDay}MB/일)`));
      }
    }
  }
  // edges across the whole federation: two-cycle echo and self loops
  const n = new Map<string, number>();
  for (const r of readings) for (const e of r.edges) n.set(`${e.from}\u0000${e.to}`, (n.get(`${e.from}\u0000${e.to}`) ?? 0) + e.n);
  const known = new Set(readings.map(r => r.address));
  const seenPair = new Set<string>();
  for (const [key, ab] of [...n.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [a, b] = key.split('\u0000') as [string, string];
    if (a === b) {
      if (ab >= L.selfLoop.minRows) out.push(f(p, a, 'self-loop', a, `${a} → ${a} ${ab}행 (≥ ${L.selfLoop.minRows}) — 자기 발신을 자기 접수`));
      continue;
    }
    const pair = [a, b].sort().join('↔');
    if (seenPair.has(pair)) continue;
    const ba = n.get(`${b}\u0000${a}`) ?? 0;
    if (ab >= L.pingpong.minEachWay && ba >= L.pingpong.minEachWay) {
      seenPair.add(pair);
      const elan = [a, b].filter(x => known.has(x)).sort()[0] ?? [a, b].sort()[0]!;
      out.push(f(p, elan, 'pingpong', pair, `${a}→${b} ${ab} · ${b}→${a} ${ba} (각 ≥ ${L.pingpong.minEachWay}) — 2-사이클 메아리`));
    }
  }
  return out.sort((x, y) => x.elan.localeCompare(y.elan) || x.shape.localeCompare(y.shape) || x.subject.localeCompare(y.subject));
}

// ── the reader (files only) ──────────────────────────────────────────────────────────────────────────────────────
/** The last `maxBytes` of a file as complete lines (null when unreadable) · `truncated` = the file is longer than what was read. */
export function tailRead(path: string, maxBytes: number): { lines: string[]; truncated: boolean } | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const file = fstatSync(fd);
    if (!file.isFile()) return null;
    const size = file.size;
    const len = Math.min(size, Math.floor(maxBytes));
    const buf = Buffer.alloc(len);
    let offset = 0;
    while (offset < len) {
      const bytes = readSync(fd, buf, offset, len - offset, size - len + offset);
      if (!bytes) return null;
      offset += bytes;
    }
    const lines = buf.toString('utf8').split('\n');
    if (size > len) lines.shift(); // the first line is cut
    return { lines: lines.filter(Boolean), truncated: size > len };
  } catch { return null; } finally { if (fd !== null) closeSync(fd); }
}
/** The last `maxBytes` of a file as complete lines (null when unreadable). An organ's prescription counts read this way are lower
 *  bounds (≥ min holds on a partial window); a loop agent's «행동 0» requires a complete ledger read. */
export const tailLines = (path: string, maxBytes: number): string[] | null => tailRead(path, maxBytes)?.lines ?? null;
const rows = (lines: readonly string[]): Record<string, any>[] => lines.flatMap(l => { try { const row = JSON.parse(l); return row && typeof row === 'object' && !Array.isArray(row) ? [row as Record<string, any>] : []; } catch { return []; } });
const jsonlFiles = (home: string): LedgerFile[] => {
  try { return readdirSync(home).filter(n => /\.jsonl(\.\d+)?$/u.test(n)).sort().map(n => ({ path: join(home, n), stat: statSync(join(home, n)) })).filter(f => f.stat.isFile()).map(f => ({ path: f.path, bytes: f.stat.size })); } catch { return []; }
};
const timestamp = (value: unknown): number => typeof value === 'string' ? Date.parse(value) : NaN;
const observedAt = (value: unknown, now: number): number => {
  const at = timestamp(value);
  return at <= now ? at : NaN;
};

/** One loop agent's reading from its home (`<stateRoot>/loop-agents/<id>`). */
export function readLoopReading(home: string, id: string, address: string, retired: boolean, p: SweepPolicy, now: Date): ElanLedgerReading {
  const nowMs = now.getTime();
  const since = nowMs - p.windowH * HOUR_MS;
  const casesFile = join(home, p.live.paths.cases);
  const noLedger = !existsSync(casesFile);
  const read = noLedger ? null : tailRead(casesFile, p.live.readTailMb * MB);
  let lastTick = -Infinity;
  try {
    const snapshot = JSON.parse(readFileSync(join(home, p.live.paths.last_tick), 'utf8')) as { at?: string };
    const at = observedAt(snapshot.at, nowMs);
    if (Number.isFinite(at)) lastTick = at;
  } catch { /* no snapshot */ }
  const lastTickAt = () => Number.isFinite(lastTick) ? new Date(lastTick).toISOString() : null;
  // Appends can carry older timestamps, so a truncated tail cannot prove window coverage.
  if (!read || read.truncated) return { id, address, kind: 'loop', retired, lastTickAt: noLedger ? lastTickAt() : null, ticks: null, actions: null, breachTicks: null, breachZeroTicks: null, rxActors: {}, edges: [], files: jsonlFiles(home), noLedger };
  const act = new Set(p.live.actionKinds);
  let ticks = 0, actions = 0, breach = 0, breachZero = 0, retiredOwnedTicks = 0, unknownWriterTicks = 0;
  const from = new Map<string, number>();
  for (const r of rows(read.lines)) {
    const at = observedAt(r.at, nowMs);
    if (!Number.isFinite(at)) continue;
    if (r.kind === p.live.tickKind && at > lastTick) lastTick = at;
    if (at < since) continue;
    if (r.kind === p.live.tickKind) {
      ticks += 1;
      if (retired) {
        const writer = typeof r.extra?.writer === 'string' ? r.extra.writer.trim().toUpperCase() : '';
        if (!writer) unknownWriterTicks += 1;
        else if (writer === address.trim().toUpperCase()) retiredOwnedTicks += 1;
      }
      const why = String(r.why ?? '');
      if (p.live.tickBreach.test(why)) {
        breach += 1;
        const m = p.live.tickActs.exec(why);
        if (m && Number(m[1]) === 0 && !(typeof r.extra?.noActionReason === 'string' && r.extra.noActionReason.trim())) breachZero += 1;
      }
    } else if (act.has(String(r.kind))) actions += 1;
    const sender = typeof r.extra?.from === 'string' ? r.extra.from.trim().toUpperCase() : '';
    if (r.kind === 'voice' && sender) from.set(sender, (from.get(sender) ?? 0) + 1);
  }
  return {
    id, address, kind: 'loop', retired, lastTickAt: lastTickAt(), ticks, ...(retired ? { retiredOwnedTicks, unknownWriterTicks } : {}), actions, breachTicks: breach, breachZeroTicks: breachZero, rxActors: {},
    edges: [...from.entries()].map(([s, k]) => ({ from: s, to: address, n: k })), files: jsonlFiles(home),
  };
}

/** One organ's reading from its home (`<stateRoot>/elan/organs/<organ>`): prescriptions by actor ⊕ mail intake edges. */
export function readOrganReading(home: string, organ: string, p: SweepPolicy, now: Date): ElanLedgerReading | null {
  const rxFile = join(home, p.live.paths.prescriptions);
  if (!existsSync(rxFile)) return null;
  const nowMs = now.getTime();
  const since = nowMs - p.windowH * HOUR_MS;
  let lastTickAt: string | null = null;
  try {
    const state = JSON.parse(readFileSync(join(home, p.live.paths.organ_state), 'utf8')) as { lastTickAt?: string };
    const at = observedAt(state.lastTickAt, nowMs);
    if (Number.isFinite(at)) lastTickAt = new Date(at).toISOString();
  } catch { /* no state */ }
  const lines = tailLines(rxFile, p.live.readTailMb * MB);
  const address = organ.toUpperCase();
  const actors: Record<string, number> = Object.create(null);
  const from = new Map<string, number>();
  for (const r of rows(lines ?? [])) {
    const at = observedAt(r.since ?? r.at, nowMs);
    if (!Number.isFinite(at) || at < since) continue;
    if (typeof r.actor === 'string' && r.actor) actors[r.actor.toUpperCase()] = (actors[r.actor.toUpperCase()] ?? 0) + 1;
    if (typeof r.from === 'string' && r.from && typeof r.mail === 'number') {
      const owner = typeof r.owner === 'string' && r.owner ? r.owner.toUpperCase() : address;
      from.set(`${r.from.toUpperCase()}\u0000${owner}`, (from.get(`${r.from.toUpperCase()}\u0000${owner}`) ?? 0) + 1);
    }
  }
  return {
    id: `organ:${organ}`, address, kind: 'organ', retired: false, lastTickAt: lines ? lastTickAt : null, unreadable: lines === null, ticks: null, actions: null, breachTicks: null, breachZeroTicks: null,
    rxActors: lines ? actors : {},
    edges: [...from.entries()].map(([k, n]) => { const [a, b] = k.split('\u0000') as [string, string]; return { from: a, to: b, n }; }),
    files: jsonlFiles(home),
  };
}

/** Every Elan's reading: loop agents (state homes) ⊕ organs. `repoRoot` = the installed package (agent.yaml · RETIRED.yaml). */
export function readLive(stateRoot: string, repoRoot: string, p: SweepPolicy, now: Date): ElanLedgerReading[] {
  const out: ElanLedgerReading[] = [];
  const homes = join(stateRoot, p.live.paths.loop_homes);
  for (const id of existsSync(homes) ? readdirSync(homes).sort() : []) {
    const home = join(homes, id);
    try { if (!statSync(home).isDirectory()) continue; } catch { continue; }
    const pkg = join(repoRoot, p.live.paths.loop_packages, id);
    let address = id.toUpperCase();
    type Level = 'live' | 'L1' | 'shadow' | 'off';
    const validLevel = (v: unknown): v is Level => v === 'live' || v === 'L1' || v === 'shadow' || v === 'off';
    let level: Level | null = 'live';
    try {
      const y = parseYaml(readFileSync(join(pkg, p.live.paths.agent), 'utf8')) as { identity?: { address?: string }; levels?: { start?: unknown } } | null;
      if (!y || typeof y !== 'object') throw new Error('invalid agent declaration');
      if (typeof y.identity?.address === 'string' && y.identity.address.trim()) address = y.identity.address.trim().toUpperCase();
      if (y.levels?.start !== undefined) level = validLevel(y.levels.start) ? y.levels.start : null;
    } catch (e) {
      // Missing legacy cards are normal; an unreadable or broken card is not proof of a level.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') level = null;
    }
    try {
      const saved = JSON.parse(readFileSync(join(home, 'level.json'), 'utf8')) as { level?: unknown; by?: unknown } | null;
      if (!saved || !validLevel(saved.level)) level = null;
      else if (saved.by !== 'default') level = saved.level;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') level = null;
    }
    out.push({ ...readLoopReading(home, id, address, existsSync(join(pkg, p.live.paths.retired)), p, now), level });
  }
  const organs = join(stateRoot, p.live.paths.organ_homes);
  for (const organ of existsSync(organs) ? readdirSync(organs).filter(n => !n.startsWith('_')).sort() : []) {
    const r = readOrganReading(join(organs, organ), organ, p, now);
    if (r) out.push(r);
  }
  return out;
}

/** «has a reading body»: on the liaison map and answerable (true · budget). Unknown map = everyone has a body (no false orphan). */
export function bodyCheck(map: LiaisonMap | null): (address: string) => boolean {
  if (!map) return () => true;
  return a => { const x = map.actors.get(a.toUpperCase()); return !!x && x.answerable !== false; };
}
