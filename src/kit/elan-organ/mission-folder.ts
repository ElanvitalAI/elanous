// kit/elan-organ/mission-folder — a live organ run as a real mission (ELAN-STAGE-LIVE-RUN · 대표 12-06 17:5x «지금 있는 엘란 연합으로
// 정식 제품 · 실제 미션» ⊕ 18:1x «코파일럿 계약(목표 → 폴더 ⊕ 파일 체크 → 몸 배정 → 체크 모두 통과)을 엘란 기관 실행에 그대로»).
//
// S: `eln elan organs --run` writes organ-event@1 lines to <state>/elan/organs/<id>/events-g<n>.jsonl, and the Elans' artifacts stay
//    in their own body dirs. The chat's Elan stage and the Work board read the daemon's organ store (POST /v1/organs/<id>/events) —
//    only a replay (`eln organs replay`) ever reached it.
// C: a live run never bloomed on the stage, its artifacts never reached the Work shelf, and «done» was the Elans' envelopes — the
//    person had no folder and no checks to look at (the copilot's contract had them; the organ did not).
// Q: one wrapper that makes a live organ run a mission the stage shows: a folder, the copilot's checks, the daemon feed?
// A: `missionEmit(emit, opts)` wraps the runner's emit port:
//    · every line goes on to the recording (unchanged) and to the stage feed (`stageFeed` · POST, in order, retried on the next line)
//    · goal.received → one `checks.declared` line (the copilot's CopilotCheck list · src/copilot/event-schema.ts)
//    · artifact.produced → the file is copied into the mission folder and the line's url becomes folder-relative (the shelf opens it)
//    · node.done / node.failed → that unit's checks run on the folder (copilot runCheck · the same judge for every body) → one
//      `check.result` line per check (the board and the tiles light each one as it passes)
//
// 세 얼굴: 관측 = check.result lines ⊕ `[elan-stage] feed organ=<id> posted=<n> backlog=<k>` log / 판단 근거 = the checks run on the
//          files, never on an Elan's words / 수복과 인계 = a daemon that is down keeps the lines in the backlog (posted in order when it
//          answers) · the run's summary names the checks that never passed.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { CopilotCheck, CopilotCheckResult } from '../../copilot/event-schema.js';

export interface MissionUnitChecks { readonly unit: string; readonly checks: readonly CopilotCheck[] }

export interface StageFeed {
  /** Queue a line; it is posted in order (a failed post keeps it and everything after it for the next try). */
  push(line: Readonly<Record<string, unknown>>): void;
  /** Post what is queued; resolves when the backlog is empty or the daemon refused once more (what is left stays in the run's
   *  recording — `eln organs replay <events-g<n>.jsonl>` puts it on the stage when the daemon is back). */
  flush(): Promise<{ readonly posted: number; readonly backlog: number }>;
}

