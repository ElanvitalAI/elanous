// WT-S-1 — PreviewTerminal ↔ ACP fan-out registry.
//
// Bridges the existing `PreviewTerminal.addRawOutputTap()` (T7c1) to
// the ACP `terminalOutput()` broadcast on a daemon-bound
// `AcpServerHandle`. Read-only direction: daemon stdout → web peers.
//
// Why a registry instead of wiring inline at the dashboard?
//   1. PreviewTerminal instances live in the dashboard layer; the
//      AcpServerHandle is bound on the daemon-public-server boot path.
//      The two converge here without either side knowing about the
//      other.
//   2. WT-S-2 will replace the direct `addRawOutputTap` hook with
//      PaneFactory's `addTap('raw', ...)` — keeping the handoff in one
//      file lets that swap stay surgical.
//
// Lifecycle: register at PreviewTerminal construction or session attach,
// unregister a session on detach or the whole shell on stop. Re-registering
// the same session replaces its tap; other sessions remain attached.

import type { PreviewTerminal } from '../preview/terminal.js';
import { debug } from '../debug/log.js';
import { getDefaultPaneFactory } from '../panes/factory.js';
import { webTerminalPaneRef } from '../panes/web-terminal-pane.js';
import { listPty, registerPtyControlTarget, startPtyControlPoller, type PtyControlTarget } from '../pty-shell/registry.js';
import { upsertPtyManifest, markPtyManifestClosed, touchLivePtyManifest } from '../pty-shell/pty-manifest.js';
import { tapPtyOutput } from '../pty-shell/pty-recording.js';
import { batchOutput } from './output-batch.js';
import { KeptOutput, screenOrNothing } from './output-backlog.js';
import { randomUUID } from 'node:crypto';
import outputPolicy from '../../graphs/policies/terminal-output.yaml';

const MISSED = (outputPolicy as { missed_kb: number }).missed_kb * 1024;

export interface PreviewTapServerHandle {
  /** `at` = the shell's count of printed characters after `data`. */
  terminalOutput(sessionId: string, terminalId: string, data: string, at?: number): Promise<boolean>;
  terminalExit?(sessionId: string, terminalId: string, code: number): Promise<boolean>;
}

interface SessionTap {
  unsubscribe: () => void;
  /** Sends what the batch still holds. */
  flush: () => void;
  /** Tells this session's pages that the shell ended. */
  end: (code: number) => void;
}

interface Entry {
  terminalId: string;
  sessions: Map<string, SessionTap>;
  /** WT-S-3 — set when the web-terminal was successfully resolved
   *  through the PaneFactory. Cleared on unregister so capture engine
   *  / LLM tools don't see a stale pane after the PTY exits. */
  paneResolved: boolean;
  /** 최초 등록 시각(ms). 재등록 뒤에도 정렬 기준을 안정적으로 유지한다. */
  firstRegisteredAt: number;
  /** P4(2026-07-12) — 마지막 PTY 출력 시각(ms). output tap 에서 갱신 —
   *  터미널 탭 "최근 활동" 표면용. 등록 시각으로 초기화. */
  lastOutputAt: number;
  /** What this shell printed while it was registered: its name, how much, and the newest part of it. */
  printed: Printed;
  /** How far each writer's numbered letters have come (`takeTypedPiece`). */
  typed: Map<string, number>;
  noteTyped?: ShellBefore['noteTyped'];
}

interface Printed { shell: string; at: number; kept: KeptOutput; off: () => void }

/** A shell that lives in a keeper of its own (phone-shell.ts): what it printed before, and who hears how far the letters came. */
export interface ShellBefore {
  shell: string; at: number; before: string; text: string; typed: Readonly<Record<string, number>>;
  noteTyped: (writer: string, n: number) => void;
}

function countOutput(pt: PreviewTerminal, past?: ShellBefore): Printed {
  const printed: Printed = past ? { shell: past.shell, at: past.at, kept: KeptOutput.from(MISSED, past.before, past.text), off: () => {} }
    : { shell: randomUUID(), at: 0, kept: new KeptOutput(MISSED), off: () => {} };
  printed.off = pt.addRawOutputTap((chunk) => { printed.at += chunk.length; printed.kept.push(chunk); });
  return printed;
}

