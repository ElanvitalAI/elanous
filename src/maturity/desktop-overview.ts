// DESKTOP-OVERVIEW-GRID · DESKTOP-NEEDS-YOU-STRIP (0.4.5 P0 · 대표 12-04 08:13 «기본 터미널을 한 번에 보고 오케스트레이션» ·
// 10:14 · 10:15 · 내부 문서 `DESKTOP-SHELL-REDESIGN` §4c) — the rules of the desktop's first screen. Pure: no Node, no
// React. The daemon (src/nexus/api/desktop-overview-route.ts) classifies each pane with these words; the page
// (apps/pwa/src/components/overview/DesktopOverview.tsx) groups and orders them. Numbers = graphs/policies/desktop-overview.yaml.
//
// Where a pane's state comes from, first match wins:
//   1. events — an Elanous pane reports its own seat state over the agent-event wire (src/agent-events/protocol.ts:
//      WAITING_APPROVAL · WAITING_REPLY · BLOCKED · STALLED · WORKING · IDLE · EXITED). No screen is read for it.
//   2. screen — any other CLI (Claude Code · Codex · Antigravity · a shell): the product's pane reading (src/els/pane-status.ts
//      — working row · approval screens · ✋ · a question) plus the repeated-block loop check (src/acp/hand-loop-detect.ts).
//      This is the fallback and says so (`source: 'screen'`).

export type PaneState = 'needs-approval' | 'asks-update' | 'needs-reply' | 'error-loop' | 'running' | 'idle' | 'done';
export const PANE_STATES: readonly PaneState[] = ['needs-approval', 'asks-update', 'needs-reply', 'error-loop', 'running', 'idle', 'done'];
export type PaneStateSource = 'events' | 'screen';

/** The words a person reads for each state (English product text). */
export const PANE_STATE_LABEL: Readonly<Record<PaneState, string>> = {
  'needs-approval': 'Waiting for approval',
  'asks-update': 'Asks about its update',
  'needs-reply': 'Waiting for you',
  'error-loop': 'Stuck in a loop',
  running: 'Running',
  idle: 'Idle',
  done: 'Done',
};

/** The four status-dot tokens (DESKTOP-STATUS-VOCAB) each state paints. */
export const PANE_STATE_DOT: Readonly<Record<PaneState, 'need' | 'running' | 'ok' | 'idle'>> = {
  'needs-approval': 'need', 'asks-update': 'need', 'needs-reply': 'need', 'error-loop': 'need', running: 'running', idle: 'idle', done: 'ok',
};

export interface DesktopOverviewPolicy {
  readonly panes: { readonly tailLines: number; readonly readLines: number; readonly eventFreshMs: number; readonly childrenKept: number };
  readonly page: { readonly refreshMs: number; readonly chatsPerProject: number };
  readonly strip: { readonly order: readonly PaneState[] };
  readonly picker: {
    readonly lowPercent: number;
    readonly launchers: readonly OverviewLauncher[];
  };
  readonly firstScreen: { readonly recentMs: number; readonly perProject: number; readonly maxCards: number; readonly askDefault: string };
}

export interface OverviewLauncher {
  readonly id: string; readonly label: string; readonly command: string; readonly providers: readonly string[];
  /** Words after the command that continue the CLI's last session in the folder ('' = cannot). */
  readonly resume: string;
  /** The CLI takes a first prompt as its argument. */
  readonly promptArg: boolean;
}

const fail = (field: string, why: string): never => { throw new Error(`desktop-overview policy: ${field} ${why}`); };
const map = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const posInt = (value: unknown, field: string): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail(field, 'must be a positive integer');
const word = (value: unknown, field: string): string => typeof value === 'string' && value.trim() !== '' ? value : fail(field, 'must be a non-empty string');

