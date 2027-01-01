// `eln loop view <agent|address>` — LOOP-AGENT-SPACE (대표 11-30 08:2x): one loop agent's live view (its els tab · `els loop open`).
// Collection = loop-view.ts collectLoopView · screen = tui/widgets/scenes/loop-agent-view.ts · terminal loop = tui/board-terminal.ts
// (the Release Board's). The age timer paints cached data. Agent files and recipient bells trigger collection.
// LOOP-TAB-TALK (대표 12-01 09:5x): the live tab is also a conversation — a «대화» section (the thread with the agent) and an input
// line; Enter sends the person's line through the agent's own doors (loop-tab-talk.ts sayToLoopAgent · the speaker proof is
// tabSpeakerVerdict) and the agent's reply joins the thread on its next tick. `--once` / `--json` stay read-only.
import { watchIdleCpu } from '../../loops/tick-load.js';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALL_SEAT_BELL, seatBellDir, seatBellFile } from '../../msg/seat-bell.js';
import { canonicalMessageAddress } from '../../msg/msg-store.js';
import { agentHome } from '../memory.js';
import type { Command } from 'commander';
import { LOOP_VIEW_VISIBILITY_DIR, loopViewVisibility } from '../../els/loop-view-visibility.js';
import { cardsRoot } from '../card.js';
import { liveStateRoot } from '../live.js';
import { ageLoopView, collectLoopView, loadLoopViewPolicy, resolveLoopTarget, storeMailPort, type LoopMailPort, type LoopViewPolicy, type LoopViewSnapshot } from './loop-view.js';
import { formatKstStamp, historyFrame, organHeader, renderLoopAgentView, renderLoopAgentViewNoData, SPLIT_DEFAULT, SPLIT_MAX, SPLIT_MIN, type LoopHistoryView } from '../../tui/widgets/scenes/loop-agent-view.js';
import { historyEntries, historyKey, historyScaleLine, initialHistoryScroll, type HistoryDump, type HistoryScroll } from './loop-history.js';
import type { BoardTerminalOptions, BoardTerminalSession } from '../../tui/board-terminal.js';
import type { OrgMap } from '../../org/org-map.js';
import type { LoopTalkView } from '../../tui/widgets/scenes/loop-agent-view.js';
import type { ThreadRow } from './loop-tab-talk.js';
import type { OrganViewDecl, OrganViewSnapshot } from './organ-view.js';
import { expectedReply, quickAnswer, quickCommandOf, type LocalAnswer } from './loop-quick.js';

/** Quick-command answers a tab keeps (newest). */
const LOCAL_ANSWERS_KEPT = 8; // not-policy: a screen bound

/** OP-ELAN-VIEW — the organ tab's status bar (members alive · captain's last tick · newest fact). */
export function organBar(o: OrganViewSnapshot): string {
  const cap = o.members.find(m => m.ref === `resident:${o.captain.agent}`);
  const alive = o.members.filter(m => m.state === 'alive').length;
  return `기관 ${o.id.toUpperCase()} · 멤버 ${alive}/${o.members.length} · 캡틴 ${o.captain.label} 마지막 틱 ${cap?.ageMin === null || cap === undefined ? '—' : `${cap.ageMin}분 전`} · 사실 ${o.entries.length}`;
}

/** LOOP-TAB-TALK — what a talking tab needs: the thread and one send (the speaker proof ⊕ the doors · `at` = when Enter came). */
export interface LoopTalkPort {
  thread(): readonly ThreadRow[] | null;
  speak(text: string, at: number): Promise<{ ok: boolean; line: string }>;
  readonly now?: () => number;
}

export interface LoopViewSessionInput {
  readonly target: string; readonly cardsRoot: string; readonly stateRoot: string; readonly policy: LoopViewPolicy;
  readonly mail: LoopMailPort | null; readonly msgPath?: string; readonly org?: OrgMap; readonly now?: () => Date;
  /** Present = the tab takes a line (the live TTY view) · absent = read-only (`--once` · sims of the read view). */
  readonly talk?: LoopTalkPort;
  /**
   * LOOP-VIEW-HISTORY — present = the tab shows one scrolling history (the `eln loop dump` collector's facts for this agent) instead
   * of the fixed sections. `load` is the dump collector (runLoopDump · no second collector); `timeZone` only for sims.
   */
  readonly history?: { key?(agentId: string): string; load(): Promise<HistoryDump | null>; readonly timeZone?: string };
  /**
   * OP-ELAN-VIEW — present = an organ tab: `target` is the organ's captain (the talk panel's address) and the header card ⊕ the
   * history are the organ's (organ-view.ts collectOrganView · members' ledgers merged) instead of the captain's own.
   */
  readonly organ?: { collect(now: Date): OrganViewSnapshot };
}

