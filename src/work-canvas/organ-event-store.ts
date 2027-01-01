// DESKTOP-WORK-CANVAS — the organ event store: one append-only organ-event@1 file per organ
// (<instance root>/organs/<organ>/events.jsonl) ⊕ a small meta file (the organ's file root · project · title).
// Lightweight by design («els always lightweight»): a read costs one stat when nothing changed (the parsed lines are kept
// in memory per organ and only the new bytes are parsed), and a reader waiting for new lines is woken by the append
// itself (long-poll) — nothing polls a database. Appends register artifact.produced lines in the artifacts ledger.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { artifactFile, type ArtifactRegistration, type ArtifactsLedger } from './artifacts-ledger.js';
import { artifactRef, normalizeOrganEvent, ORGAN_ID, type OrganDept, type OrganEvent } from './organ-event.js';
import { TEAM_RUN_PREFIX } from '../kit/team-run/events.js';
import type { WorkCanvasPolicy } from './work-policy.js';

export interface OrganMeta {
  readonly organ: string;
  /** The folder the organ's artifact urls are relative to (on this host), or null. */
  readonly root: string | null;
  readonly project: string | null;
  readonly title: string | null;
  /** The chat that started it, when one did. */
  readonly chat?: string;
  readonly updatedAt: string;
}

export interface OrganSummary extends OrganMeta {
  readonly gen: number;
  readonly lastSeq: number;
  readonly lastAt: string | null;
  readonly dissolved: boolean;
}

export interface OrganEventPage {
  readonly organ: string;
  readonly gen: number;
  readonly events: readonly OrganEvent[];
  readonly done: boolean;
  readonly lastSeq: number;
}

export interface OrganEventStore {
  readonly dir: string;
  append(organ: string, raw: readonly unknown[], opts?: { root?: string | null; project?: string | null; chat?: string; reset?: boolean }): { appended: number; lastSeq: number } | { error: string };
  read(organ: string, after: number, limit?: number): OrganEventPage | null;
  /** Like read, but when nothing is past `after` it waits up to waitMs for an append (or the abort). */
  wait(organ: string, after: number, waitMs: number, signal?: AbortSignal): Promise<OrganEventPage | null>;
  all(organ: string): readonly OrganEvent[] | null;
  meta(organ: string): OrganMeta | null;
  /** `chat` = only what this chat started, its own teams included. */
  list(opts?: { prefix?: string; strict?: boolean; chat?: string }): OrganSummary[];
  // Optional so a store written before the organs-list long-poll (or a test double) still type-checks; without them the
  // list is answered at once with version 0 (a plain poll), which the stage treats as «look again later».
  /** Appends since this daemon started (any organ) — the organs list's long-poll cursor (DESKTOP-ELAN-STAGE). */
  version?(): number;
  /** Resolves when the version passes `after` (now, if it already has or the daemon restarted below it), or at waitMs/abort. */
  waitList?(after: number, waitMs: number, signal?: AbortSignal): Promise<number>;
}

interface Cached { size: number; events: OrganEvent[] }

const isDone = (events: readonly OrganEvent[], gen: number): boolean =>
  events.some((e) => e.gen === gen && e.type === 'organ.dissolved');

/** DESKTOP-HITL-CARD — turns one `human.needed` line (no decisionId yet) into its decision-ledger fields before it is
 *  written (decisionId · options · default · dueAt · tier — src/work-canvas/hitl.ts). Null = the line is written as is. */
export type OrganAskStamp = (event: OrganEvent) => Record<string, unknown> | null;