const entries = new Map<PreviewTerminal, Entry>();
const recordTargets = new Map<PreviewTerminal, { dispose: () => void; id: string }>();

function releaseRecordTarget(pt: PreviewTerminal): void {
  const target = recordTargets.get(pt);
  if (!target) return;
  recordTargets.delete(pt);
  try { target.dispose(); }
  catch (error) { debug.log('pty.record', 'webterm-close-error', { ptyId: target.id, error: String(error) }); }
}

function attachRecordTarget(pt: PreviewTerminal, terminalId: string): { dispose: () => void; id: string } | undefined {
  // Registry-backed previews already own their output tap, manifest and control poller.
  if (listPty().some((handle) => handle.pid === pt.pid && handle.kind === 'preview')) return undefined;
  const id = `webterm:${terminalId}:${pt.pid}`;
  const target: PtyControlTarget = {
    id,
    get cols() { return pt.cols; }, get rows() { return pt.rows; },
    accessMode: 'read', transitionPolicy: 'locked',
    setAccessMode(value) { return value === 'read'; },
    isAlive: () => pt.isAlive,
    canWrite: () => false,
    write: () => {},
    resize: () => {},
  };
  const unregister = registerPtyControlTarget(target);
  let off: (() => void) | undefined;
  try {
    off = pt.addRawOutputTap((chunk) => {
      try { tapPtyOutput(id, chunk); }
      catch (error) { debug.log('pty.record', 'tap-error', { ptyId: id, error: String(error) }); }
    });
    const startedAt = Date.now();
    upsertPtyManifest({ id, kind: 'webterm', cmd: 'web-terminal', ptyPid: pt.pid, startedAt, now: startedAt });
    const stopPoller = startPtyControlPoller();
    const heartbeat = setInterval(() => {
      if (!pt.isAlive) { releaseRecordTarget(pt); return; }
      touchLivePtyManifest(new Set([id]), Date.now());
    }, 15_000);
    heartbeat.unref?.();
    const unsubscribe = off;
    return { id, dispose: () => {
      clearInterval(heartbeat);
      unsubscribe();
      unregister();
      markPtyManifestClosed(id, null, Date.now());
      stopPoller();
    } };
  } catch (error) {
    off?.();
    unregister();
    debug.log('pty.record', 'webterm-target-error', { ptyId: id, error: String(error) });
    return undefined;
  }
}

/** Attach one ACP session to a shell. Re-attaching that session replaces only
 *  its output tap; the returned thunk detaches only this registration. */