/** The pack as a bundler or `yaml.parse` hands it over (already an object). */
export function parseDesktopOverviewPolicy(raw: unknown): DesktopOverviewPolicy {
  const doc = map(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const panes = map(doc.panes, 'panes');
  const page = map(doc.page, 'page');
  const strip = map(doc.strip, 'strip');
  const picker = map(doc.picker, 'picker');
  if (!Array.isArray(strip.order) || strip.order.length === 0) fail('strip.order', 'must be a list');
  const order = (strip.order as unknown[]).map((value, i) => PANE_STATES.includes(value as PaneState) ? value as PaneState : fail(`strip.order[${i}]`, `must be one of ${PANE_STATES.join(', ')}`));
  const low = picker.low_percent;
  if (typeof low !== 'number' || !(low >= 0 && low <= 100)) fail('picker.low_percent', 'must be 0..100');
  if (!Array.isArray(picker.launchers) || picker.launchers.length === 0) fail('picker.launchers', 'must be a list');
  const launchers = (picker.launchers as unknown[]).map((value, i) => {
    const row = map(value, `picker.launchers[${i}]`);
    const providers = row.providers;
    if (!Array.isArray(providers) || providers.some((p) => typeof p !== 'string')) fail(`picker.launchers[${i}].providers`, 'must be a list of names');
    if (row.body !== undefined && (row.body !== 'agy' || row.id !== row.body || row.command !== undefined)) {
      fail(`picker.launchers[${i}].body`, 'must be agy, match the launcher id, and replace command');
    }
    const command = row.body ?? row.command;
    if (typeof command !== 'string') fail(`picker.launchers[${i}].command`, 'must be a string (empty = a plain shell)');
    const resume: unknown = row.resume === undefined ? '' : row.resume;
    if (typeof resume !== 'string' || !/^[\w .=-]*$/.test(resume)) return fail(`picker.launchers[${i}].resume`, 'must be plain words (letters, digits, - . =)');
    if (row.prompt_arg !== undefined && typeof row.prompt_arg !== 'boolean') fail(`picker.launchers[${i}].prompt_arg`, 'must be true or false');
    return {
      id: word(row.id, `picker.launchers[${i}].id`), label: word(row.label, `picker.launchers[${i}].label`), command: command as string, providers: providers as string[],
      resume: resume.trim(), promptArg: row.prompt_arg === true,
    };
  });
  if (launchers[0]?.id !== 'eln') fail('picker.launchers[0]', 'must be Elanous (eln) — it is always the first recommendation');
  if (new Set(launchers.map((l) => l.id)).size !== launchers.length) fail('picker.launchers', 'ids must be unique');
  return {
    panes: { tailLines: posInt(panes.tail_lines, 'panes.tail_lines'), readLines: posInt(panes.read_lines, 'panes.read_lines'), eventFreshMs: posInt(panes.event_fresh_ms, 'panes.event_fresh_ms'), childrenKept: posInt(panes.children_kept, 'panes.children_kept') },
    page: { refreshMs: posInt(page.refresh_ms, 'page.refresh_ms'), chatsPerProject: posInt(page.chats_per_project, 'page.chats_per_project') },
    strip: { order },
    picker: { lowPercent: low as number, launchers },
    firstScreen: (() => {
      const fs = map(doc.first_screen, 'first_screen');
      const askDefault = word(fs.ask_default, 'first_screen.ask_default');
      if (!launchers.some((l) => l.id === askDefault)) fail('first_screen.ask_default', 'must be a picker.launchers id');
      return { recentMs: posInt(fs.recent_hours, 'first_screen.recent_hours') * 3_600_000, perProject: posInt(fs.per_project, 'first_screen.per_project'), maxCards: posInt(fs.max_cards, 'first_screen.max_cards'), askDefault };
    })(),
  };
}

// ── DESKTOP-FIRST-SCREEN: «Continue where you left off» ───────────────────────────────────────────────────────────────

/** POSIX single-quoting: the prompt goes to the shell as one word, whatever it holds. */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The line typed into a new pane's shell: the launcher's command, plus its resume words (continue the last session in the
 * folder) or a first prompt (one line, shell-quoted) when the CLI takes one. A plain shell types nothing.
 */
export function launchLine(launcher: OverviewLauncher, opts: { resume?: boolean; prompt?: string; resolvedPath?: string } = {}): string {
  const command = launcher.id === 'agy' ? (opts.resolvedPath ? shellQuote(opts.resolvedPath) : '') : launcher.command;
  if (!command) return '';
  if (opts.resume && launcher.resume) return `${command} ${launcher.resume}`;
  const prompt = (opts.prompt ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (prompt && launcher.promptArg) return `${command} ${shellQuote(prompt.slice(0, 2000))}`;
  return command;
}

export interface ContinueCard {
  readonly kind: 'pane' | 'chat';
  readonly id: string;
  readonly projectId: string | null;
  readonly projectName: string;
  /** A pane's own folder (Resume continues the CLI session there — a subfolder of the project, or a folder outside any). */
  readonly cwd: string | null;
  /** claude · codex · eln · agy · sh (panes; from the page's own pane memory, else the pane's report) · chat. */
  readonly badge: string;
  /** One line: the chat's title, or the pane's last non-empty line. */
  readonly line: string;
  readonly at: number;
  readonly needsYou: boolean;
  /** focus = a live pane (show it) · resume = an ended agent pane its CLI can continue · restart = an ended pane it cannot · open = a chat. */
  readonly action: 'focus' | 'resume' | 'restart' | 'open';
}

/**
 * The first screen's cards: the sessions waiting for the person first, then the most recent; at most `per_project` per
 * project and `max_cards` in all, within `recent_hours`. Everything else (older, or over the limits) is `older` — folded
 * under «Show N older», never thrown away (the chats and the CLIs' own sessions keep their context).
 */
export function continueCards(
  input: {
    readonly panes: readonly OverviewPane[];
    readonly chats: readonly OverviewChat[];
    readonly projects: readonly OverviewProject[];
    /** The launcher each pane was started with, from the page's pane memory (terminalId → launcher id). */
    readonly launcherOf: ReadonlyMap<string, string>;
    readonly now: number;
  },
  policy: Pick<DesktopOverviewPolicy, 'firstScreen' | 'picker'>,
): { cards: ContinueCard[]; older: ContinueCard[] } {
  const all: ContinueCard[] = [];
  for (const pane of input.panes) {
    const project = projectForFolder(pane.cwd, input.projects);
    const launcherId = input.launcherOf.get(pane.terminalId) ?? (pane.runtime === 'eln' ? 'eln' : null);
    const launcher = policy.picker.launchers.find((l) => l.id === launcherId) ?? null;
    const line = [...pane.tail].reverse().find((l) => l.trim().length > 0)?.trim() ?? '';
    const needsYou = PANE_STATE_DOT[pane.state] === 'need';
    const action = pane.alive ? 'focus' : launcher?.resume ? 'resume' : 'restart';
    all.push({
      kind: 'pane', id: pane.terminalId, projectId: project?.id ?? null, projectName: project?.name ?? 'No project', cwd: pane.cwd,
      badge: launcher ? (launcher.command ? launcher.id : 'sh') : pane.runtime ?? (pane.alive ? 'sh' : 'unknown'), line, at: pane.lastOutputAt, needsYou, action,
    });
  }
  for (const chat of input.chats) {
    const at = Date.parse(chat.updatedAt);
    const project = chat.projectId ? input.projects.find((p) => p.id === chat.projectId) ?? null : null;
    all.push({ kind: 'chat', id: chat.id, projectId: project?.id ?? chat.projectId ?? null, projectName: project?.name ?? 'No project', cwd: null, badge: 'chat', line: chat.title, at: Number.isFinite(at) ? at : 0, needsYou: false, action: 'open' });
  }
  const ordered = all.sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.at - a.at);
  const cards: ContinueCard[] = [];
  const older: ContinueCard[] = [];
  const perProject = new Map<string, number>();
  for (const card of ordered) {
    const key = card.projectId ?? 'none';
    // Waiting cards are sorted first, so they take the room first — the limits hold for every card.
    // Recent = within recent_hours for every card (an old waiting pane keeps its place at the head of «older»); an ended pane
    // whose CLI is not known offers nothing sure to do — it waits under «older».
    const unknownEnded = card.kind === 'pane' && card.action === 'restart' && card.badge === 'unknown';
    const recent = input.now - card.at <= policy.firstScreen.recentMs && !unknownEnded;
    const room = (perProject.get(key) ?? 0) < policy.firstScreen.perProject && cards.length < policy.firstScreen.maxCards;
    if (recent && room) { cards.push(card); perProject.set(key, (perProject.get(key) ?? 0) + 1); } else older.push(card);
  }
  return { cards, older };
}

// ── State words ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The last seat state an Elanous pane reported (src/agent-events/protocol.ts `state` event). */
export interface PaneEventFacts {
  readonly state: string;
  readonly code?: string;
  readonly reason?: string;
  readonly message?: string;
  readonly at: number;
}

/** Errors no retry by the agent fixes on its own — the pane spins on them (the seat-state reasons). */
const LOOP_REASONS: ReadonlySet<string> = new Set(['PROVIDER_ERROR', 'TOOL_DENIED']);

/** An Elanous pane's own report → the overview word (null = an event this reader does not map; the screen decides). */
export function paneStateFromEvent(event: PaneEventFacts): { state: PaneState; reason: string } | null {
  const why = (fallback: string) => event.message?.trim() || event.reason || fallback;
  switch (event.code) {
    case 'WAITING_APPROVAL': return { state: 'needs-approval', reason: why('approval pending') };
    case 'WAITING_REPLY': return { state: 'needs-reply', reason: why('waiting for a reply') };
    case 'STALLED': return { state: 'error-loop', reason: why('stalled') };
    case 'BLOCKED': return LOOP_REASONS.has(event.reason ?? '') ? { state: 'error-loop', reason: why(event.reason ?? 'blocked') } : { state: 'needs-reply', reason: why(event.reason ?? 'blocked') };
    case 'WORKING': return { state: 'running', reason: why('turn running') };
    case 'IDLE': return { state: 'idle', reason: why('idle') };
    case 'EXITED': return { state: 'done', reason: why('ended') };
    default: break;
  }
  switch (event.state) {
    case 'waiting-input': return { state: 'needs-approval', reason: why('waiting for input') };
    case 'blocked': return { state: 'needs-reply', reason: why('blocked') };
    case 'working': return { state: 'running', reason: why('turn running') };
    case 'idle': return { state: 'idle', reason: why('idle') };
    case 'done': case 'exited': return { state: 'done', reason: why('done') };
    default: return null;
  }
}

/** The product's pane reading (src/els/pane-status.ts PaneStatus — only the fields this needs). */
export interface ScreenStatusFacts {
  readonly state: 'working' | 'blocked' | 'idle' | 'exited' | 'unknown';
  readonly reason: string;
  readonly waitsFor?: 'hand' | 'approval' | 'reprompt' | 'question';
  readonly asksUpdate?: true;
}

/** A pane with no events: its screen. A repeated block on a screen that is not working = an error loop. */
export function paneStateFromScreen(status: ScreenStatusFacts, repeatedBlock: boolean): { state: PaneState; reason: string } {
  if (status.state === 'working') return { state: 'running', reason: status.reason };
  if (repeatedBlock) return { state: 'error-loop', reason: 'the same output keeps repeating' };
  if (status.state === 'blocked' && status.asksUpdate) return { state: 'asks-update', reason: status.reason };
  if (status.state === 'blocked') return status.waitsFor === 'approval' ? { state: 'needs-approval', reason: status.reason } : { state: 'needs-reply', reason: status.reason };
  if (status.state === 'exited') return { state: 'done', reason: status.reason };
  return { state: 'idle', reason: status.reason };
}

/** Events win while they are fresh and the emitter has not let go; else the screen. */
export function classifyPane(input: {
  readonly alive: boolean;
  readonly event: PaneEventFacts | null;
  readonly screen: ScreenStatusFacts;
  readonly repeatedBlock: boolean;
  readonly now: number;
}, policy: Pick<DesktopOverviewPolicy, 'panes'>): { state: PaneState; reason: string; source: PaneStateSource } {
  if (!input.alive) return { state: 'done', reason: 'the pane has ended', source: 'screen' };
  if (input.event && input.now - input.event.at <= policy.panes.eventFreshMs) {
    const fromEvent = paneStateFromEvent(input.event);
    if (fromEvent) return { ...fromEvent, source: 'events' };
  }
  return { ...paneStateFromScreen(input.screen, input.repeatedBlock), source: 'screen' };
}

// ── The wire and the grid ────────────────────────────────────────────────────────────────────────────────────────────

/** A child an Elanous pane started (subagent · child harness · graph · mission) — it appears in the grid by itself. */
export interface OverviewChild {
  readonly id: string;
  readonly label: string;
  readonly source?: string;
  readonly state: 'working' | 'blocked' | 'idle' | 'done';
}

/** One desktop terminal pane as GET /v1/desktop/overview reports it. */
export interface OverviewPane {
  readonly terminalId: string;
  /** The folder the pane's shell started in (a plain folder is fine — no git is read). */
  readonly cwd: string | null;
  readonly alive: boolean;
  readonly lastOutputAt: number;
  readonly tail: readonly string[];
  readonly state: PaneState;
  readonly source: PaneStateSource;
  readonly reason: string;
  /** `eln` when the pane reported Elanous events; else null (the runtime is not claimed from a screen). */
  readonly runtime: 'eln' | null;
  readonly children: readonly OverviewChild[];
  /** A command holds the shell's terminal now, also when the screen is quiet. Absent = not known. */
  readonly commandRunning?: boolean;
  /** The shell's process, so the desktop app can find the folder it is in now (update-work.ts). */
  readonly shellPid?: number;
}

export interface OverviewProject { readonly id: string; readonly name: string; readonly primaryFolder?: string | null }

const trimSlash = (path: string): string => path.length > 1 ? path.replace(/[\\/]+$/, '') : path;

/** The project whose folder holds the pane's folder (the deepest one), or null. Plain folders — paths only. */
export function projectForFolder(cwd: string | null, projects: readonly OverviewProject[]): OverviewProject | null {
  if (!cwd) return null;
  const at = trimSlash(cwd);
  let best: OverviewProject | null = null;
  let bestLength = -1;
  for (const project of projects) {
    if (!project.primaryFolder) continue;
    const folder = trimSlash(project.primaryFolder);
    if ((at === folder || at.startsWith(`${folder}/`) || at.startsWith(`${folder}\\`)) && folder.length > bestLength) { best = project; bestLength = folder.length; }
  }
  return best;
}

const ORDER: Readonly<Record<PaneState, number>> = { 'needs-approval': 0, 'error-loop': 1, 'needs-reply': 2, 'asks-update': 3, running: 4, done: 5, idle: 6 };

/** Tiles: needs you → running → done → idle; within a state the newest output first. */
export function sortPanes<P extends Pick<OverviewPane, 'state' | 'lastOutputAt'>>(panes: readonly P[]): P[] {
  return [...panes].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.lastOutputAt - a.lastOutputAt);
}