export function createOrganEventStore(opts: { dir: string; policy: WorkCanvasPolicy; ledger: ArtifactsLedger; now?: () => Date; stampAsk?: OrganAskStamp }): OrganEventStore {
  const { dir, policy, ledger } = opts;
  const now = opts.now ?? (() => new Date());
  const cache = new Map<string, Cached>();
  const waiters = new Map<string, Set<() => void>>();
  // Any-organ waiters (the chat's stage waits here for an organ to form) ⊕ the append counter they compare against.
  let version = 0;
  const listWaiters = new Set<() => void>();
  const fileOf = (organ: string) => join(dir, organ, 'events.jsonl');
  const metaFile = (organ: string) => join(dir, organ, 'meta.json');

  const readMeta = (organ: string): OrganMeta | null => {
    try { return JSON.parse(readFileSync(metaFile(organ), 'utf8')) as OrganMeta; } catch { return null; }
  };

  /** The organ's lines, refreshed from the file when it grew (only the new bytes are parsed). */
  const load = (organ: string, strict = false): OrganEvent[] | null => {
    const file = fileOf(organ);
    let size: number;
    try { size = statSync(file).size; } catch (error) {
      cache.delete(organ);
      if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    }
    let c = cache.get(organ);
    if (c && c.size === size) return c.events;
    let from = 0;
    if (!c || size < c.size) c = { size: 0, events: [] };
    else from = c.size;
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - from);
      readSync(fd, buf, 0, buf.length, from);
      const text = buf.toString('utf8');
      // Only complete lines: a line still being written stays for the next read.
      const end = text.lastIndexOf('\n');
      if (end < 0) { cache.set(organ, c); return c.events; }
      for (const line of text.slice(0, end).split('\n')) {
        if (!line.trim()) continue;
        try { c.events.push(JSON.parse(line) as OrganEvent); } catch { /* a torn line */ }
      }
      c.size = from + Buffer.byteLength(text.slice(0, end + 1), 'utf8');
    } finally { closeSync(fd); }
    cache.set(organ, c);
    return c.events;
  };

  const page = (organ: string, events: readonly OrganEvent[], after: number, limit: number): OrganEventPage => {
    const gen = events.reduce((g, e) => Math.max(g, e.gen ?? 1), 0) || 1;
    const out = events.filter((e) => e.seq > after).slice(0, limit);
    return { organ, gen, events: out, done: isDone(events, gen) && out.length < limit, lastSeq: events[events.length - 1]?.seq ?? 0 };
  };

  const store: OrganEventStore = {
    dir,
    append(organ, raw, o = {}) {
      if (!ORGAN_ID.test(organ)) return { error: 'organ must be a lowercase id (a-z 0-9 . _ -)' };
      if (raw.length > policy.store.appendMaxEvents) return { error: `at most ${policy.store.appendMaxEvents} events per append` };
      const folder = join(dir, organ);
      mkdirSync(folder, { recursive: true });
      if (o.reset) { writeFileSync(fileOf(organ), '', 'utf8'); cache.delete(organ); }
      const existing = load(organ) ?? [];
      let seq = existing[existing.length - 1]?.seq ?? 0;
      const at = now();
      const events: OrganEvent[] = [];
      for (const [i, line] of raw.entries()) {
        const r = normalizeOrganEvent(line, organ, seq + 1, at);
        if ('error' in r) return { error: `event ${i}: ${r.error}` };
        seq += 1;
        const stamp = r.event.type === 'human.needed' && typeof r.event.decisionId !== 'string' && opts.stampAsk ? opts.stampAsk(r.event) : null;
        events.push(stamp ? ({ ...r.event, ...stamp } as OrganEvent) : r.event);
      }
      const prior = readMeta(organ);
      const goal = events.find((e) => e.type === 'goal.received');
      const formed = events.find((e) => e.type === 'organ.formed');
      const meta: OrganMeta = {
        organ,
        root: o.root !== undefined ? (o.root ? resolve(o.root) : null) : prior?.root ?? null,
        project: o.project ?? (typeof goal?.project === 'string' ? goal.project : null) ?? prior?.project ?? null,
        title: (typeof formed?.title === 'string' ? formed.title : null) ?? prior?.title ?? null,
        ...(o.chat ?? prior?.chat ? { chat: o.chat ?? prior?.chat } : {}),
        updatedAt: at.toISOString(),
      };
      writeFileSync(metaFile(organ), `${JSON.stringify(meta)}\n`, 'utf8');
      if (events.length) appendFileSync(fileOf(organ), events.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8');
      else if (!existsSync(fileOf(organ))) writeFileSync(fileOf(organ), '', 'utf8');

      // Register what was produced (the owner = the department's Elan name when the organ declared one).
      const all = load(organ) ?? [];
      const depts: Record<string, OrganDept> = {};
      const names = new Map<string, string>();
      for (const e of all) {
        if (e.type === 'organ.formed' && e.depts && typeof e.depts === 'object') Object.assign(depts, e.depts);
        if (e.type === 'member.joined' && e.member && typeof e.member === 'object') {
          const m = e.member as { id?: string; name?: string };
          if (m.id) names.set(m.id, m.name ?? m.id);
        }
      }
      const regs: ArtifactRegistration[] = [];
      for (const e of events) {
        if (e.type !== 'artifact.produced') continue;
        const ref = artifactRef(e.artifact);
        if (!ref) continue;
        const dept = typeof e.dept === 'string' ? e.dept : null;
        const elan = dept ? depts[dept]?.elan : undefined;
        regs.push({
          v: 1, type: 'artifact.registered', at: e.at, organ, gen: e.gen, project: meta.project, node: typeof e.node === 'string' ? e.node : null, dept,
          owner: elan ? names.get(elan) ?? elan : dept ? depts[dept]?.label ?? dept : null,
          color: dept ? depts[dept]?.color ?? null : null,
          artifact: ref, file: artifactFile(meta.root, ref),
          ...(e.showcase === true ? { showcase: true } : {}),
        } as ArtifactRegistration);
      }
      ledger.register(regs);

      const set = waiters.get(organ);
      if (set) { waiters.delete(organ); for (const wake of set) wake(); }
      version += 1;
      for (const wake of [...listWaiters]) wake();
      return { appended: events.length, lastSeq: seq };
    },
    read(organ, after, limit = policy.store.pageMax) {
      if (!ORGAN_ID.test(organ)) return null;
      const events = load(organ);
      return events ? page(organ, events, after, Math.min(limit, policy.store.pageMax)) : null;
    },
    async wait(organ, after, waitMs, signal) {
      const first = store.read(organ, after);
      if (!first || first.events.length || first.done || waitMs <= 0) return first;
      const ms = Math.min(waitMs, policy.store.waitMaxMs);
      await new Promise<void>((done) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const wake = () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', wake); waiters.get(organ)?.delete(wake); done(); };
        timer = setTimeout(wake, ms);
        signal?.addEventListener('abort', wake);
        let set = waiters.get(organ);
        if (!set) { set = new Set(); waiters.set(organ, set); }
        set.add(wake);
      });
      return store.read(organ, after);
    },
    version() { return version; },
    async waitList(after, waitMs, signal) {
      if (version !== after || waitMs <= 0) return version;
      const ms = Math.min(waitMs, policy.store.waitMaxMs);
      await new Promise<void>((done) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const wake = () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', wake); listWaiters.delete(wake); done(); };
        timer = setTimeout(wake, ms);
        signal?.addEventListener('abort', wake);
        listWaiters.add(wake);
      });
      return version;
    },
    all(organ) { return ORGAN_ID.test(organ) ? load(organ) : null; },
    meta(organ) { return ORGAN_ID.test(organ) ? readMeta(organ) : null; },
    list(options) {
      let names: string[];
      // The runs of a chat's own team are read by their id; they are no organs of the Work page.
      const teams = options?.chat !== undefined || options?.prefix?.startsWith(TEAM_RUN_PREFIX) === true;
      try { names = readdirSync(dir).filter((n) => ORGAN_ID.test(n) && n.startsWith(options?.prefix ?? '') && (teams || !n.startsWith(TEAM_RUN_PREFIX))); }
      catch (error) {
        if (options?.strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return [];
      }
      const out: OrganSummary[] = [];
      for (const organ of names) {
        if (options?.chat !== undefined && readMeta(organ)?.chat !== options.chat) continue;
        const events = load(organ, options?.strict);
        if (!events?.length && options?.strict) continue;
        if (!events) continue;
        const meta = readMeta(organ) ?? { organ, root: null, project: null, title: null, updatedAt: '' };
        const gen = events.reduce((g, e) => Math.max(g, e.gen ?? 1), 0) || 1;
        out.push({ ...meta, gen, lastSeq: events[events.length - 1]?.seq ?? 0, lastAt: events[events.length - 1]?.at ?? null, dissolved: isDone(events, gen) });
      }
      out.sort((a, b) => ((a.lastAt ?? '') < (b.lastAt ?? '') ? 1 : -1));
      // Strict prefix reads need complete membership before Overview filters dissolved organs.
      return options?.strict && options.prefix ? out : out.slice(0, policy.store.listMax);
    },
  };
  return store;
}
