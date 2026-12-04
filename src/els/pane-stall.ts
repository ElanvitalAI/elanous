// STATUS-BOARD-STALL-VISIBLE (0.4.3 P0): one read-only, shared stalled-hand verdict for dump, status-board and run-doctor.
// Structured status wins; screen wording is only a bounded tail signal; healthy working panes and exited panes are never stalls.
import { readdirSync, readFileSync } from 'node:fs';
import { parsePaneSeatStatus, type PaneSeatStatus } from './seat-status.js';
import { paneStatus } from './pane-status.js';

export interface PaneActivityRow {
  readonly host?: string;
  readonly address?: string;
  readonly workspace?: string;
  readonly ws?: string;
  readonly tab?: string;
  readonly pane?: string;
  readonly title?: string;
  readonly seat?: string | null;
  readonly kind?: string;
  readonly state?: string;
  readonly activityState?: string;
  readonly stalled?: boolean;
  readonly lastEventAtMs?: number;
  readonly lastInputAtMs?: number;
  readonly status?: PaneSeatStatus | unknown;
  readonly git?: { readonly branch?: string };
  readonly size?: { readonly cols?: number; readonly rows?: number };
}

export type PaneStallKind = 'approval' | 'decision' | 'maintenance' | 'silent' | 'person';
export interface PaneStall {
  readonly address: string;
  readonly host: string;
  readonly seat: string;
  readonly kind: PaneStallKind;
  readonly minutes: number;
  readonly owner?: string;
  readonly boardLine: string;
  readonly row: PaneActivityRow;
}
export interface StallCounts { readonly total: number; readonly approval: number; readonly decision: number; readonly maintenance: number; readonly silent: number; readonly person: number }
export interface StallSummary { readonly stalls: readonly PaneStall[]; readonly lines: readonly string[]; readonly counts: StallCounts; readonly summaryLine: string }

export interface StallOptions {
  readonly now: number;
  readonly staleMin: number;
  readonly maintenanceHosts?: ReadonlySet<string>;
  readonly handRung?: (seat: string) => string | undefined;
}
export type ScreenRead = (address: string) => Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }>;

const norm = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
const ageMin = (now: number, at: number | undefined): number => typeof at === 'number' && Number.isFinite(at) && at > 0 ? Math.max(0, Math.floor((now - at) / 60_000)) : 0;
const seatOf = (row: PaneActivityRow): string => norm(row.seat) || norm(row.title) || norm(row.pane) || '?';
const hostOf = (row: PaneActivityRow): string => norm(row.host) || '?';
const addressOf = (row: PaneActivityRow): string => norm(row.address);
const isExited = (row: PaneActivityRow): boolean => row.state === 'exited' || row.activityState === 'exited';

function tailText(screen: string): string {
  return screen.split('\n').map(s => s.trim()).filter(Boolean).slice(-8).join('\n');
}
function externalOwner(screen: string, status: PaneSeatStatus | undefined, rung?: string): string | undefined {
  if (rung) return rung;
  const text = tailText(screen);
  const explicit = text.match(/(?:waiting on|대기(?:\s*중)?\s*[:：]?\s*)(JUDGE-BUTLER|TRAIN-MANAGER|JUD|TC|DSP|GUARDIAN|OP)\b/iu)?.[1];
  if (explicit) return explicit.toUpperCase();
  const detail = status?.detail?.match(/(?:owner|on)[:= -]+([A-Z][A-Z0-9-]{1,30})/iu)?.[1];
  if (detail) return detail.toUpperCase();
  if (/판정\s*대기|JUD\s*(?:verdict|decision)\s*(?:wait|pending)/iu.test(text)) return 'JUD';
  return undefined;
}