export interface OverviewChat { readonly id: string; readonly title: string; readonly projectId?: string; readonly updatedAt: string }

export interface OverviewGroup {
  /** null = «No project». */
  readonly project: OverviewProject | null;
  readonly label: string;
  readonly panes: readonly OverviewPane[];
  readonly chats: readonly OverviewChat[];
  /** The most urgent state in the group (sidebar / header dot). null = no pane. */
  readonly top: PaneState | null;
}

/**
 * The grid: one group per project that has a pane or a chat (the group with the most urgent pane first, then the newest
 * activity), «No project» last. Projects with neither are left out (no empty tiles).
 */
export function overviewGroups(
  panes: readonly OverviewPane[],
  chats: readonly OverviewChat[],
  projects: readonly OverviewProject[],
  policy: Pick<DesktopOverviewPolicy, 'page'>,
): OverviewGroup[] {
  const known = new Map(projects.map((p) => [p.id, p]));
  const buckets = new Map<string, { project: OverviewProject | null; panes: OverviewPane[]; chats: OverviewChat[] }>();
  const bucket = (project: OverviewProject | null) => {
    const key = project?.id ?? '';
    let b = buckets.get(key);
    if (!b) { b = { project, panes: [], chats: [] }; buckets.set(key, b); }
    return b;
  };
  for (const pane of panes) bucket(projectForFolder(pane.cwd, projects)).panes.push(pane);
  for (const chat of [...chats].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
    const b = bucket(chat.projectId ? known.get(chat.projectId) ?? null : null);
    if (b.chats.length < policy.page.chatsPerProject) b.chats.push(chat);
  }
  const newest = (b: { panes: OverviewPane[]; chats: OverviewChat[] }) =>
    Math.max(0, ...b.panes.map((p) => p.lastOutputAt), ...b.chats.map((c) => Date.parse(c.updatedAt) || 0));
  const rank = (top: PaneState | null): number => top === null ? 9 : ORDER[top];
  const rows = [...buckets.values()].map((b) => {
    const sorted = sortPanes(b.panes);
    const group: OverviewGroup = { project: b.project, label: b.project?.name ?? 'No project', panes: sorted, chats: b.chats, top: sorted[0]?.state ?? null };
    return { group, newest: newest(b) };
  });
  rows.sort((a, b) => {
    if ((a.group.project === null) !== (b.group.project === null)) return a.group.project === null ? 1 : -1;
    return rank(a.group.top) - rank(b.group.top) || b.newest - a.newest;
  });
  return rows.map((row) => row.group);
}