const CTRL_O = '\u000f';
const CTRL_LEFT = '\u001b[1;5D';
const CTRL_RIGHT = '\u001b[1;5C';
const SHIFT_ENTER: ReadonlySet<string> = new Set(['\u001b[13;2u', '\u001b[27;2;13~', '\u001b\r', '\u001b\n']);
const PASTE_MARK = /\u001b\[20[01]~/gu;
// eslint-disable-next-line no-control-regex
const ESC_SEQ = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|O.|.)/gu;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/gu;

/** One view session: the newest snapshot (or why there is none) and one frame per paint. Exported for the sims. */
export function loopViewSession(i: LoopViewSessionInput): BoardTerminalSession & { snapshot(): LoopViewSnapshot | null; organ(): OrganViewSnapshot | null; error(): string | null; talk(): (LoopTalkView & { sending: boolean }) | null; settled(): Promise<void>; historyReady(): Promise<void> } {
  let snap: LoopViewSnapshot | null = null;
  let organSnap: OrganViewSnapshot | null = null;
  let organErr: string | null = null;
  let local: readonly LocalAnswer[] = [];
  let err: string | null = null;
  let thread: readonly ThreadRow[] | null = null;
  let draft = '';
  let note: string | null = null;
  let sending: Promise<void> | null = null;
  let repaint: () => void = () => {};
  // LOOP-VIEW-HISTORY: the newest dump (one load at a time · a finished load repaints — its refresh does not start another)
  let dump: HistoryDump | null = null;
  let historyNote: string | null = null;
  let loading: Promise<void> | null = null;
  let wantedHistoryKey: string | undefined;
  let loadedHistoryKey: string | undefined;
  let scroll: HistoryScroll = initialHistoryScroll;
  // ELAN-VIEW-UX-1209: ctrl+o folds/unfolds the detail lines · ctrl+←/→ moves the talk panel's share of the width
  let expanded = false;
  let split = SPLIT_DEFAULT;
  let layout = { rows: 1, total: 0, keys: [] as string[] };
  const loadHistory = (): Promise<void> => {
    if (!i.history) return Promise.resolve();
    if (loading) return loading;
    const key = wantedHistoryKey;
    if (key !== undefined && key === loadedHistoryKey) return Promise.resolve();
    loading = i.history.load()
      .then(d => { loadedHistoryKey = key; dump = d; historyNote = d ? null : '이 에이전트의 덤프가 없음'; }, (e: unknown) => { historyNote = `히스토리를 읽지 못함(${e instanceof Error ? e.message : String(e)})`; })
      .finally(() => {
        loading = null;
        if (key !== wantedHistoryKey) void loadHistory();
        repaint();
      });
    return loading;
  };
  const historyView = (): LoopHistoryView | undefined => {
    if (i.organ) return { entries: organSnap ? organSnap.entries : null, scroll, scale: null, note: organErr ?? '읽는 중', letters: !i.talk, expanded, split };
    if (!i.history) return undefined;
    const entries = dump && snap ? historyEntries(dump, snap.address, i.talk ? thread : null, i.history.timeZone) : null;
    return { entries, scroll, scale: historyScaleLine(dump), note: historyNote ?? '읽는 중', letters: !i.talk, expanded, split };
  };
  const submit = (): void => {
    if (!i.talk || sending) return;
    const text = draft;
    if (!text.trim()) return;
    const at = i.talk.now?.() ?? Date.now();
    // OP-ELAN-VIEW-FU (crown 12-09 14:3x): a quick command is answered here at once from the tab's own facts — never mailed
    const cmd = quickCommandOf(text);
    if (cmd) {
      if (!snap) { note = '✕ 아직 읽는 중 — 잠시 뒤 다시'; return; }
      const entries = organSnap ? organSnap.entries : dump ? historyEntries(dump, snap.address, thread, i.history?.timeZone) : null;
      local = [...local, { at: new Date(at).toISOString(), cmd, body: quickAnswer(cmd, ageLoopView(snap, new Date(at)), organSnap, entries, new Date(at)) }].slice(-LOCAL_ANSWERS_KEPT);
      draft = ''; note = `✓ ${cmd} 로컬 계산 (우편 아님)`;
      return;
    }
    note = '보내는 중…';
    sending = i.talk.speak(text, at)
      .then(r => {
        // a plain sentence: the wake signal went out now · say when the answer is likely (its recent reply gaps · else one cadence)
        const eta = r.ok && snap ? expectedReply(thread, snap.cadenceMin, new Date(at)) : null;
        note = eta ? `${r.line} · 예상 답 ~${formatKstStamp(eta.at.toISOString()).slice(6)} (${eta.why})` : r.line;
        if (r.ok) draft = '';
      }, (e: unknown) => { note = `✕ 보내지 못함(${e instanceof Error ? e.message : String(e)})`; })
      .finally(() => { sending = null; refresh(); repaint(); });
  };
  /** One chunk of keys into the input line. Returns true to quit. */
  const typeKeys = (data: string): boolean => {
    if (data === '\u0003') return true;
    if (data === '\u001b') { if (!draft) return true; draft = ''; note = null; return false; }
    if (data === '\u0012') { refresh(); return false; }
    if (data === '\u007f' || data === '\b') { draft = Array.from(draft).slice(0, -1).join(''); return false; }
    // Shift+Enter (kitty CSI-u · xterm modifyOtherKeys) or Alt+Enter = a new row in the draft, not a send
    if (SHIFT_ENTER.has(data)) { draft += '\n'; return false; }
    const enter = /[\r\n]$/u.test(data);
    // a paste may carry newlines inside — they become spaces · only a chunk that ENDS with Enter sends
    const text = data.replace(PASTE_MARK, '').replace(ESC_SEQ, '').replace(/[\r\n]+$/u, '').replace(/[\r\n]+/gu, ' ').replace(CONTROL, '');
    draft += text;
    if (enter) submit();
    return false;
  };
  const refresh = (): void => {
    try {
      snap = collectLoopView({ cardsRoot: i.cardsRoot, stateRoot: i.stateRoot, target: i.target, now: i.now?.() ?? new Date(), policy: i.policy, mail: i.mail,
        ...(i.org ? { org: i.org } : {}), ...(i.msgPath ? { msgPath: i.msgPath } : {}) });
      err = null;
    } catch (e) { err = e instanceof Error ? e.message : String(e); }
    if (i.organ) { try { organSnap = i.organ.collect(i.now?.() ?? new Date()); organErr = null; } catch (e) { organErr = `기관을 읽지 못함(${e instanceof Error ? e.message : String(e)})`; } }
    if (i.talk) { try { thread = i.talk.thread(); } catch { thread = null; } }
    if (snap && i.history?.key) wantedHistoryKey = i.history.key(snap.id);
    void loadHistory();
  };
  const talkView = (): LoopTalkView | undefined => (i.talk ? { thread, draft, note, local, ...(organSnap?.talkPeers.length ? { peers: organSnap.talkPeers } : {}) } : undefined);
  return {
    refresh,
    frame: (w, h) => {
      if (!snap) return renderLoopAgentViewNoData(i.target, err ?? '읽는 중', w, h);
      const aged = ageLoopView(snap, i.now?.() ?? new Date());
      const hv = historyView();
      if (!hv) return renderLoopAgentView(aged, w, h, talkView());
      const o = organSnap;
      const f = historyFrame(aged, w, h, hv, talkView(), o ? { head: (lw) => organHeader(o, lw), bar: organBar(o) } : undefined);
      layout = { rows: f.rows, total: f.total, keys: f.keys };
      return f.lines;
    },
    key: (data) => {
      if (data === CTRL_O) { expanded = !expanded; return false; }
      if (data === CTRL_LEFT || data === CTRL_RIGHT) { split = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, split + (data === CTRL_RIGHT ? -0.05 : 0.05))); return false; }
      // LOOP-VIEW-HISTORY: scroll keys move the history (letters too when there is no input line); everything else as before
      if (i.history || i.organ) { const next = historyKey(scroll, data, layout.total, layout.rows, layout.keys, !i.talk); if (next) { scroll = next; return false; }
        // other mouse reports (a click) are not typing
        if (/^(?:\u001b\[<\d+;\d+;\d+[Mm])+$/u.test(data)) return false; }
      if (i.talk) return typeKeys(data);
      if (data === 'q' || data === '\u0003' || data === '\u001b') return true; if (data === 'r') refresh(); return false;
    },
    onRepaint: (fn) => { repaint = fn; },
    snapshot: () => snap,
    organ: () => organSnap,
    error: () => err ?? organErr,
    talk: () => (i.talk ? { thread, draft, note, local, sending: sending !== null } : null),
    settled: () => sending ?? Promise.resolve(),
    historyReady: () => loading ?? Promise.resolve(),
  };
}