export interface StageFeedPorts {
  readonly post: (organ: string, body: { events: unknown[]; root?: string; project?: string; reset?: boolean }) => Promise<boolean>;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

/** The daemon feed of one organ run: a fresh run's first post resets the organ's stage file, a resumed run's (the organ's state was
 *  still active when the driver started) appends to what the stage shows; the rest append. */
export function stageFeed(organ: string, head: { readonly root?: string; readonly project?: string; readonly chat?: string }, ports: StageFeedPorts, fresh = true): StageFeed {
  const backlog: Record<string, unknown>[] = [];
  let posted = 0; let first = true; let running: Promise<void> | null = null;
  const drain = async (): Promise<void> => {
    while (backlog.length) {
      const batch = backlog.slice(0, 50);
      // (12-06 run 4: the new generation's first line was a door refusal, not goal.received — the run's own state decides, not a line)
      const reset = first && fresh;
      const ok = await ports.post(organ, { events: batch, ...head, ...(reset ? { reset: true } : {}) }).catch(() => false);
      if (!ok) { ports.log?.('elan-stage.feed-backlog', { organ, backlog: backlog.length }); return; }
      backlog.splice(0, batch.length); posted += batch.length; first = false;
    }
  };
  const kick = (): Promise<void> => (running ??= drain().finally(() => { running = null; }));
  return {
    push(line) { backlog.push({ ...line }); void kick(); },
    async flush() {
      if (running) await running;
      await kick();
      ports.log?.('elan-stage.feed', { organ, posted, backlog: backlog.length });
      return { posted, backlog: backlog.length };
    },
  };
}

export interface MissionEmitOptions {
  readonly folder: string;
  readonly checks: readonly MissionUnitChecks[];
  readonly runCheck: (check: CopilotCheck, folder: string) => Promise<CopilotCheckResult>;
  readonly feed?: StageFeed | null;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface MissionEmit<L> {
  readonly emit: (line: L) => void;
  /** Wait for every check started so far (and the feed); the last result of each check. */
  settle(): Promise<{ readonly results: readonly CopilotCheckResult[]; readonly copied: readonly string[] }>;
}

type Line = { readonly type: string; readonly at: string; readonly seq: number; readonly organ: string; readonly gen: number; readonly [k: string]: unknown };

/** Pure-ish: the folder-relative name an artifact gets (its file name · a clash keeps the first file and suffixes the next). */
export function folderName(path: string, taken: ReadonlySet<string>): string {
  const b = basename(path);
  if (!taken.has(b)) return b;
  const dot = b.lastIndexOf('.');
  for (let i = 2; ; i++) { const n = dot > 0 ? `${b.slice(0, dot)}-${i}${b.slice(dot)}` : `${b}-${i}`; if (!taken.has(n)) return n; }
}

export const checkLabel = (c: CopilotCheck): string =>
  c.kind === 'file' ? (c.contains ? `${c.path} contains «${c.contains}»` : `${c.path} exists`) : c.kind === 'command' ? `\`${c.argv.join(' ')}\` exits ${c.expectExit ?? 0}` : `${c.paths.join(', ')}: ${c.question}`;

export function missionEmit<L extends Line>(emit: (line: L) => void, o: MissionEmitOptions): MissionEmit<L> {
  mkdirSync(o.folder, { recursive: true });
  // a file already in the folder (the person's own · an earlier run's) is never overwritten — a new artifact takes a suffixed name;
  // only this run's own rework of the same artifact replaces what this run copied
  const taken = new Set<string>(readdirSync(o.folder)); const byPath = new Map<string, string>(); const copied: string[] = [];
  const last = new Map<string, CopilotCheckResult>(); const pending: Promise<void>[] = [];
  // one check run per part at a time — a burst of lines (four envelopes ⊕ the node end) asks once more, not five times
  const running = new Set<string>(); const again = new Map<string, L>();
  let declared = false;
  const out = (line: L): void => { emit(line); o.feed?.push(line); };
  const extra = (from: L, type: string, fields: Record<string, unknown>): L => ({ v: 1, seq: from.seq, at: new Date().toISOString(), organ: from.organ, gen: from.gen, type, ...fields }) as unknown as L;
  const runUnit = (from: L, unit: string): void => {
    const set = o.checks.find(c => c.unit === unit);
    if (!set?.checks.length) return;
    if (running.has(unit)) { again.set(unit, from); return; }
    running.add(unit);
    pending.push((async () => {
      for (const c of set.checks) {
        // a check that cannot run is a red result with its reason, never a silent gap
        const r = await o.runCheck(c, o.folder).catch((e: unknown) => ({ check: c.id, ok: false, detail: `check error: ${e instanceof Error ? e.message : String(e)}` }));
        const prev = last.get(c.id);
        last.set(c.id, r);
        // only a change is a line (a check that stays green or red says nothing new)
        if (!prev || prev.ok !== r.ok || prev.detail !== r.detail) out(extra(from, 'check.result', { check: c.id, part: unit, ok: r.ok, detail: r.detail, label: checkLabel(c) }));
      }
    })().catch(e => { o.log?.('elan-stage.check-error', { unit, error: (e as Error).message }); }).finally(() => {
      running.delete(unit);
      const next = again.get(unit);
      if (next) { again.delete(unit); runUnit(next, unit); }
    }));
  };
  const wrapped = (line: L): void => {
    let l = line;
    if (l.type === 'artifact.produced') {
      const a = l.artifact as { id?: unknown; url?: unknown; sub?: unknown } | undefined;
      const src = typeof a?.url === 'string' ? a.url : null;
      if (src && isAbsolute(src) && existsSync(src) && statSync(src).isFile()) {
        // a new version of the same artifact (a rework Elan's envelope with the same id and file name) replaces it in the folder
        const key = typeof a?.id === 'string' ? `${a.id}\u0000${basename(src)}` : src;
        let name = byPath.get(key) ?? byPath.get(src);
        if (!name) { name = folderName(src, taken); taken.add(name); byPath.set(key, name); byPath.set(src, name); }
        try { copyFileSync(src, join(o.folder, name)); copied.push(name); l = { ...l, artifact: { ...(l.artifact as object), url: name, sub: name } } as L; }
        catch (e) { o.log?.('elan-stage.copy-failed', { src, error: (e as Error).message }); }
      }
    }
    out(l);
    if (l.type === 'goal.received' && !declared) {
      declared = true;
      out(extra(l, 'checks.declared', { folder: o.folder, checks: o.checks.flatMap(s => s.checks.map(c => ({ id: c.id, part: s.unit, kind: c.kind, label: checkLabel(c) }))) }));
    }
    // a part's checks run when its Elan ends and again when a new artifact lands in the folder (a rework turns a red check green)
    if ((l.type === 'node.done' || l.type === 'node.failed') && typeof l.node === 'string') runUnit(l, l.node);
    if (l.type === 'artifact.produced' && typeof l.node === 'string') runUnit(l, l.node);
  };
  return {
    emit: wrapped,
    async settle() {
      while (pending.length) await Promise.all(pending.splice(0));
      await o.feed?.flush();
      return { results: [...last.values()], copied };
    },
  };
}