/** The «Needs you» strip: panes in the strip's states, in the policy's order, newest first within a state. */
export function needsYouStrip(panes: readonly OverviewPane[], policy: Pick<DesktopOverviewPolicy, 'strip'>): OverviewPane[] {
  const rank = new Map(policy.strip.order.map((state, i) => [state, i]));
  return panes.filter((p) => p.alive && rank.has(p.state))
    .sort((a, b) => rank.get(a.state)! - rank.get(b.state)! || b.lastOutputAt - a.lastOutputAt);
}

/** The desktop pane shells only: their ids are `split-…` (apps/pwa/src/components/terminal/pane-split-state.ts). */
export const DESKTOP_PANE_ID = /^split-[\w.-]{1,120}$/;

export const DESKTOP_OVERVIEW_PATH = '/v1/desktop/overview';
export const DESKTOP_OVERVIEW_INPUT_PATH = '/v1/desktop/overview/input';
export const DESKTOP_OVERVIEW_PANE_PATH = '/v1/desktop/overview/pane';

/** What the strip may send: a typed reply (text + Enter), or one of the Elanous approval keys (only to an Elanous pane). */
export type PaneInput = { readonly kind: 'reply'; readonly text: string } | { readonly kind: 'approve' } | { readonly kind: 'deny' };