/** Watch directories so that atomic replacement of an input does not strand a file watcher on an old inode. */
export function loopViewBoardOptions(policy: LoopViewPolicy, home: () => string, msgPath: string, addresses: readonly string[]): BoardTerminalOptions {
  const inbox = seatBellDir(msgPath);
  const bells = new Set([...addresses.map(canonicalMessageAddress), ALL_SEAT_BELL].map(seatBellFile));
  return {
    tickMs: Math.max(10_000, policy.ageRedrawSec * 1000),
    debounceMs: Math.max(2000, policy.debounceMs),
    paintOnlyTick: true,
    paintOnlyRepaint: true,
    watch: () => {
      const agent = home();
      return [agent, dirname(agent), join(agent, 'journal'), join(agent, 'v3'), join(agent, 'knowhow'), inbox, dirname(inbox)];
    },
    acceptWatchEvent: (path, name) => {
      if (path === inbox) return name !== null && bells.has(name);
      if (path === dirname(inbox) && name === 'inbox') return true;
      const agent = home();
      if (path === dirname(agent)) return name !== null && join(path, name) === agent;
      if (path === join(agent, 'journal')) return name !== null && /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name);
      if (path === join(agent, 'v3')) return name === 'state.json';
      return (path === agent || path === join(agent, 'knowhow')) && !name?.endsWith('.tmp');
    },
  };
}