export function registerPreviewTerminalForWebTap(
  pt: PreviewTerminal,
  sessionId: string,
  terminalId: string,
  handle: PreviewTapServerHandle,
  past?: ShellBefore,
): () => void {
  let entry = entries.get(pt);
  const firstRegisteredAt = entry?.firstRegisteredAt;
  if (entry && entry.terminalId !== terminalId) {
    unregisterPreviewTerminalForWebTap(pt);
    entry = undefined;
  }
  if (!pt.isAlive) releaseRecordTarget(pt);
  if (pt.isAlive && !recordTargets.has(pt) && (process.env.NODE_ENV !== 'test' || process.env.ELANOUS_STATE_DIR)) {
    const target = attachRecordTarget(pt, terminalId);
    if (target) recordTargets.set(pt, target);
  }
  if (entry?.sessions.has(sessionId)) {
    // Replace only this session's tap; keep the entry and its activity clock.
    const previous = entry.sessions.get(sessionId)!;
    previous.unsubscribe();
    entry.sessions.delete(sessionId);
  }
  // Before the session's own tap: the count is right when that tap sends.
  const printed = entry?.printed ?? countOutput(pt, past);
  const batch = batchOutput((data) => {
    if (debug.enabled) {
      debug.log('webterm.tap', 'chunk', {
        terminalId,
        bytes: data.length,
      });
    }
    void handle.terminalOutput(sessionId, terminalId, data, printed.at);
  });
  const offTap = pt.addRawOutputTap((chunk) => {
    const e = entries.get(pt);
    if (e) e.lastOutputAt = Date.now();
    batch.push(chunk);
    // els took a part of a pasted picture and the page waits for that word to send the next (TERMINAL-PICTURE-ROAD). Held back with
    // a stream's output (up to max_batch_ms), it made 5 MB take 8 s instead of 1.
    if (chunk.includes('\u001b]7717;got;')) batch.flush();
  });
  const off = (): void => { offTap(); batch.flush(); };
  // WT-S-3 — register through PaneFactory so capture engine /
  // ObserveSurface / DescribeSurface / Compare/WatchPane / Snapshot
  // tools all see the web-terminal as a first-class Pane. Best-effort:
  // factory may not be initialised in headless test contexts.
  let paneResolved = false;
  try {
    const factory = getDefaultPaneFactory();
    factory.resolveFromWebTerminal(webTerminalPaneRef(terminalId), {
      sessionId, terminalId, pty: pt,
    });
    paneResolved = true;
    if (debug.enabled) {
      debug.log('webterm.tap', 'pane.resolved', { sessionId, terminalId });
    }
  } catch (err) {
    if (debug.enabled) {
      debug.log('webterm.tap', 'pane.resolve-skip', {
        sessionId, terminalId, reason: String(err instanceof Error ? err.message : err),
      });
    }
  }
  const registeredAt = firstRegisteredAt ?? Date.now();
  if (!entry) {
    entry = {
      terminalId,
      sessions: new Map(),
      paneResolved,
      firstRegisteredAt: registeredAt,
      lastOutputAt: registeredAt,
      printed,
      typed: new Map(Object.entries(past?.typed ?? {})),
      noteTyped: past?.noteTyped,
    };
    entries.set(pt, entry);
  } else {
    entry.paneResolved ||= paneResolved;
  }
  const end = (code: number): void => { void handle.terminalExit?.(sessionId, terminalId, code).catch(() => { /* the page is gone */ }); };
  const tap = { unsubscribe: off, flush: batch.flush, end };
  entry.sessions.set(sessionId, tap);
  if (debug.enabled) {
    debug.log('webterm.tap', 'register', { sessionId, terminalId, paneResolved });
  }
  return () => {
    if (entries.get(pt)?.sessions.get(sessionId) === tap) {
      detachPreviewTerminalSession(pt, sessionId);
    }
  };
}

function detachPreviewTerminalSession(pt: PreviewTerminal, sessionId: string): void {
  const e = entries.get(pt);
  if (!e?.sessions.has(sessionId)) return;
  e.sessions.get(sessionId)!.unsubscribe();
  e.sessions.delete(sessionId);
  if (e.sessions.size === 0) {
    e.printed.off();
    if (!pt.isAlive) releaseRecordTarget(pt);
    if (e.paneResolved) {
      try { getDefaultPaneFactory().invalidate(webTerminalPaneRef(e.terminalId)); }
      catch { /* factory may have reset */ }
    }
    entries.delete(pt);
  }
  if (debug.enabled) debug.log('webterm.tap', 'unregister', {
    sessionId, terminalId: e.terminalId, paneInvalidated: e.sessions.size === 0 && e.paneResolved,
  });
}

/** Drop the entire shell (on PTY exit/destroy). A registration's returned
 *  thunk detaches only that session; the last detach invalidates its pane. */
export function unregisterPreviewTerminalForWebTap(pt: PreviewTerminal): void {
  const e = entries.get(pt);
  if (!e) { releaseRecordTarget(pt); return; }
  for (const tap of e.sessions.values()) tap.unsubscribe();
  e.printed.off();
  releaseRecordTarget(pt);
  if (e.paneResolved) {
    try { getDefaultPaneFactory().invalidate(webTerminalPaneRef(e.terminalId)); }
    catch { /* factory may have reset */ }
  }
  entries.delete(pt);
  if (debug.enabled) debug.log('webterm.tap', 'unregister', {
    terminalId: e.terminalId, paneInvalidated: e.paneResolved,
  });
}