export function classifyPaneStall(row: PaneActivityRow, screen: string, options: StallOptions): PaneStall | null {
  if (isExited(row) || !addressOf(row)) return null;
  const seat = seatOf(row); const host = hostOf(row); const status = parsePaneSeatStatus(row.status);
  const ago = ageMin(options.now, row.lastEventAtMs ?? status?.since);
  const rung = options.handRung?.(seat);
  const current = paneStatus({ pane: addressOf(row), alive: true, exited: false, screen, lastOutputAt: row.lastEventAtMs, now: options.now, ...(row.kind ? { kind: row.kind } : {}) });
  let kind: PaneStallKind | undefined; let owner: string | undefined;

  if (status?.state === 'WAITING_APPROVAL' || current.waitsFor === 'approval') kind = 'approval';
  else if (status?.state === 'BLOCKED' && status.reason === 'HUMAN_DECISION' || current.waitsFor === 'hand') kind = 'person';
  else if (status?.state === 'WAITING_REPLY' || status?.state === 'BLOCKED' && status.reason === 'DEPENDENCY_WAIT' || current.waitsFor === 'question') {
    kind = 'decision'; owner = externalOwner(screen, status, rung);
  } else if (options.maintenanceHosts?.has(host) && row.activityState !== 'working' && row.state !== 'exited' && /(?:waiting for|wait(?:ing)? on|maintenance|정비|대기)/iu.test(tailText(screen))) {
    kind = 'maintenance'; owner = host;
  } else if (row.activityState === 'working' && ago >= options.staleMin) kind = 'silent';
  else if (row.stalled === true && row.activityState === 'working') kind = 'silent';
  else if (row.activityState === 'idle' && /(?:판정\s*대기|JUD\s*(?:verdict|decision)\s*(?:wait|pending)|waiting on (?:JUD|JUDGE-BUTLER|TC|DSP|GUARDIAN|OP))/iu.test(tailText(screen))) {
    kind = 'decision'; owner = externalOwner(screen, status, rung);
  }
  if (!kind) return null;
  const labels: Record<PaneStallKind, string> = {
    approval: `⏸ 승인 창 (${ago}분)`,
    decision: `⏳ 외부 결정 대기(${owner ?? '주인 미상'} · ${ago}분)`,
    maintenance: `🔧 정비 호스트 대기(${host} · ${ago}분)`,
    silent: `💤 무출력 ${ago}분`,
    person: `✋ 막힘(사람) ${ago}분`,
  };
  return { address: addressOf(row), host, seat, kind, minutes: ago, ...(owner ? { owner } : {}), boardLine: `${labels[kind]} · ${seat} · ${addressOf(row)}`, row };
}

export function summarizeStalledPanes(stalls: readonly PaneStall[]): StallSummary {
  const kinds: PaneStallKind[] = ['approval', 'decision', 'maintenance', 'silent', 'person'];
  const counts = Object.fromEntries(kinds.map(k => [k, stalls.filter(s => s.kind === k).length])) as Omit<StallCounts, 'total'>;
  const full: StallCounts = { total: stalls.length, ...counts };
  const summaryLine = stalls.length === 0 ? '멈춘 손 0' : `멈춘 손 ${full.total} (승인 ${full.approval} · 결정 ${full.decision} · 정비 ${full.maintenance} · 무출력 ${full.silent}${full.person ? ` · 사람 ${full.person}` : ''})`;
  return { stalls, lines: stalls.map(s => s.boardLine), counts: full, summaryLine };
}

export async function collectStalledPanes(rows: readonly PaneActivityRow[], readScreen: ScreenRead, options: StallOptions): Promise<StallSummary> {
  const stalls: PaneStall[] = [];
  for (const row of rows) {
    if (isExited(row) || !addressOf(row)) continue;
    const read = await readScreen(addressOf(row));
    if (!read.ok) continue; // unobserved is not silently reported as fine or stalled
    const classified = classifyPaneStall(row, read.text, options);
    if (classified) stalls.push(classified);
  }
  return summarizeStalledPanes(stalls);
}

/** Read the read-only maintenance fence: active RES/*-DRAIN markers and hosts marked in config.taskAgent.parentHostDrained. */
export function readMaintenanceHosts(resRoot: string, configPath?: string): Set<string> {
  const hosts = new Set<string>();
  try {
    for (const name of readdirSync(resRoot)) {
      if (!/^[A-Za-z0-9_.-]+-DRAIN$/u.test(name)) continue; // released markers are intentionally ignored
      hosts.add(name.replace(/-DRAIN$/u, '').split('.')[0]!.toLowerCase());
    }
  } catch { /* no readable RES root: no maintenance signal */ }
  if (configPath) {
    try {
      const raw = JSON.parse(readFileSync(configPath, 'utf8')) as { taskAgent?: { parentHostDrained?: unknown[] } };
      for (const entry of raw.taskAgent?.parentHostDrained ?? []) {
        if (!entry || typeof entry !== 'object') continue;
        const host = norm((entry as { host?: unknown }).host).split('.')[0]?.toLowerCase();
        if (host) hosts.add(host);
      }
    } catch { /* optional config */ }
  }
  return hosts;
}