/**
 * ELAN-VIEW-UX-1209 — terminal texture for the view (대표 «질감은 터미널 근사»): KPI chips on a coloured background (brackets become
 * spaces · width unchanged) · the liveness badge reversed · ✕ red · ⚠ / ↻ yellow · the answer's conclusion (▍) bold · ✉ cards dim.
 */
export function colorizeLoopView(l: string): string {
  return l
    .replace(/\[(✕ [^\]]*)\]/gu, (_m, t: string) => `\x1b[41;97m ${t} \x1b[0m`)
    .replace(/\[(✓ \d+)\]/gu, (_m, t: string) => `\x1b[42;30m ${t} \x1b[0m`)
    .replace(/\[(● 살아 있음)\]/u, (_m, t: string) => `\x1b[7;32m ${t} \x1b[0m`)
    .replace(/\[((?:✕ 멈춤|○ 틱 없음|○ 꺼짐))\]/u, (_m, t: string) => `\x1b[7;31m ${t} \x1b[0m`)
    .replace(/^●/u, '\x1b[32m●\x1b[39m')
    .replace(/(?<=^ {2})⚠ [^│]*|(?<=^ {2}(?:\d\d:\d\d )?)(?:↻|⏸) [^│]*/u, m => `\x1b[33m${m}\x1b[39m`)
    .replace(/(?<=^ {2})✕ [^│]*|^ {8}✕ [^│]*/u, m => `\x1b[31m${m}\x1b[39m`)
    .replace(/▍ [^│]*$/u, m => `\x1b[1m${m}\x1b[22m`)
    .replace(/▲ 고정 [^│]*$/u, m => `\x1b[33;1m${m}\x1b[0m`)
    .replace(/\[아직 착지 전 · [^\]]*\]/gu, m => `\x1b[2m${m}\x1b[22m`);
}

export function loopHistoryKey(home: string, journals: readonly string[]): string {
  const inputs = ['state.json', 'cases.jsonl', 'speak.jsonl', 'last-tick.json', 'last-scale.json', 'v3/state.json'].map(file => join(home, file));
  return JSON.stringify([...inputs, ...journals].map(path => {
    try {
      const st = statSync(path);
      return [path, st.mtimeMs, st.size];
    } catch { return [path]; }
  }));
}

