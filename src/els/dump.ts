// ELS-DUMP (대표 12-01 16:0x «원격 탭, 로컬 탭들의 화면 상태를 한번에 덤프» · «스페이스별 화면 덤프도» · «원격 탭들의 실제 활동
// 상황을 한번에 체크» · «화면 그대로를 보고 싶은 것과 같이») — `els dump`: every pane on this host and the registered hosts in
// one go, written to one time-named folder:
//
//   <root>/<YYYYMMDD-HHMMSS>/index.md · index.json         activity first: host summary, then space → tab → pane rows
//   <root>/<stamp>/<ws>/screens.html                        the space's activity table + every pane's screen as drawn
//   <root>/<stamp>/<ws>/<host>__<ws>__<tab>__<pane>.ans     the screen with its colours (`cat` it in a terminal)
//                                                    .svg     the same frame through the classic capture engine (els snapshot)
//                                                    .txt     plain text for search
//
// Read-only by construction: the only requests are `ls` and `read` (plain + the attach frame). Nothing is typed into a pane.
// Hosts are read in parallel with a time budget each; a down host stays in the summary as down and the dump goes on.
// Secrets on screen are masked with the shared text rules (src/debug/secret-redaction.ts) in every file written.

import { readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { capture } from '../capture/engine.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { ElsResult } from './core.js';
import { paneStatus } from './pane-status.js';
import { classifyPaneStall, type PaneActivityRow } from './pane-stall.js';

export interface DumpPolicy { readonly staleMin: number; readonly paneTimeoutMs: number; readonly hostBudgetMs: number; readonly readsPerHost: number }

export const DUMP_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/els-dump.yaml');

/** The knobs from graphs/policies/els-dump.yaml. A malformed pack throws — no silent default in TypeScript (YAML-SYSTEM). */
export function dumpPolicyFrom(doc: unknown): DumpPolicy {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('els-dump: the pack is not a map');
  const o = doc as Record<string, unknown>;
  const positive = (key: string): number => {
    const v = o[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`els-dump: ${key} must be a positive number`);
    return v;
  };
  return { staleMin: positive('stale_min'), paneTimeoutMs: positive('pane_timeout_ms'), hostBudgetMs: positive('host_budget_ms'), readsPerHost: Math.floor(positive('reads_per_host')) || 1 };
}

export function readDumpPolicy(): DumpPolicy {
  return dumpPolicyFrom(parseYaml(readFileSync(DUMP_POLICY_FILE, 'utf8')));
}

export type DumpFrame = { ok: true; plain: string; ansi: string; coloured: boolean } | { ok: false; error: string };

export interface DumpDeps {
  /** The federated `els ls` answer (this host + els/hosts.json). */
  list(): Promise<ElsResult>;
  /** One pane's screen (plain + coloured) by federated address. */
  frame(address: string): Promise<DumpFrame>;
  now(): number;
  mkdir(path: string): void;
  write(path: string, content: string): void;
  log?(event: string, data: Record<string, unknown>): void;
  /** Read-only host maintenance fence shared with the federation status board. */
  maintenanceHosts?: ReadonlySet<string>;
}

export interface DumpOptions {
  /** The folder the time-named dump folder goes into. */
  readonly root: string;
  readonly loopRoot?: string;
  readonly hosts?: readonly string[];
  readonly spaces?: readonly string[];
  /** Keep only the last n screen lines (default: the whole screen). */
  readonly lines?: number;
  /** graphs/policies/els-dump.yaml (readDumpPolicy). */
  readonly policy: DumpPolicy;
}

export interface LoopRow {
  readonly id: string;
  readonly address?: string;
  readonly host?: string;
  readonly file: string;
  readonly state: string;
  readonly blocker: { readonly code: string; readonly line: string } | null;
}

const NON_BLOCKER_LOOP_CODES = new Set(['ok', 'no-input']);

/** Extract loop agent id from a pane command such as `["eln", "loop", "view", "steward-mail", ...]`. */
export function loopIdFromCommand(command: readonly string[] | undefined): string | null {
  if (!Array.isArray(command) || command.length < 3) return null;
  for (let i = 0; i < command.length - 2; i += 1) {
    if (command[i] === 'loop' && command[i + 1] === 'view') {
      const id = command[i + 2]?.trim();
      if (id && !id.startsWith('-')) return id;
    }
  }
  return null;
}

/** Read the newest complete loop dump, without allowing an absent or incomplete dump to break els dump. */
export function latestLoopRows(loopRoot: string, readFile: (p: string) => string | null, listDir: (p: string) => string[]): { dir: string; at: string; rows: Map<string, LoopRow> } | null {
  try {
    // loop dump currently uses ISO with ':' and '.' replaced by '-', not els dump's compact stamp.
    const stamps = listDir(loopRoot)
      .filter((s) => /^\d{8}-\d{6}$/u.test(s) || /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/u.test(s))
      .sort((a, b) => a.replace(/\D/gu, '').localeCompare(b.replace(/\D/gu, '')));
    for (let i = stamps.length - 1; i >= 0; i -= 1) {
      const stamp = stamps[i]!;
      const dir = resolve(loopRoot, stamp);
      const text = readFile(join(dir, 'index.json'));
      if (text === null) continue;
      let index: { at?: unknown; rows?: unknown };
      try { index = JSON.parse(text) as { at?: unknown; rows?: unknown }; } catch { continue; }
      if (!index || !Array.isArray(index.rows)) continue;
      const rows = new Map<string, LoopRow>();
      for (const row of index.rows) {
        if (!row || row.kind !== 'loop' || typeof row.id !== 'string' || typeof row.address !== 'string' || typeof row.file !== 'string' || typeof row.state !== 'string') continue;
        const resolvedFile = resolve(dir, row.file);
        const relFile = relative(dir, resolvedFile);
        if (!relFile || relFile.startsWith('..') || isAbsolute(relFile)) continue;
        const blocker = row.blocker && typeof row.blocker.code === 'string' && typeof row.blocker.line === 'string'
          ? { code: row.blocker.code, line: redactSecretText(row.blocker.line) }
          : null;
        const host = typeof row.host === 'string' && row.host.trim() ? row.host.trim() : undefined;
        const value: LoopRow = { id: row.id, address: row.address, ...(host ? { host } : {}), file: row.file, state: row.state, blocker };
        const idKey = row.id.trim().toLowerCase();
        const addrUpper = row.address.trim().toUpperCase();
        const addrLower = row.address.trim().toLowerCase();
        if (idKey) rows.set(idKey, value);
        if (addrUpper) rows.set(addrUpper, value);
        if (addrLower) rows.set(addrLower, value);
        if (host) {
          const h = host.toLowerCase();
          if (idKey) rows.set(`${h}::${idKey}`, value);
          if (addrLower) rows.set(`${h}::${addrLower}`, value);
        }
      }
      return { dir, at: typeof index.at === 'string' ? index.at : stamp, rows };
    }
    return null;
  } catch { return null; }
}

/** Match one els pane row to a loop-dump entry (cmd `loop view <id>` → seat → title → tab label; host-qualified first). */
export function matchLoopRow(
  pane: { readonly host?: string; readonly seat?: string | null; readonly title?: string; readonly tab?: string; readonly command?: readonly string[]; readonly cmd?: readonly string[] },
  rows: ReadonlyMap<string, LoopRow>,
): LoopRow | undefined {
  const candidates = [loopIdFromCommand(pane.command ?? pane.cmd), pane.seat, pane.title, pane.tab]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const hostPrefix = typeof pane.host === 'string' && pane.host.trim() ? `${pane.host.trim().toLowerCase()}::` : '';
  for (const c of candidates) {
    const lower = c.toLowerCase();
    const hit = (hostPrefix ? rows.get(`${hostPrefix}${lower}`) : undefined) ?? rows.get(lower) ?? rows.get(c.toUpperCase());
    if (hit) return hit;
  }
  return undefined;
}

export type DumpActivity = 'working' | 'idle' | 'blocked' | 'exited' | 'unknown';
export type DumpBucket = 'active' | 'waiting' | 'stuck' | 'exited' | 'unread';

export interface DumpPaneRow {
  readonly host: string;
  readonly ws: string;
  readonly tab: string;
  readonly pane: string;
  readonly address: string;
  readonly seat: string | null;
  readonly kind: string | null;
  readonly state: DumpActivity;
  readonly bucket: DumpBucket;
  readonly lastOutputAgoMin: number | null;
  readonly lastInputAgoMin: number | null;
  readonly doing: string;
  readonly owns: string;
  readonly warn: string;
  readonly loop?: LoopRow & { readonly at: string };
  readonly coloured: boolean;
  readonly files: { readonly txt: string; readonly ans: string; readonly svg: string } | null;
  readonly error?: string;
}

export interface DumpHostRow {
  readonly host: string;
  readonly reach: 'local' | 'up' | 'down';
  readonly reason?: string;
  readonly active: number;
  readonly waiting: number;
  readonly stuck: number;
  readonly exited: number;
  readonly unread: number;
}

export interface DumpResult {
  readonly dir: string;
  readonly at: string;
  readonly hosts: readonly DumpHostRow[];
  readonly panes: readonly DumpPaneRow[];
  readonly summary: { readonly hosts: number; readonly panes: number; readonly down: number; readonly stuck: number; readonly unread: number };
}

interface LsRow {
  readonly host?: string; readonly reach?: string; readonly address?: string; readonly ws?: string; readonly workspace?: string;
  readonly tab?: string; readonly pane?: string; readonly title?: string; readonly seat?: string | null; readonly kind?: string;
  readonly command?: readonly string[]; readonly cmd?: readonly string[];
  readonly state?: string; readonly activityState?: string; readonly stalled?: boolean; readonly lastEventAtMs?: number;
  readonly lastInputAtMs?: number; readonly size?: { cols?: number; rows?: number }; readonly git?: { branch?: string };
}
interface LsAnswer {
  readonly hosts?: readonly { name: string; reach: 'local' | 'up' | 'down'; reason?: string }[];
  readonly tabs?: readonly { id?: string; label?: string }[];
  readonly panes?: readonly LsRow[];
}

/** `20261201-160512` in local time. */
export function dumpStamp(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
export function stripAnsi(text: string): string { return text.replace(ANSI, ''); }

/** A file-name segment: letters (any script), digits, dot, dash; everything else `_`. */
export function fileSegment(text: string): string {
  const cleaned = text.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[_.]+|_+$/g, '');
  return (cleaned || '_').slice(0, 48);
}

const tail = (text: string, lines: number | undefined): string => {
  if (lines === undefined) return text;
  const all = text.replace(/\n+$/, '').split('\n');
  return all.slice(-lines).join('\n');
};

const FRAME_ONLY = /^[\s│┃|╭╮╰╯─━═┌┐└┘├┤┬┴┼▌▐█░▒▓·•›>❯$%#]*$/u;
/** The last line on screen that says something (not a border, not an empty prompt). */
export function lastMeaningfulLine(screen: string): string {
  const lines = screen.split('\n').map((line) => line.replace(/^[\s│┃|╭╮╰╯]+|[\s│┃|╭╮╰╯]+$/gu, '').trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (line.length >= 3 && !FRAME_ONLY.test(line)) return line;
  }
  return '';
}

/** PR numbers seen on screen (#NNNN/#NNNNN — a 6-digit # is a mail id · the last two, newest first) and the pane's branch when it is not main/HEAD. */
export function ownsOf(screen: string, branch: string | undefined): string {
  const prs = [...screen.matchAll(/(?<![\w#])#(\d{4,5})(?!\d)/g)].map((m) => `#${m[1]}`);
  const recent = [...new Set(prs.reverse())].slice(0, 2);
  const parts = [...recent];
  if (branch && branch !== 'HEAD' && branch !== 'main') parts.push(branch);
  return parts.join(' · ');
}

const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const agoMin = (now: number, at: number | undefined): number | null =>
  typeof at === 'number' && at > 0 ? Math.max(0, Math.floor((now - at) / 60_000)) : null;

/** The activity of one pane from the server's row ⊕ its screen (pure). */
export function judgePane(row: LsRow, screen: string | undefined, now: number, staleMin: number, maintenanceHosts: ReadonlySet<string> = new Set()): Pick<DumpPaneRow, 'state' | 'bucket' | 'lastOutputAgoMin' | 'lastInputAgoMin' | 'doing' | 'owns' | 'warn'> {
  const lastOutputAgoMin = agoMin(now, row.lastEventAtMs);
  const lastInputAgoMin = agoMin(now, row.lastInputAtMs);
  const exited = row.state === 'exited' || row.activityState === 'exited';
  const judged = screen === undefined ? undefined
    : paneStatus({ pane: row.address ?? '', alive: !exited, exited, screen, lastOutputAt: row.lastEventAtMs, now, ...(row.kind ? { kind: row.kind } : {}) });
  const server = row.activityState;
  const state: DumpActivity = exited ? 'exited'
    : judged?.state === 'blocked' ? 'blocked'
    : server === 'working' || server === 'idle' ? server
    : judged?.state ?? 'unknown';
  const doing = screen === undefined ? ''
    : judged?.tool ? `${judged.tool.name} ${judged.tool.elapsed}`
    : (state === 'working' || state === 'blocked') && judged?.reason.startsWith('screen: ') ? judged.reason.slice('screen: '.length)
    : lastMeaningfulLine(screen);
  const silent = state === 'working' && lastOutputAgoMin !== null && lastOutputAgoMin >= staleMin;
  const stall = screen === undefined ? null : classifyPaneStall(row as PaneActivityRow, screen, { now, staleMin, maintenanceHosts });
  const warn = state === 'blocked' ? `✋ ${judged?.waitsFor ?? 'hand'}`
    : stall && (stall.kind === 'decision' || stall.kind === 'maintenance') ? stall.boardLine
    : silent ? `⚠ ${lastOutputAgoMin}분 출력 없음`
    : row.stalled === true && state === 'working' ? '⚠ stalled' : '';
  const bucket: DumpBucket = screen === undefined ? 'unread' : state === 'exited' ? 'exited' : stall || warn ? 'stuck' : state === 'working' ? 'active' : 'waiting';
  return { state, bucket, lastOutputAgoMin, lastInputAgoMin, doing: clip(redactSecretText(doing), 100), owns: screen === undefined ? '' : ownsOf(screen, row.git?.branch), warn };
}

async function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(onTimeout()), ms); });
  try { return await Promise.race([work, late]); } finally { if (timer) clearTimeout(timer); }
}

const mdCell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const html = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ago = (min: number | null): string => (min === null ? '—' : `${min}분`);
const STATE_WORD: Record<DumpActivity, string> = { working: 'working', idle: 'idle', blocked: 'blocked', exited: 'exited', unknown: 'unknown' };

export function hostSummaryLines(hosts: readonly DumpHostRow[]): string[] {
  return ['| 호스트 | 도달 | 활동 중 | 대기 | 멈춤 의심 | 종료 | 읽기 실패 | 이유 |', '|---|---|---|---|---|---|---|---|',
    ...hosts.map((h) => `| ${mdCell(h.host)} | ${h.reach} | ${h.active} | ${h.waiting} | ${h.stuck} | ${h.exited} | ${h.unread} | ${mdCell(h.reason ?? '')} |`)];
}

function formatLoopMarkdown(loop: NonNullable<DumpPaneRow['loop']>): string {
  const link = `[${mdCell(loop.id)}](${loop.file})`;
  if (!loop.blocker) return link;
  const badge = NON_BLOCKER_LOOP_CODES.has(loop.blocker.code) ? '·' : '✋';
  return `${link} ${badge} [${mdCell(loop.blocker.code)}] ${mdCell(clip(redactSecretText(loop.blocker.line), 160))}`;
}

function formatLoopHtml(loop: NonNullable<DumpPaneRow['loop']>): string {
  const link = `<a href="${html(loop.file)}">${html(loop.id)}</a>`;
  if (!loop.blocker) return link;
  const badge = NON_BLOCKER_LOOP_CODES.has(loop.blocker.code) ? '·' : '✋';
  return `${link} ${badge} [${html(loop.blocker.code)}] ${html(clip(redactSecretText(loop.blocker.line), 160))}`;
}

export function spaceTableLines(rows: readonly DumpPaneRow[], linkPrefix: string): string[] {
  return ['| 호스트 | 탭 | pane | 자리 | 상태 | 마지막 출력 | 마지막 입력 | 지금 하는 일 | 담당 | 경고 | 루프 | 화면 |', '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${mdCell(r.host)} | ${mdCell(r.tab)} | ${mdCell(r.pane)} | ${mdCell(r.seat ?? '')} | ${STATE_WORD[r.state]} | ${ago(r.lastOutputAgoMin)} | ${ago(r.lastInputAgoMin)} | ${mdCell(r.error ? `읽기 실패: ${r.error}` : r.doing)} | ${mdCell(r.owns)} | ${r.warn} | ${r.loop ? formatLoopMarkdown(r.loop) : '—'} | ${r.files ? `[txt](${linkPrefix}${r.files.txt}) · [ans](${linkPrefix}${r.files.ans}) · [svg](${linkPrefix}${r.files.svg})` : '—'} |`)];
}

function screensHtml(ws: string, at: string, rows: readonly DumpPaneRow[], svgs: ReadonlyMap<string, string>): string {
  const table = rows.map((r) => `<tr class="${r.bucket}"><td>${html(r.host)}</td><td>${html(r.tab)}</td><td>${html(r.pane)}</td><td>${html(r.seat ?? '')}</td><td>${r.state}</td><td>${ago(r.lastOutputAgoMin)}</td><td>${ago(r.lastInputAgoMin)}</td><td>${html(r.error ? `읽기 실패: ${r.error}` : r.doing)}</td><td>${html(r.owns)}</td><td>${html(r.warn)}</td><td>${r.loop ? formatLoopHtml(r.loop) : '—'}</td></tr>`).join('\n');
  const grid = rows.map((r) => `<figure class="${r.bucket}"><figcaption>${html(`${r.host} · ${r.tab} · ${r.pane} · ${r.state}${r.warn ? ` · ${r.warn}` : ''}`)}</figcaption>${r.files ? `<div class="shot">${svgs.get(r.address) ?? ''}</div>` : `<p>${html(r.error ?? 'no screen')}</p>`}</figure>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>els dump ${html(ws)} ${html(at)}</title><style>
body{font-family:ui-monospace,Menlo,monospace;background:#111;color:#ddd;margin:16px}table{border-collapse:collapse;font-size:12px;margin-bottom:16px}
td,th{border:1px solid #333;padding:2px 6px;text-align:left}tr.stuck td{color:#f7b955}tr.active td{color:#7bd88f}tr.unread td{color:#ff6b6b}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(560px,1fr));gap:12px}figure{margin:0;border:1px solid #333;padding:6px}
figure.stuck{border-color:#f7b955}figcaption{font-size:12px;margin-bottom:4px}.shot svg{width:100%;height:auto}
</style></head><body><h1>${html(ws)} — ${html(at)}</h1><table><tr><th>호스트</th><th>탭</th><th>pane</th><th>자리</th><th>상태</th><th>마지막 출력</th><th>마지막 입력</th><th>지금 하는 일</th><th>담당</th><th>경고</th><th>루프</th></tr>
${table}</table><div class="grid">${grid}</div></body></html>
`;
}

/** Run one dump: list, read every kept pane (hosts in parallel), write the folder. */
export async function runDump(deps: DumpDeps, options: DumpOptions): Promise<DumpResult | { error: string }> {
  const listed = await deps.list();
  if (listed.exitCode !== 0) return { error: listed.message };
  const answer = JSON.parse(listed.message) as LsAnswer;
  const now = deps.now();
  const at = dumpStamp(now);
  const dir = join(options.root, at);
  const tabLabels = new Map((answer.tabs ?? []).flatMap((t) => (t.id && t.label ? [[t.id, t.label] as const] : [])));
  const hostWanted = (h: string): boolean => !options.hosts?.length || options.hosts.includes(h);
  const wsOf = (row: LsRow): string => row.workspace || row.ws || (row.address?.split(':').pop()?.split('/')[0] ?? '?');
  const wsIdOf = (row: LsRow): string => row.ws ?? row.address?.split(':').pop()?.split('/')[0] ?? '';
  const spaceWanted = (row: LsRow): boolean => !options.spaces?.length || options.spaces.includes(wsOf(row)) || options.spaces.includes(wsIdOf(row));
  const kept = (answer.panes ?? []).filter((row) => typeof row.address === 'string' && hostWanted(row.host ?? '') && spaceWanted(row));
  const hostList = (answer.hosts ?? []).filter((h) => hostWanted(h.name));

  deps.mkdir(dir);
  const svgs = new Map<string, string>();
  const byHost = new Map<string, LsRow[]>();
  for (const row of kept) byHost.set(row.host ?? '?', [...(byHost.get(row.host ?? '?') ?? []), row]);
  const { paneTimeoutMs: paneTimeout, hostBudgetMs: hostBudget, readsPerHost, staleMin } = options.policy;

  const readHost = async (rows: readonly LsRow[]): Promise<DumpPaneRow[]> => {
    const started = Date.now();
    const out: DumpPaneRow[] = new Array(rows.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next; next += 1;
        if (i >= rows.length) return;
        const row = rows[i]!;
        const left = hostBudget - (Date.now() - started);
        const frame: DumpFrame = left <= 0 ? { ok: false, error: 'host time budget spent' }
          : await withTimeout(deps.frame(row.address!).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) })),
            Math.min(paneTimeout, left), () => ({ ok: false as const, error: `timeout ${Math.min(paneTimeout, left)}ms` }));
        out[i] = writePane(row, frame);
      }
    };
    await Promise.all(Array.from({ length: Math.min(readsPerHost, rows.length) }, worker));
    return out;
  };

  const writePane = (row: LsRow, frame: DumpFrame): DumpPaneRow => {
    const host = row.host ?? '?';
    const ws = wsOf(row);
    const tab = tabLabels.get(row.tab ?? '') ?? row.title ?? row.tab ?? '?';
    const pane = row.pane ?? '?';
    const base = { host, ws, tab, pane, address: row.address!, seat: row.seat ?? null, kind: row.kind ?? null };
    if (!frame.ok) return { ...base, ...judgePane(row, undefined, now, staleMin), coloured: false, files: null, error: clip(frame.error, 160) };
    const plain = redactSecretText(tail(stripAnsi(frame.plain), options.lines));
    const ansi = redactSecretText(tail(frame.ansi, options.lines));
    const name = [host, ws, tab, pane].map(fileSegment).join('__');
    const wsDir = fileSegment(ws);
    const files = { txt: `${wsDir}/${name}.txt`, ans: `${wsDir}/${name}.ans`, svg: `${wsDir}/${name}.svg` };
    deps.mkdir(join(dir, wsDir));
    deps.write(join(dir, files.txt), `${plain}\n`);
    deps.write(join(dir, files.ans), `${ansi}\x1b[0m\n`);
    const rowsOnScreen = ansi.split('\n').length;
    const dims = { cols: Math.max(20, row.size?.cols ?? 120), rows: Math.max(1, options.lines !== undefined ? rowsOnScreen : row.size?.rows ?? rowsOnScreen) };
    let svg = '';
    try { svg = capture({ target: { kind: 'pane', paneId: pane }, format: 'svg', dims, title: `${host} · ${ws} · ${tab}`, source: () => ansi, now: () => now }).body; }
    catch (error) { svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="20"><text x="2" y="14">${html(error instanceof Error ? error.message : String(error))}</text></svg>`; }
    deps.write(join(dir, files.svg), svg);
    svgs.set(row.address!, svg);
    return { ...base, ...judgePane(row, stripAnsi(frame.plain), now, staleMin, deps.maintenanceHosts), coloured: frame.coloured, files };
  };

  const perHost = await Promise.all([...byHost.values()].map((rows) => readHost(rows)));
  const order = (a: DumpPaneRow, b: DumpPaneRow): number => a.ws.localeCompare(b.ws) || a.host.localeCompare(b.host) || a.tab.localeCompare(b.tab) || a.pane.localeCompare(b.pane);
  const loopDump = options.loopRoot ? latestLoopRows(options.loopRoot, p => { try { return readFileSync(p, 'utf8'); } catch { return null; } }, p => readdirSync(p)) : null;
  const rowByAddress = new Map(kept.map((r) => [r.address!, r]));
  const panes = perHost.flat().map((p) => {
    const raw = rowByAddress.get(p.address);
    const loop = loopDump ? matchLoopRow({ host: p.host, seat: p.seat, title: raw?.title, tab: p.tab, command: raw?.command, cmd: raw?.cmd }, loopDump.rows) : undefined;
    return loop && loopDump ? { ...p, loop: { ...loop, file: resolve(loopDump.dir, loop.file), at: loopDump.at } } : p;
  }).sort(order);

  const count = (host: string, bucket: DumpBucket): number => panes.filter((p) => p.host === host && p.bucket === bucket).length;
  const hosts: DumpHostRow[] = hostList.map((h) => ({ host: h.name, reach: h.reach, ...(h.reason ? { reason: clip(h.reason, 120) } : {}),
    active: count(h.name, 'active'), waiting: count(h.name, 'waiting'), stuck: count(h.name, 'stuck'), exited: count(h.name, 'exited'), unread: count(h.name, 'unread') }));
  const down = hosts.filter((h) => h.reach === 'down').length;
  const summary = { hosts: hosts.length, panes: panes.length, down, stuck: panes.filter((p) => p.bucket === 'stuck').length, unread: panes.filter((p) => p.bucket === 'unread').length };

  const spaces = [...new Set(panes.map((p) => p.ws))];
  const md = [`# els dump ${at}`, '',
    `호스트 ${summary.hosts} · pane ${summary.panes} · down ${summary.down} · 멈춤 의심 ${summary.stuck}${summary.unread ? ` · 읽기 실패 ${summary.unread}` : ''}${options.spaces?.length ? ` · 공간 ${options.spaces.join(', ')}` : ''}${options.hosts?.length ? ` · 호스트 ${options.hosts.join(', ')}` : ''}`,
    '', `멈춤 의심 = working 인데 ${staleMin}분 넘게 출력 없음 · ✋ 막힘(사람·승인·질문 대기) · 서버 stalled. 마지막 입력 «—» = 서버가 입력 시각을 주지 않는 pane.`,
    '', '## 호스트', '', ...hostSummaryLines(hosts)];
  for (const ws of spaces) {
    const rows = panes.filter((p) => p.ws === ws);
    md.push('', `## 공간 ${ws}`, '', `[screens.html](${fileSegment(ws)}/screens.html) — 활동 표(판정+지금 하는 일+담당+경고+루프) + 화면 그대로`, '', ...spaceTableLines(rows, ''));
    deps.mkdir(join(dir, fileSegment(ws)));
    deps.write(join(dir, fileSegment(ws), 'screens.html'), screensHtml(ws, at, rows, svgs));
  }
  deps.write(join(dir, 'index.md'), `${md.join('\n')}\n`);
  const result: DumpResult = { dir, at, hosts, panes, summary };
  deps.write(join(dir, 'index.json'), `${JSON.stringify(result, null, 2)}\n`);
  deps.log?.('els.dump', { dir, ...summary, ...(options.spaces?.length ? { spaces: options.spaces } : {}), ...(options.hosts?.length ? { hostsFilter: options.hosts } : {}) });
  return result;
}

/** The stdout line: `<dir>` then `호스트 N · pane M · down K · 멈춤 의심 S`. */
export function dumpSummaryLine(result: DumpResult): string {
  const s = result.summary;
  return `${result.dir}\n호스트 ${s.hosts} · pane ${s.panes} · down ${s.down} · 멈춤 의심 ${s.stuck}${s.unread ? ` · 읽기 실패 ${s.unread}` : ''}`;
}