/** The shell ended by itself: its pages get its last output, then hear of the end. A code nobody knows is -1. */
export function endPreviewTerminalForWebTap(pt: PreviewTerminal, code: number | null): void {
  const taps = [...entries.get(pt)?.sessions.values() ?? []];
  unregisterPreviewTerminalForWebTap(pt);
  for (const tap of taps) tap.end(code ?? -1);
}

/** Hand every attached session its queued output before a terminal operation. */
export function flushPreviewTerminalTaps(pt: PreviewTerminal): void {
  for (const tap of entries.get(pt)?.sessions.values() ?? []) tap.flush();
}

/** The screen as it is now, with everything the shell has printed until this call handed to the viewers first. */
export function paintPreviewTerminalNow(sessionId: string, terminalId: string): Promise<string> {
  const pt = lookupPreviewTerminal(sessionId, terminalId);
  if (!pt) return Promise.resolve('');
  flushPreviewTerminalTaps(pt);
  return pt.paintNow();
}

/** A shell that has just started: the page reads it from its first character. */
export function shellOfPreviewTerminal(pt: PreviewTerminal): { shell?: string; at?: number } {
  const shell = entries.get(pt)?.printed.shell;
  return shell ? { shell, at: 0 } : {};
}

/**
 * Where a page that attaches goes on. `readUpTo` is what it has of this shell: it gets the output after that. Without it, or
 * when that shell is gone, it gets the present screen. Output from now on follows by itself, counted from `at`.
 */
export async function attachPreviewTerminal(
  pt: PreviewTerminal,
  readUpTo: { shell: string; at: number } | null,
  /** The page can take the text that scrolled up and the screen in one piece (`screen`) instead of the bare rows. */
  whole = false,
): Promise<{ shell?: string; at?: number; missed?: string; snapshot?: string; screen?: string; offer?: string }> {
  const printed = entries.get(pt)?.printed;
  if (!printed) return { snapshot: await screenOrNothing(pt.renderNow()) };
  const { shell, at, kept } = printed;
  const text = kept.text();
  // A painted screen does not say that an els behind it takes pictures (TERMINAL-PICTURE-ROAD): its last word goes along.
  // eslint-disable-next-line no-control-regex
  const offer = /\u001b\]7717;here;[0-9a-f]{16};\d+\u0007$/.exec(text.slice(-64))?.[0];
  if (readUpTo?.shell !== shell || readUpTo.at > at) {
    const screen = whole ? screenOrNothing(pt.screenNow(kept.modesNow())) : undefined;
    return { shell, at, snapshot: await screenOrNothing(pt.renderNow()), ...(screen ? { screen: await screen } : {}), ...(offer ? { offer } : {}) };
  }
  const from = at - text.length;
  if (readUpTo.at >= from) return { shell, at, missed: text.slice(readUpTo.at - from) };
  const before = kept.before();
  return { shell, at, missed: `${before}${text}${await screenOrNothing(pt.paintNow())}${offer ?? ''}` };
}

/** Test/diagnostic — number of currently registered PreviewTerminals. */
export function getRegisteredPreviewTerminalCount(): number {
  return entries.size;
}

/** WT-A-1 — reverse lookup. Returns the registered PreviewTerminal
 *  whose (sessionId, terminalId) matches, or null. Used by the daemon
 *  ACP `terminal/input` / `terminal/resize` handlers to route incoming
 *  PWA writes to the right PTY. */
export function lookupPreviewTerminal(
  sessionId: string,
  terminalId: string,
): import('../preview/terminal.js').PreviewTerminal | null {
  for (const [pt, e] of entries) {
    if (e.sessions.has(sessionId) && e.terminalId === terminalId) return pt;
  }
  return null;
}

const WRITERS_KEPT = 32; // not-policy: a shell has a few writers at a time; the oldest one is forgotten