export function registerViewCommand(loop: Command): void {
  loop.command('view <agent>').description('Live view of one loop agent (id · mail address · old address): status · liveness (stalled after N cadences) · KPI · recent actions · unread to it · sent by it · lessons — its els tab (`els loop open <agent>`) · read-only')
    .option('--once', 'Print one screen and exit (also when stdout is not a terminal)').option('--json', 'Print the snapshot as JSON')
    .option('--width <n>').option('--height <n>').option('--state-root <dir>', 'State root (default the instance state root)')
    .action(async (target: string, o: { once?: boolean; json?: boolean; width?: string; height?: string; stateRoot?: string }) => {
      let close = (): void => {};
      // OP-ELAN-VIEW: an organ (OP · op-organ) is not one loop agent — its own tab (organ-view.ts · graphs/policies/organ-view.yaml)
      const { findOrganView, loadOrganViewPolicy } = await import('./organ-view.js');
      let organ: OrganViewDecl | null = null;
      try { organ = findOrganView(loadOrganViewPolicy(), target); } catch (e) { console.error(`loop view: organ-view policy refused — ${e instanceof Error ? e.message : String(e)}`); }
      if (organ) { await runOrganView(organ, o); return; }
      try {
        const policy = loadLoopViewPolicy();
        const { defaultMsgStorePath } = await import('../../msg/msg-path.js');
        const { openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
        const { loadOrgMap } = await import('../../org/org-map.js');
        const msgPath = defaultMsgStorePath();
        let mail: LoopMailPort | null = null;
        try { const store = openMsgStoreReadOnly(msgPath); close = () => { try { store.close(); } catch { /* closed */ } }; mail = storeMailPort(store); } catch { /* «모름» in the view */ }
        const stateRoot = o.stateRoot ?? liveStateRoot();
        const out = process.stdout;
        const live = !o.json && !o.once && out.isTTY === true;
        const talk = live ? await liveTalkPort({ target, stateRoot, msgPath, policy }) : undefined;
        if (talk) { const prev = close; close = () => { prev(); talk.close(); }; }
        // LOOP-VIEW-HISTORY: the history is the `eln loop dump` collector's (this agent · this host · no file written · no log query)
        const { runLoopDump } = await import('./loop-dump-cli.js');
        const { journalFilesFor, loadLoopDumpPolicy } = await import('./loop-dump.js');
        const sinceMs = live ? loadLoopDumpPolicy().sinceDefaultMin * 60_000 : 0;
        const history = o.json ? undefined : {
          key: live ? (id: string) => {
            const home = agentHome(stateRoot, id);
            const now = Date.now();
            let journals: string[] = [];
            try { journals = journalFilesFor(join(home, 'journal'), now - sinceMs, now); } catch { /* retry on the next event */ }
            return loopHistoryKey(home, journals);
          } : undefined,
          load: async () => (await runLoopDump({ agent: target, write: false, logs: false, seats: false, stateRoot, msgPath })).loops[0] ?? null,
        };
        const org = loadOrgMap().org;
        const session = loopViewSession({ target, cardsRoot: cardsRoot(), stateRoot, policy, mail, msgPath, org, ...(talk ? { talk: talk.port } : {}), ...(history ? { history } : {}) });
        const width = o.width ? Number(o.width) : undefined; const height = o.height ? Number(o.height) : undefined;
        if (!live) { session.refresh(); await session.historyReady(); }
        if (o.json) { const s = session.snapshot(); if (!s) throw new Error(session.error() ?? 'no snapshot'); console.log(JSON.stringify(s)); return; }
        if (o.once || !out.isTTY) {
          if (!session.snapshot()) { console.error(`loop view: ${session.error() ?? 'no snapshot'}`); process.exitCode = 1; return; }
          out.write(`${session.frame(width ?? out.columns ?? 120, height ?? out.rows ?? 40).join('\n')}\n`);
          return;
        }
        const { runBoardTerminal } = await import('../../tui/board-terminal.js');
        const { decl } = resolveLoopTarget(cardsRoot(), target, org);
        const visibilityDir = process.env[LOOP_VIEW_VISIBILITY_DIR];
        if (visibilityDir) close = watchView(stateRoot, visibilityDir, close);
        await runBoardTerminal(session, {
          ...loopViewBoardOptions(policy, () => agentHome(stateRoot, decl.id), msgPath, [decl.address, ...(decl.voices ?? [])]),
          ...(width ? { width } : {}), ...(height ? { height } : {}), mouse: true,
          ...(visibilityDir ? { visibility: loopViewVisibility(visibilityDir) } : {}),
          colorize: colorizeLoopView });
      } catch (e) { console.error(`loop view: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { close(); }
    });
}

/**
 * LOOP-TAB-TALK — the production talk port: the thread from the msg ledger (read-only handle), the speaker proof (the els server's
 * key clocks for this pane · or the person's own terminal outside els) and the doors (one writable store open per line · the OP
 * bus · the agent's wake.signal).
 */
async function liveTalkPort(a: { target: string; stateRoot: string; msgPath: string; policy: LoopViewPolicy }): Promise<{ port: LoopTalkPort; close(): void } | undefined> {
  const { loadOrgMap } = await import('../../org/org-map.js');
  const talk = await import('./loop-tab-talk.js');
  const { openMsgStore, openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
  let decl: import('../../kit/supervisor-index/owners.js').AgentDecl;
  try { decl = resolveLoopTarget(cardsRoot(), a.target, loadOrgMap().org).decl; } catch { return undefined; }
  const addresses = [...new Set([decl.address, ...(decl.voices ?? [])])];
  let reader: import('../../msg/msg-store.js').MsgStore | null = null;
  try { reader = openMsgStoreReadOnly(a.msgPath); } catch { reader = null; }
  const env = process.env;
  const port: LoopTalkPort = {
    thread: () => (reader ? talk.threadRows(reader, addresses, Math.max(4, a.policy.mailRows * 2)) : null),
    speak: async (text, at) => {
      const pane = (env.ELANOUS_ELS_PANE ?? '').trim() || null;
      let keys: import('./loop-tab-talk.js').SpeakerProbe['keys'] = null;
      let ownerTerminal = false;
      const { elsSocketPath } = await import('../../els/server.js');
      if (pane) {
        const { requestEls } = await import('../../els/client.js');
        const r = await requestEls((env.ELANOUS_ELS_SOCKET ?? '').trim() || elsSocketPath(), { op: 'status', pane }, 3_000);
        keys = r.exitCode === 0 ? talk.keysFromStatus(r.message) : null;
      } else {
        const { humanOwnerToken } = await import('../../els/human-terminal-auth.js');
        ownerTerminal = !!humanOwnerToken({ env, socketPath: elsSocketPath(), isTerminal: process.stdin.isTTY === true && process.stdout.isTTY === true });
      }
      const v = talk.tabSpeakerVerdict({ pane, keys, ownerTerminal, now: at });
      if (!v.ok) return { ok: false, line: v.line };
      let store: import('../../msg/msg-store.js').MsgStore;
      try { store = openMsgStore(a.msgPath); } catch (e) { return { ok: false, line: `✕ 우편 원장을 열지 못했다(${e instanceof Error ? e.message : String(e)})` }; }
      try {
        const { busPost } = await import('../../op-context-bus/bus.js');
        const { recordCeoRequestMemory } = await import('../../op-context-bus/seat-turn.js');
        const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
        const r = talk.sayToLoopAgent({ store, stateRoot: a.stateRoot, agentId: decl.id, address: decl.address, speaker: v.speaker, text, now: new Date(),
          bus: (input) => {
            const posted = busPost(elanousStateRoot(), input);
            if (posted.kind === 'posted') { try { recordCeoRequestMemory(posted.entry); } catch { /* recall is fail-open */ } return posted.entry.id; }
            return posted.id;
          } });
        return { ok: r.ok, line: r.line };
      } finally { try { store.close(); } catch { /* closed */ } }
    },
  };
  return { port, close: () => { try { reader?.close(); } catch { /* closed */ } } };
}

/** OP-ELAN-VIEW — `eln loop view OP`: the organ tab (the captain's talk panel ⊕ the organ's header and merged timeline). */
async function runOrganView(decl: OrganViewDecl, o: { once?: boolean; json?: boolean; width?: string; height?: string; stateRoot?: string }): Promise<void> {
  let close = (): void => {};
  try {
    const { collectOrganView } = await import('./organ-view.js');
    const { resolve: resolvePath } = await import('node:path');
    const policy = loadLoopViewPolicy();
    const { defaultMsgStorePath } = await import('../../msg/msg-path.js');
    const { openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
    const { loadOrgMap } = await import('../../org/org-map.js');
    const msgPath = defaultMsgStorePath();
    let mail: LoopMailPort | null = null;
    try { const store = openMsgStoreReadOnly(msgPath); close = () => { try { store.close(); } catch { /* closed */ } }; mail = storeMailPort(store); } catch { /* «모름» */ }
    const stateRoot = o.stateRoot ?? liveStateRoot();
    const repo = resolvePath(import.meta.dir, '../../..');
    const org = loadOrgMap().org;
    const { decl: captain } = resolveLoopTarget(cardsRoot(), decl.captain, org);
    const out = process.stdout;
    const live = !o.json && !o.once && out.isTTY === true;
    const talk = live ? await liveTalkPort({ target: decl.captain, stateRoot, msgPath, policy }) : undefined;
    if (talk) { const prev = close; close = () => { prev(); talk.close(); }; }
    const unread = mail ? (addresses: readonly string[]) => mail!.unread(addresses, 0)?.count ?? null : null;
    let watchDirs: readonly string[] = [];
    const session = loopViewSession({ target: decl.captain, cardsRoot: cardsRoot(), stateRoot, policy, mail, msgPath, org, ...(talk ? { talk: talk.port } : {}),
      organ: { collect: (now) => { const s = collectOrganView({ repo, stateRoot, now, decl, unread, unreadAddresses: [decl.id.toUpperCase()] }); watchDirs = s.watch; return s; } } });
    const width = o.width ? Number(o.width) : undefined; const height = o.height ? Number(o.height) : undefined;
    if (!live) session.refresh();
    if (o.json) { const s = session.organ(); if (!s) throw new Error(session.error() ?? 'no snapshot'); console.log(JSON.stringify({ organ: s, captain: session.snapshot() })); return; }
    if (o.once || !out.isTTY) {
      if (!session.snapshot() || !session.organ()) { console.error(`loop view: ${session.error() ?? 'no snapshot'}`); process.exitCode = 1; return; }
      out.write(`${session.frame(width ?? out.columns ?? 120, height ?? out.rows ?? 40).join('\n')}\n`);
      return;
    }
    session.refresh();
    const { runBoardTerminal } = await import('../../tui/board-terminal.js');
    const base = loopViewBoardOptions(policy, () => agentHome(stateRoot, captain.id), msgPath, [captain.address, ...(captain.voices ?? [])]);
    const visibilityDir = process.env[LOOP_VIEW_VISIBILITY_DIR];
    if (visibilityDir) close = watchView(stateRoot, visibilityDir, close);
    await runBoardTerminal(session, {
      ...base,
      // the members' ledger dirs redraw the organ tab too (a member's row · a doctor episode)
      watch: () => [...new Set([...(base.watch?.() ?? []), ...watchDirs])],
      acceptWatchEvent: (path, name) => (base.acceptWatchEvent?.(path, name) ?? false) || (watchDirs.includes(path) && !!name && /\.jsonl?$/u.test(name)),
      ...(width ? { width } : {}), ...(height ? { height } : {}), mouse: true,
      ...(visibilityDir ? { visibility: loopViewVisibility(visibilityDir) } : {}),
      colorize: colorizeLoopView });
  } catch (e) { console.error(`loop view: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { close(); }
}

/** Is somebody looking at this pane? undefined = its server does not tell, so it draws as if somebody always did. */
export function screenVisibility(): BoardTerminalOptions['visibility'] {
  const dir = process.env[LOOP_VIEW_VISIBILITY_DIR];
  return dir ? loopViewVisibility(dir) : undefined;
}

function watchView(root: string, dir: string, close: () => void) {
  let attached = true;
  const unsubscribe = loopViewVisibility(dir).subscribe(visible => { attached = visible; });
  const stop = watchIdleCpu('loop view', root, () => attached);
  return () => { stop(); unsubscribe(); close(); };
}