/** The bytes a strip action writes. eln's approval panel: «y approve · Esc deny» (src/els/runtime-adapters/eln.ts). */
export function paneInputBytes(input: PaneInput, runtime: OverviewPane['runtime']): string | null {
  if (input.kind === 'reply') {
    const text = input.text.replace(/\r?\n/g, ' ').trim();
    return text ? `${text}\r` : null;
  }
  if (runtime !== 'eln') return null;
  return input.kind === 'approve' ? 'y' : '\u001b';
}

// ── DESKTOP-FIRST-SCREEN-2 (대표 12-06 16:4x «t3 · orca · paseo 첫 진입 화면과 대조해 최적으로») ─────────────────────────────

/** The project «What do you want to do?» starts in by default: the most recent card's project (t3code opens its draft in the
 *  most recent project); none → no project (the home folder). */
export function recentProjectId(cards: readonly Pick<ContinueCard, 'projectId' | 'at'>[]): string | null {
  // The newest card by time (the waiting-first order of the cards is not «most recent»); its project, or none.
  let newest: Pick<ContinueCard, 'projectId' | 'at'> | null = null;
  for (const card of cards) if (!newest || card.at > newest.at) newest = card;
  return newest?.projectId ?? null;
}

/** The agent the line may start: one the daemon says is not installed falls back to Elanous (a chat — it needs no CLI). */
export function askLauncherFor(picked: string, installed: (id: string) => boolean | undefined, fallback: string): string {
  return picked !== fallback && installed(picked) === false ? fallback : picked;
}

/** 1–9 open the matching card (a number badge on each card) — only digits 1–9, only cards that exist. */
export function cardForDigit<C>(cards: readonly C[], key: string): C | null {
  if (!/^[1-9]$/.test(key)) return null;
  return cards[Number(key) - 1] ?? null;
}

/** The Needs you strip already shows every waiting pane with its reply box: the cards below leave those out (no double row). */
export function cardsBesideStrip(cards: readonly ContinueCard[], strip: readonly Pick<OverviewPane, 'terminalId'>[]): ContinueCard[] {
  const inStrip = new Set(strip.map((p) => p.terminalId));
  return cards.filter((c) => !(c.kind === 'pane' && inStrip.has(c.id)));
}