/**
 * A phone that lost its line cannot know whether its last letters arrived. It numbers what it types, asks at the next attach how
 * far they came, and sends the rest again. A piece that is already in the shell is not written a second time, also when the old
 * line hands it over late.
 */
export function takeTypedPiece(pt: PreviewTerminal, writer: string, n: number): boolean {
  const entry = entries.get(pt), typed = entry?.typed;
  if (!typed) return true;
  const last = typed.get(writer) ?? 0;
  if (n <= last) return false;
  typed.delete(writer);
  typed.set(writer, n);
  entry.noteTyped?.(writer, n);
  if (typed.size > WRITERS_KEPT) typed.delete(typed.keys().next().value!);
  return true;
}

export function typedUpTo(pt: PreviewTerminal, writer: string): number { return entries.get(pt)?.typed.get(writer) ?? 0; }

/** Return each shell registered under this ID, with its attached session IDs. */
export function findPreviewTerminalsById(terminalId: string): Array<{ pt: PreviewTerminal; sessionIds: string[] }> {
  return Array.from(entries, ([pt, e]) => ({ pt, e }))
    .filter(({ e }) => e.terminalId === terminalId)
    .map(({ pt, e }) => ({ pt, sessionIds: [...e.sessions.keys()] }));
}

/** WT-S-2 — public-facing list entry shape returned by the
 *  `terminal/list` ACP ext method. Kept narrow on purpose: pid + dims +
 *  alive flag are the only fields the PWA TabsBar needs to render
 *  per-terminal status. Add fields conservatively (each becomes part of
 *  the wire contract). */
export interface PreviewTerminalListEntry {
  /** A registered ACP session (first attached for the shell-wide listing). */
  sessionId: string;
  terminalId: string;
  pid: number;
  cols: number;
  rows: number;
  isAlive: boolean;
  /** 최초 등록 시각(epoch ms). 재등록 중에도 유지되는 터미널 시작 시각. */
  firstRegisteredAt: number;
  /** P4 — 마지막 PTY 출력 시각(epoch ms). 탭 "최근 활동" 표면용. */
  lastOutputAt: number;
}

function toPreviewTerminalListEntry(
  pt: PreviewTerminal,
  entry: Entry,
  sessionId: string,
): PreviewTerminalListEntry {
  return {
    sessionId,
    terminalId: entry.terminalId,
    pid: pt.pid,
    cols: pt.cols,
    rows: pt.rows,
    isAlive: pt.isAlive,
    firstRegisteredAt: entry.firstRegisteredAt,
    lastOutputAt: entry.lastOutputAt,
  };
}

/** Enumerate each registered shell once in the global registry. */
export function listAllPreviewTerminals(): PreviewTerminalListEntry[] {
  return Array.from(entries, ([pt, entry]) => {
    const sessionId = entry.sessions.keys().next().value;
    return sessionId === undefined ? null : toPreviewTerminalListEntry(pt, entry, sessionId);
  }).filter((entry): entry is PreviewTerminalListEntry => entry !== null);
}

/** WT-S-2 — enumerate active terminals for `sessionId`. Used by the
 *  daemon `terminal/list` extMethod handler. Linear scan over the
 *  global registry — fine for the expected ≤10 terminals per session;
 *  if that scales out, partition `entries` by sessionId here without
 *  touching the call sites. */
export function listPreviewTerminals(sessionId: string): PreviewTerminalListEntry[] {
  return Array.from(entries, ([pt, entry]) => entry.sessions.has(sessionId)
    ? toPreviewTerminalListEntry(pt, entry, sessionId) : null)
    .filter((entry): entry is PreviewTerminalListEntry => entry !== null);
}

/** Test-only — wipe all entries. Production callers should use
 *  `unregisterPreviewTerminalForWebTap` per terminal. */
export function __resetPreviewTapRegistry(): void {
  for (const e of entries.values()) { e.printed.off(); for (const tap of e.sessions.values()) tap.unsubscribe(); }
  for (const pt of recordTargets.keys()) releaseRecordTarget(pt);
  entries.clear();
}
